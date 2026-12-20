package net.five5stones.familyhuddle

import android.appwidget.AppWidgetManager
import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.datastore.preferences.core.Preferences
import androidx.glance.currentState
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.LocalSize
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider
import org.json.JSONObject
import java.text.NumberFormat
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale

abstract class SummaryReceiver : GlanceAppWidgetReceiver() {
    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        super.onUpdate(context, appWidgetManager, appWidgetIds)
        WidgetWork.schedule(context)
        WidgetWork.refresh(context)
    }
    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        super.onDeleted(context, appWidgetIds)
        WidgetWork.deleted(context, appWidgetIds)
    }
}

class ShoppingReceiver : SummaryReceiver() { override val glanceAppWidget: GlanceAppWidget = ShoppingWidget() }
class TasksReceiver : SummaryReceiver() { override val glanceAppWidget: GlanceAppWidget = TasksWidget() }
class PricesReceiver : SummaryReceiver() { override val glanceAppWidget: GlanceAppWidget = PricesWidget() }

internal class ShoppingWidget : SummaryWidget(WidgetKind.SHOPPING)
internal class TasksWidget : SummaryWidget(WidgetKind.TASKS)
internal class PricesWidget : SummaryWidget(WidgetKind.PRICES)

internal open class SummaryWidget(private val kind: WidgetKind) : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val widgetId = GlanceAppWidgetManager(context).getAppWidgetId(id)
        val state = State(context)
        provideContent {
            val revision = currentState<Preferences>()[renderVersion]
            val config = remember(revision) { state.config(widgetId) }
            val connected = state.connection() != null
            val saved = state.snapshot(widgetId, widgetPath(kind, config, state.zone))
            val data = saved?.optJSONObject("data")
            val privacy = config.optBoolean("private")
            val palette = Palette(dark(context, config))
            val width = LocalSize.current.width
            val height = LocalSize.current.height
            val today = LocalDate.now(state.zone).toString()
            val list = data?.optJSONObject("list")
            val listID = list?.optString("id").orEmpty()
            val target = when (kind) {
                WidgetKind.SHOPPING -> widgetActivity(context, "shopping", record = listID)
                WidgetKind.TASKS -> widgetActivity(context, "day", today)
                else -> widgetActivity(context, "prices", data?.optString("from").orEmpty(), config.optString("store"))
            }
            val status = state.status(widgetId).ifEmpty {
                if (saved != null && System.currentTimeMillis() - saved.optLong("time") > (state.interval + 15) * 60_000L) "Saved data" else ""
            }
            Column(GlanceModifier.fillMaxSize().background(palette.surface).cornerRadius(18.dp).padding(9.dp)) {
                Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Label(list?.optString("name") ?: kind.title, palette.text, 14, GlanceModifier.defaultWeight()
                        .clickable(actionStartActivity(if (connected) target else widgetActivity(context, "connect-widgets"))), bold = true)
                    if (connected && (width >= 170.dp || kind == WidgetKind.PRICES)) {
                        Label("↻", palette.accent, 18, GlanceModifier.clickable(actionRunCallback<RefreshAction>()).padding(horizontal = 6.dp))
                        if (kind == WidgetKind.TASKS || kind == WidgetKind.SHOPPING) {
                            val add = if (kind == WidgetKind.TASKS) widgetActivity(context, "add-task", today)
                                else widgetActivity(context, "add-item", record = listID)
                            Label("+", palette.accent, 19, GlanceModifier.clickable(actionStartActivity(add)).padding(horizontal = 6.dp))
                        }
                    }
                }
                if (!connected) {
                    Label("Connect widgets", palette.accent, 12, GlanceModifier.padding(top = 6.dp)
                        .clickable(actionStartActivity(widgetActivity(context, "connect-widgets"))))
                } else if (data == null) {
                    Label(status.ifEmpty { "Loading · tap to refresh" }, palette.accent, 11,
                        GlanceModifier.clickable(actionRunCallback<RefreshAction>()).padding(top = 4.dp))
                } else {
                    val rows = ((height.value - 51 - if (status.isEmpty()) 0 else 16) / 23).toInt().coerceIn(1, 9)
                    when (kind) {
                        WidgetKind.SHOPPING -> Shopping(context, data, listID, rows, palette, privacy, status.startsWith("Updating"))
                        WidgetKind.TASKS -> Tasks(context, data, config.optBoolean("done"), rows, palette, privacy, status.startsWith("Updating"))
                        WidgetKind.PRICES -> Prices(context, data, rows, width, palette, privacy)
                        else -> Unit
                    }
                    if (status.isNotEmpty()) Label(status, palette.accent, 10,
                        GlanceModifier.clickable(actionRunCallback<RefreshAction>()))
                }
            }
        }
    }
}

