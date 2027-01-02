package net.five5stones.familyhuddle

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.AlarmManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.time.LocalDate
import java.time.LocalDateTime
import java.util.concurrent.TimeUnit

internal object NotificationWork {
    private const val name = "huddle-notifications"
    private const val channel = "calendar-reminders"
    private val advances = listOf(5, 15, 30, 60, 1440)

    fun schedule(context: Context) {
        val state = State(context)
        if (!state.notificationsEnabled) { WorkManager.getInstance(context).cancelUniqueWork(name); return }
        val work = WorkManager.getInstance(context)
        work.enqueueUniqueWork(name + "-now", ExistingWorkPolicy.REPLACE,
            OneTimeWorkRequestBuilder<NotificationWorker>()
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()).build())
        work.enqueueUniquePeriodicWork(name, ExistingPeriodicWorkPolicy.UPDATE,
            PeriodicWorkRequestBuilder<NotificationWorker>(15, TimeUnit.MINUTES)
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()).build())
    }

    fun cancel(context: Context) {
        WorkManager.getInstance(context).cancelUniqueWork(name)
        WorkManager.getInstance(context).cancelUniqueWork(name + "-now")
    }
    fun ensureConnection(context: Context): Boolean {
        val state = State(context)
        return state.connection() != null || runCatching { connectWidgetSession(state) }.getOrNull() != null
    }
    fun channel(context: Context) {
        context.getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(channel, "Family Huddle reminders", NotificationManager.IMPORTANCE_DEFAULT))
    }
    fun alarm(context: Context, entry: org.json.JSONObject, zone: java.time.ZoneId, advance: Int) {
        val date = runCatching { LocalDate.parse(entry.optString("date")) }.getOrNull() ?: return
        val rawTime = entry.optString("time")
        val time = rawTime.ifEmpty { "09:00" }
        val start = runCatching { LocalDateTime.parse("${date}T$time").atZone(zone) }.getOrNull() ?: return
        val trigger = start.minusMinutes(advance.toLong())
        if (trigger.isBefore(java.time.ZonedDateTime.now(zone))) return
        val key = entry.optString("id") + "|" + date + "|" + time + "|" + advance
        val intent = Intent(context, NotificationAlarmReceiver::class.java)
            .putExtra("key", key).putExtra("title", entry.optString("title", "Family Huddle"))
            .putExtra("kind", entry.optString("kind")).putExtra("time", rawTime)
            .putExtra("date", date.toString()).putExtra("record", entry.optString("id"))
        val pending = PendingIntent.getBroadcast(context, key.hashCode(), intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val alarms = context.getSystemService(AlarmManager::class.java)
        runCatching { alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, trigger.toInstant().toEpochMilli(), pending) }
    }
    fun post(context: Context, intent: Intent) {
        val state = State(context)
        if (!state.notificationsEnabled || state.notificationSent(intent.getStringExtra("key").orEmpty())) return
        if (android.os.Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
        channel(context)
        val key = intent.getStringExtra("key").orEmpty()
        val date = intent.getStringExtra("date").orEmpty()
        val record = intent.getStringExtra("record").orEmpty()
        val open = Intent(context, MainActivity::class.java).putExtra("screen", "event").putExtra("date", date).putExtra("record", record)
        val pending = PendingIntent.getActivity(context, key.hashCode(), open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val label = if (intent.getStringExtra("kind") == "reminder") "Reminder" else "Calendar event"
        val rawTime = intent.getStringExtra("time").orEmpty()
        val text = if (rawTime.isEmpty()) "Today at 09:00" else "At $rawTime"
        val notification = NotificationCompat.Builder(context, channel)
            .setSmallIcon(net.five5stones.familyhuddle.R.drawable.huddle_icon)
            .setContentTitle(intent.getStringExtra("title") ?: "Family Huddle")
            .setContentText("$label · $text").setContentIntent(pending).setAutoCancel(true).build()
        NotificationManagerCompat.from(context).notify(key.hashCode(), notification)
        state.markNotificationSent(key)
    }
    fun advances() = advances.toList()
}

class NotificationWorker(app: Context, params: WorkerParameters) : CoroutineWorker(app, params) {
    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        val context = applicationContext
        val state = State(context)
        if (!state.notificationsEnabled || state.notificationAdvance !in NotificationWork.advances()) return@withContext Result.success()
        val connection = state.connection() ?: runCatching { connectWidgetSession(state) }.getOrNull()
            ?: return@withContext Result.success()
        if (android.os.Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return@withContext Result.success()
        NotificationWork.channel(context)
        val zone = state.zone
        val now = java.time.ZonedDateTime.now(zone)
        val from = LocalDate.now(zone)
        val response = runCatching { HuddleApi.request(connection.server, "/calendar?from=$from&to=${from.plusDays(60)}", connection.token) }.getOrElse { return@withContext Result.retry() }
        for (entry in response.objects("entries")) {
            if (entry.optString("kind") !in setOf("event", "reminder")) continue
            NotificationWork.alarm(context, entry, zone, state.notificationAdvance)
        }
        Result.success()
    }
}

class NotificationAlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) { NotificationWork.post(context, intent) }
}
