package net.five5stones.familyhuddle

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.SystemClock
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.glance.appwidget.state.updateAppWidgetState
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.work.CoroutineWorker
import androidx.work.Constraints
import androidx.work.NetworkType
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.IOException
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.TemporalAdjusters
import java.util.concurrent.TimeUnit

internal enum class WidgetKind(val title: String, val receiver: Class<*>, val glance: (() -> GlanceAppWidget)? = null) {
    CALENDAR("Family calendar", CalendarReceiver::class.java),
    SHOPPING("Shopping list", ShoppingReceiver::class.java, ::ShoppingWidget),
    TASKS("Family tasks", TasksReceiver::class.java, ::TasksWidget),
    PRICES("Shopping prices", PricesReceiver::class.java, ::PricesWidget);

    companion object {
        fun of(context: Context, id: Int): WidgetKind? {
            val provider = AppWidgetManager.getInstance(context).getAppWidgetInfo(id)?.provider?.className
            return entries.find { it.receiver.name == provider }
        }
    }
}

internal data class WeekRange(val first: LocalDate) {
    val last: LocalDate get() = first.plusDays(6)
}

internal fun week(config: JSONObject, zone: ZoneId): WeekRange {
    val anchor = runCatching { LocalDate.parse(config.optString("cursor")) }.getOrElse { LocalDate.now(zone) }
    val start = if (config.optBoolean("sunday")) DayOfWeek.SUNDAY else DayOfWeek.MONDAY
    return WeekRange(anchor.with(TemporalAdjusters.previousOrSame(start)))
}

internal fun widgetPath(kind: WidgetKind, config: JSONObject, zone: ZoneId): String {
    val uri = Uri.Builder()
    fun param(name: String, setting: String = name) {
        config.optString(setting).takeIf(String::isNotEmpty)?.let { uri.appendQueryParameter(name, it) }
    }
    when (kind) {
        WidgetKind.CALENDAR -> {
            val range = week(config, zone)
            uri.path("calendar").appendQueryParameter("from", range.first.toString()).appendQueryParameter("to", range.last.toString())
            param("member")
        }
        WidgetKind.SHOPPING -> {
            uri.path("shopping")
            param("list")
            param("store", "shopStore")
            if (config.optBoolean("done")) uri.appendQueryParameter("done", "1")
        }
        WidgetKind.TASKS -> { uri.path("tasks"); param("member") }
        WidgetKind.PRICES -> { uri.path("prices"); param("store") }
    }
    return "/" + uri.build().toString()
}

internal fun widgetActivity(context: Context, screen: String, date: String = "", record: String = "", product: String = ""): Intent =
    Intent(context, MainActivity::class.java).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        .setData(Uri.Builder().scheme("familyhuddle").authority("widget").appendPath(screen).appendPath(date).appendPath(record).appendPath(product).build())
        .putExtra("screen", screen).putExtra("date", date).putExtra("record", record).putExtra("product", product)