private data class Palette(val dark: Boolean) {
    val surface = ColorProvider(Color(if (dark) 0xFF262238 else 0xFFFCFAFF))
    val text = ColorProvider(Color(if (dark) 0xFFFAF5FF else 0xFF26213A))
    val accent = ColorProvider(Color(if (dark) 0xFFDED0FF else 0xFF51418B))
}

@Composable
private fun Label(text: String, color: ColorProvider, size: Int, modifier: GlanceModifier = GlanceModifier, bold: Boolean = false) {
    Text(text, modifier, style = TextStyle(color = color, fontSize = size.sp, fontWeight = if (bold) FontWeight.Bold else FontWeight.Normal),
        maxLines = 1)
}

private val pathKey = ActionParameters.Key<String>("path")
private val bodyKey = ActionParameters.Key<String>("body")

class RefreshAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val id = GlanceAppWidgetManager(context).getAppWidgetId(glanceId)
        State(context).status(id, "")
        WidgetWork.refresh(context)
    }
}

class CheckAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val id = GlanceAppWidgetManager(context).getAppWidgetId(glanceId)
        val path = parameters[pathKey] ?: return
        val body = parameters[bodyKey]?.let(::JSONObject) ?: return
        val kind = WidgetKind.of(context, id) ?: return
        val valid = when (kind) {
            WidgetKind.SHOPPING -> Regex("/shopping/[a-f0-9-]{36}/[a-f0-9-]{36}").matches(path)
            WidgetKind.TASKS -> Regex("/tasks/[a-f0-9-]{36}").matches(path)
            else -> false
        }
        if (valid && !State(context).status(id).startsWith("Updating")) WidgetWork.mutate(context, id, path, body)
    }
}

@Composable
private fun ChecklistRow(title: String, checked: Boolean, palette: Palette, path: String, value: JSONObject,
    pending: Boolean, open: android.content.Intent) {
    val body = JSONObject().put("checked", !checked).put("previous", checked)
        .put("version", value.optString("version"))
    if (value.has("originalDate")) body.put("occurrence", value.optString("originalDate"))
    Row(GlanceModifier.fillMaxWidth().height(23.dp), verticalAlignment = Alignment.CenterVertically) {
        val control = GlanceModifier.width(30.dp).height(23.dp)
        Label(if (checked) "☑" else "☐", palette.accent, 17,
            if (pending) control else control.clickable(actionRunCallback<CheckAction>(actionParametersOf(pathKey to path, bodyKey to body.toString()))))
        Label(title, palette.text, 12, GlanceModifier.defaultWeight().clickable(actionStartActivity(open)))
    }
}

@Composable
private fun Shopping(context: Context, data: JSONObject, list: String, rows: Int, palette: Palette, privacy: Boolean, pending: Boolean) {
    if (list.isEmpty()) { Label("No shopping list", palette.accent, 12); return }
    val remaining = data.optInt("remaining")
    val items = data.objects("rows").take(rows)
    Label("$remaining to buy", palette.accent, 11)
    items.forEach { item ->
        val caption = if (privacy) "Shopping item" else listOf(item.optString("name"), item.optString("quantity"), item.optString("store"))
            .filter(String::isNotEmpty).joinToString(" · ")
        ChecklistRow(caption, item.optBoolean("checked"), palette, "/shopping/$list/${item.getString("id")}",
            item, pending, widgetActivity(context, "shopping", record = list))
    }
}

private fun readable(date: String) = runCatching {
    LocalDate.parse(date).format(DateTimeFormatter.ofPattern("d MMM", Locale.UK))
}.getOrDefault(date)

@Composable
private fun Tasks(context: Context, data: JSONObject, done: Boolean, rows: Int, palette: Palette, privacy: Boolean, pending: Boolean) {
    val items = data.objects("entries").filter { done || !it.optBoolean("checked") }.take(rows)
    if (items.isEmpty()) Label("No reminders due", palette.accent, 12)
    items.forEach { item ->
        val date = item.getString("date")
        val due = when {
            date == data.optString("today") -> "Today"
            date < data.optString("today") && !item.optBoolean("checked") -> "Overdue ${readable(date)}"
            else -> readable(date)
        }
        val name = if (privacy) "Reminder" else item.getString("title")
        val id = item.optString("seriesId", item.getString("id"))
        val by = if (privacy) "" else item.optJSONArray("assignees")?.optString(0).orEmpty()
        ChecklistRow(listOf(name, due, by).filter(String::isNotEmpty).joinToString(" · "), item.optBoolean("checked"),
            palette, "/tasks/$id", item, pending, widgetActivity(context, "event", date, item.getString("id")))
    }
}

private fun money(pence: Int) = NumberFormat.getCurrencyInstance(Locale.UK).format(pence / 100.0)
private fun delta(pence: Int) = (if (pence > 0) "+" else "") + money(pence)
private fun percent(value: JSONObject) = if (value.isNull("percentage")) "" else
    " · " + String.format(Locale.UK, "%+.1f%%", value.getDouble("percentage"))

@Composable
private fun Prices(context: Context, data: JSONObject, rows: Int, width: Dp, palette: Palette, privacy: Boolean) {
    if (privacy) { Label("Prices hidden", palette.accent, 12); return }
    val current = data.optJSONObject("current") ?: return
    val previous = data.optJSONObject("previous") ?: return
    Label(if (current.isNull("total")) "No receipt totals this week" else "This week  " + money(current.getInt("total")), palette.text, 14, bold = true)
    Label(if (previous.isNull("total")) "No totals for the same days last week" else
        "Same days last week  " + money(previous.getInt("total")), palette.accent, 11)
    if (rows <= 2 || width < 175.dp) return
    val changes = data.objects("changes")
    val basket = data.objects("basket").firstOrNull()
    if (changes.isEmpty()) Label("Not enough price history", palette.accent, 11)
    else Label("Regular prices · last 30 days", palette.accent, 11)
    val limit = ((rows - 2 - if (basket == null) 0 else 1) / 2).coerceIn(1, 3)
    changes.take(limit).forEach {
        val details = listOf(it.optString("name"), it.optString("pack"), it.optString("store")).filter { item -> item.isNotEmpty() && item != "null" }
        val report = widgetActivity(context, "prices", data.optString("from"), it.optString("storeId"), it.optString("id"))
        Label(details.joinToString(" · "), palette.text, 12, GlanceModifier.clickable(actionStartActivity(report)))
        val dates = if (width >= 280.dp) " · ${readable(it.optString("previousOn"))}–${readable(it.optString("latestOn"))}" else ""
        Label("${money(it.getInt("previous"))} → ${money(it.getInt("latest"))}  ${delta(it.getInt("difference"))}${percent(it)}$dates", palette.accent, 10)
    }
    if (basket != null && rows >= 4) {
        Label("Fixed basket · ${basket.optString("store")} · ${delta(basket.getInt("difference"))}${percent(basket)} · ${basket.getInt("matched")}/${basket.getInt("count")}",
            palette.text, 11)
    }
}