internal fun widgetOpen(context: Context, screen: String, date: String = "", record: String = ""): PendingIntent =
    PendingIntent.getActivity(context, 0, widgetActivity(context, screen, date, record), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

internal val renderVersion = longPreferencesKey("render_version")

internal object WidgetWork {
    private const val periodic = "huddle-widget-periodic"
    private const val manual = "huddle-widget-refresh"
    private const val expiry = "huddle-widget-expiry"
    val mutex = Mutex()
    private var lastAutomaticRefresh: Long? = null

    fun installed(context: Context): List<Pair<WidgetKind, Int>> {
        val manager = AppWidgetManager.getInstance(context)
        return WidgetKind.entries.flatMap { kind -> manager.getAppWidgetIds(ComponentName(context, kind.receiver)).map { kind to it } }
    }

    fun schedule(context: Context) {
        val state = State(context)
        val work = WorkManager.getInstance(context)
        val connection = state.connection()
        if (installed(context).isEmpty() || connection == null) {
            work.cancelUniqueWork(periodic)
            work.cancelUniqueWork(expiry)
            return
        }
        val request = PeriodicWorkRequestBuilder<SnapshotWorker>(state.interval.toLong(), TimeUnit.MINUTES)
            .setInitialDelay(state.interval.toLong(), TimeUnit.MINUTES)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .addTag("huddle-widgets").build()
        work.enqueueUniquePeriodicWork(periodic, ExistingPeriodicWorkPolicy.UPDATE, request)
        val expire = OneTimeWorkRequestBuilder<SnapshotWorker>()
            .setInitialDelay((connection.expires - System.currentTimeMillis()).coerceAtLeast(0), TimeUnit.MILLISECONDS)
            .addTag("huddle-widgets").build()
        work.enqueueUniqueWork(expiry, ExistingWorkPolicy.REPLACE, expire)
    }

    fun cancel(context: Context) {
        WorkManager.getInstance(context).cancelAllWorkByTag("huddle-widgets")
    }

    fun refresh(context: Context, afterCurrent: Boolean = true) {
        val builder = OneTimeWorkRequestBuilder<SnapshotWorker>()
            .setInitialDelay(350, TimeUnit.MILLISECONDS).addTag("huddle-widgets")
        if (State(context).connection() == null) {
            builder.setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
        }
        val request = builder.build()
        // Explicit requests may change the date/filter while a worker is downloading.
        // Queue another pass for them; never cancel a download already in progress.
        val policy = if (afterCurrent) ExistingWorkPolicy.APPEND_OR_REPLACE else ExistingWorkPolicy.KEEP
        WorkManager.getInstance(context).enqueueUniqueWork(manual, policy, request)
    }

    @Synchronized
    fun refreshFromLifecycle(context: Context) {
        if (installed(context).isEmpty()) return
        val now = SystemClock.elapsedRealtime()
        if (lastAutomaticRefresh?.let { now - it < 30_000 } == true) return
        lastAutomaticRefresh = now
        schedule(context)
        refresh(context, afterCurrent = false)
    }

    fun mutate(context: Context, id: Int, path: String, body: JSONObject) {
        val state = State(context)
        val connection = state.connection() ?: return refresh(context)
        state.status(id, "Updating…")
        render(context)
        val request = OneTimeWorkRequestBuilder<MutationWorker>().setInputData(workDataOf(
            "id" to id, "path" to path, "body" to body.toString(),
            "connection" to challenge(connection.token), "at" to System.currentTimeMillis()
        )).addTag("huddle-widgets").build()
        WorkManager.getInstance(context).enqueueUniqueWork("huddle-update-$id", ExistingWorkPolicy.APPEND_OR_REPLACE, request)
    }

    fun render(context: Context) {
        val request = OneTimeWorkRequestBuilder<RenderWorker>().build()
        WorkManager.getInstance(context).enqueueUniqueWork("huddle-widget-render", ExistingWorkPolicy.REPLACE, request)
    }

    suspend fun draw(context: Context) {
        val manager = GlanceAppWidgetManager(context)
        for ((kind, id) in installed(context)) {
            if (kind == WidgetKind.CALENDAR) CalendarReceiver.draw(context, id)
            else runCatching {
                val glanceId = manager.getGlanceIdBy(id)
                updateAppWidgetState(context, glanceId) { it[renderVersion] = System.currentTimeMillis() }
                kind.glance?.invoke()?.update(context, glanceId)
            }
        }
    }

    fun deleted(context: Context, ids: IntArray) {
        val state = State(context)
        ids.forEach { id ->
            state.remove(id)
            WorkManager.getInstance(context).cancelUniqueWork("huddle-update-$id")
        }
        schedule(context)
    }
}

class RenderWorker(app: Context, params: WorkerParameters) : CoroutineWorker(app, params) {
    override suspend fun doWork(): Result {
        WidgetWork.draw(applicationContext)
        return Result.success()
    }
}

internal fun connectWidgetSession(state: State): Connection? {
    val session = state.widgetSession()?.takeIf(state::canConnect) ?: return null
    val verifier = randomVerifier()
    HuddleApi.request(session.server, "/pair/approve", method = "POST",
        body = JSONObject().put("challenge", challenge(verifier)), session = session)
    val response = HuddleApi.request(session.server, "/pair/exchange", method = "POST",
        body = JSONObject().put("verifier", verifier))
    if (!state.connect(session, response)) {
        runCatching { HuddleApi.request(session.server, "/disconnect", response.getString("token"), "DELETE") }
        return null
    }
    return state.connection()
}

class SnapshotWorker(app: Context, params: WorkerParameters) : CoroutineWorker(app, params) {
    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        WidgetWork.mutex.withLock {
            val context = applicationContext
            val state = State(context)
            state.clearExpired()
            val widgets = WidgetWork.installed(context)
            val connection = state.connection() ?: if (widgets.isNotEmpty()) {
                try {
                    connectWidgetSession(state)?.also { WidgetWork.schedule(context) }
                } catch (error: IOException) {
                    WidgetWork.draw(context)
                    if (error is HttpProblem && error.status in 400..499 && error.status != 429) {
                        return@withLock Result.success()
                    }
                    return@withLock Result.retry()
                }
            } else null
            if (connection == null) {
                WidgetWork.draw(context)
                return@withLock Result.success()
            }
            val fetched = mutableMapOf<String, kotlin.Result<JSONObject>>()
            fun fetch(path: String) = fetched.getOrPut(path) {
                runCatching { HuddleApi.request(connection.server, path, connection.token) }
            }
            for ((kind, id) in widgets) {
                if (state.connection() != connection) break
                val config = state.config(id)
                var path = widgetPath(kind, config, state.zone)
                var result = fetch(path)
                if (state.connection() != connection) break
                result.getOrNull()?.let { state.updateZone(it.optString("timezone")) }
                val adjusted = widgetPath(kind, config, state.zone)
                if (path != adjusted) {
                    path = adjusted
                    result = fetch(path)
                }
                if (state.connection() != connection) break
                if (WidgetKind.of(context, id) != kind || widgetPath(kind, state.config(id), state.zone) != path) continue
                result.onSuccess { response ->
                    state.saveSnapshot(id, path, response, connection)
                    if (!state.status(id).startsWith("Update failed")) state.status(id, "")
                }.onFailure { error ->
                    if (error is HttpProblem && error.status == 401) state.clear(connection)
                    else if (state.connection() == connection) {
                        val status = when {
                            error is HttpProblem && (error.status == 404 || error.status in 300..399) -> "Widget API unavailable · tap to retry"
                            error is HttpProblem -> error.message ?: "Refresh failed · tap to retry"
                            state.snapshot(id, path) != null -> "Offline · showing saved data"
                            else -> "Couldn’t load data · tap to retry"
                        }
                        state.status(id, status)
                    }
                }
            }
            WidgetWork.draw(context)
            Result.success()
        }
    }
}

class MutationWorker(app: Context, params: WorkerParameters) : CoroutineWorker(app, params) {
    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        WidgetWork.mutex.withLock {
            val context = applicationContext
            val state = State(context)
            val id = inputData.getInt("id", -1)
            val connection = state.connection()
            if (connection == null || challenge(connection.token) != inputData.getString("connection") || WidgetKind.of(context, id) == null) {
                return@withLock Result.success()
            }
            val at = inputData.getLong("at", 0)
            try {
                if (System.currentTimeMillis() - at > 30_000) throw HttpProblem(408, "Tap again when online.")
                HuddleApi.request(connection.server, inputData.getString("path").orEmpty(), connection.token,
                    "PATCH", JSONObject(inputData.getString("body").orEmpty()))
                if (state.connection() == connection) state.status(id, "")
            } catch (error: java.io.IOException) {
                if (error is HttpProblem && error.status == 401) state.clear(connection)
                else if (state.connection() == connection) state.status(id,
                    "Update failed · " + (if (error is HttpProblem) error.message else "check connection"))
            }
            WidgetWork.refresh(context)
            WidgetWork.draw(context)
            Result.success()
        }
    }
}
