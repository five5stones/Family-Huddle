package net.five5stones.familyhuddle

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.Build
import android.view.View
import android.widget.RemoteViews
import androidx.core.graphics.ColorUtils
import org.json.JSONObject
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.TextStyle
import java.util.Locale

internal fun dark(context: Context, config: JSONObject): Boolean = when (config.optString("theme")) {
    "dark" -> true
    "light" -> false
    else -> context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
}

class CalendarReceiver : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        ids.forEach { draw(context, it) }
        WidgetWork.schedule(context)
        WidgetWork.refresh(context)
    }

    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) {
        draw(context, id)
    }

    override fun onDeleted(context: Context, ids: IntArray) {
        synchronized(lastFrame) { ids.forEach(lastFrame::forget) }
        WidgetWork.deleted(context, ids)
    }

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != "net.five5stones.familyhuddle.CALENDAR") {
            super.onReceive(context, intent)
            return
        }
        val id = intent.getIntExtra("widget", -1)
        if (WidgetKind.of(context, id) != WidgetKind.CALENDAR) return
        val state = State(context)
        val config = state.config(id)
        when (intent.getStringExtra("command")) {
            "previous" -> config.put("cursor", week(config, state.zone).first.minusWeeks(1).toString())
            "next" -> config.put("cursor", week(config, state.zone).first.plusWeeks(1).toString())
            "today" -> config.remove("cursor")
            "refresh" -> {
                if (state.connection() != null) {
                    val path = widgetPath(WidgetKind.CALENDAR, config, state.zone)
                    if (state.snapshot(id, path) == null) {
                        state.status(id, "Refreshing week…")
                        draw(context, id)
                    }
                    WidgetWork.refresh(context)
                }
                return
            }
            else -> return
        }
        state.saveConfig(id, config)
        state.status(id, "")
        draw(context, id)
        if (state.connection() != null) WidgetWork.refresh(context)
    }

    companion object {
        private val lastFrame = CalendarFrames()
        private val headings = listOf(R.id.calendar_day_1, R.id.calendar_day_2, R.id.calendar_day_3,
            R.id.calendar_day_4, R.id.calendar_day_5, R.id.calendar_day_6, R.id.calendar_day_7)
        private val weekdays = listOf(R.id.calendar_weekday_1, R.id.calendar_weekday_2, R.id.calendar_weekday_3,
            R.id.calendar_weekday_4, R.id.calendar_weekday_5, R.id.calendar_weekday_6, R.id.calendar_weekday_7)
        private val dates = listOf(R.id.calendar_date_1, R.id.calendar_date_2, R.id.calendar_date_3,
            R.id.calendar_date_4, R.id.calendar_date_5, R.id.calendar_date_6, R.id.calendar_date_7)
        private val resources = listOf(R.layout.calendar_cell_1, R.layout.calendar_cell_2, R.layout.calendar_cell_3,
            R.layout.calendar_cell_4, R.layout.calendar_cell_5, R.layout.calendar_cell_6, R.layout.calendar_cell_7)

        internal fun draw(context: Context, id: Int) = synchronized(lastFrame) {
            val manager = AppWidgetManager.getInstance(context)
            val state = State(context)
            val config = state.config(id)
            val range = week(config, state.zone)
            val today = LocalDate.now(state.zone)
            val path = widgetPath(WidgetKind.CALENDAR, config, state.zone)
            val saved = state.snapshot(id, path)
            val data = saved?.optJSONObject("data")
            val connected = state.connection() != null
            val options = manager.getAppWidgetOptions(id)
            val height = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT).takeIf { it > 0 } ?: 160
            val night = dark(context, config)
            val events = data?.objects("entries").orEmpty().mapNotNull { entry ->
                runCatching { DayEvent(entry.getString("id"), LocalDate.parse(entry.getString("date")),
                    LocalDate.parse(entry.optString("endDate", entry.getString("date"))), entry.optString("time"),
                    if (config.optBoolean("private")) "Busy" else entry.getString("title"), entry.getString("color")) }.getOrNull()
            }
            val status = when {
                !connected -> "Connect Family Huddle"
                state.status(id).isNotEmpty() -> state.status(id)
                data == null -> "Loading week · tap to refresh"
                data.optBoolean("truncated") -> "More entries in Family Huddle"
                System.currentTimeMillis() - (saved?.optLong("time") ?: 0L) > 40 * 60_000 -> "Saved calendar · tap to refresh"
                events.isEmpty() -> "No entries this week"
                else -> ""
            }
            val agenda = config.optBoolean("agenda")
            val fontScale = context.resources.configuration.fontScale
            val showsStatus = status.isNotEmpty()
            val twoLineLanes = calendarLanes(height, fontScale, showsStatus, eventLines = 2)
            val eventLines = if (!agenda && twoLineLanes >= 2) 2 else 1
            val lanes = if (eventLines == 2) twoLineLanes else calendarLanes(height, fontScale, showsStatus)
            val frame = CalendarFrame(id, range.first, today, night, connected, agenda, lanes, events, status, eventLines)
            if (!lastFrame.changed(frame)) return@synchronized
            manager.updateAppWidget(id, render(context, frame))
            lastFrame.record(frame)
        }

        internal fun render(context: Context, frame: CalendarFrame): RemoteViews {
            val range = WeekRange(frame.first)
            val today = frame.today
            val events = frame.events
            val lanes = frame.lanes
            val night = frame.night
            val id = frame.widgetId
            val ink = Color.parseColor(if (night) "#faf5ff" else "#26213a")
            val accent = Color.parseColor(if (night) "#ded0ff" else "#51418b")
            val base = Color.parseColor(if (night) "#262238" else "#fcfaff")
            val view = RemoteViews(context.packageName, R.layout.calendar_widget)
            view.setInt(R.id.calendar_root, "setBackgroundResource", if (night) R.drawable.widget_dark else R.drawable.widget_light)
            view.setTextColor(R.id.range, ink)
            view.setTextViewText(R.id.range, title(range))
            listOf(R.id.today to "today", R.id.previous to "previous", R.id.next to "next").forEach { (target, action) ->
                view.setTextColor(target, accent)
                view.setOnClickPendingIntent(target, control(context, id, action))
            }
            view.setTextColor(R.id.refresh, accent)
            view.setOnClickPendingIntent(R.id.refresh, control(context, id, "refresh"))
            view.setTextColor(R.id.add, accent)
            val activeDate = if (today in range.first..range.last) today else range.first
            view.setOnClickPendingIntent(R.id.add, widgetOpen(context, "add-event", activeDate.toString()))
            view.setOnClickPendingIntent(R.id.range, widgetOpen(context, "day", activeDate.toString()))
            view.removeAllViews(R.id.calendar_rows)
            var rowPosition = 0
            fun addChild(parent: RemoteViews, container: Int, child: RemoteViews, position: Int) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) parent.addStableView(container, child, position)
                else parent.addView(container, child)
            }
            fun row() = RemoteViews(context.packageName, R.layout.calendar_row).apply { removeAllViews(R.id.row) }
            fun cell(row: RemoteViews, width: Int, text: String, label: String, size: Float, background: Int, foreground: Int,
                edge: Int = Color.TRANSPARENT, click: PendingIntent? = null, center: Boolean = false, position: Int = 0,
                maxLines: Int = 1) {
                val item = RemoteViews(context.packageName, resources[width - 1])
                item.setTextViewText(R.id.chip, text)
                item.setContentDescription(R.id.chip, label)
                item.setTextColor(R.id.chip, foreground)
                item.setTextViewTextSize(R.id.chip, android.util.TypedValue.COMPLEX_UNIT_SP, size)
                item.setInt(R.id.chip, "setMaxLines", maxLines)
                item.setInt(R.id.chip, "setGravity", if (center) android.view.Gravity.CENTER else android.view.Gravity.CENTER_VERTICAL)
                item.setInt(R.id.chip, "setBackgroundColor", background)
                item.setInt(R.id.edge, "setBackgroundColor", edge)
                item.setOnClickPendingIntent(R.id.cell, click)
                addChild(row, R.id.row, item, position)
            }
            fun drawRow(row: RemoteViews) = addChild(view, R.id.calendar_rows, row, rowPosition++)

            for ((index, heading) in headings.withIndex()) {
                val date = range.first.plusDays(index.toLong())
                val day = date.dayOfWeek.getDisplayName(TextStyle.SHORT, Locale.UK)
                val weekend = date.dayOfWeek in listOf(DayOfWeek.SATURDAY, DayOfWeek.SUNDAY)
                val selected = date == today
                val color = if (selected || weekend) accent else ink
                view.setTextViewText(weekdays[index], day)
                view.setTextColor(weekdays[index], color)
                view.setTextViewText(dates[index], date.dayOfMonth.toString())
                view.setTextColor(dates[index], color)
                view.setContentDescription(heading,
                    date.format(DateTimeFormatter.ofPattern("EEEE d MMMM", Locale.UK)) + if (selected) ", today" else "")
                view.setInt(heading, "setBackgroundColor", if (selected) ColorUtils.blendARGB(base, accent, .22f) else Color.TRANSPARENT)
                view.setOnClickPendingIntent(heading, widgetOpen(context, "day", date.toString()))
            }

            if (frame.agenda) {
                for (event in events.sortedWith(compareBy<DayEvent> { it.start }.thenBy { it.time }).take(lanes + 1)) {
                    val row = row()
                    val caption = event.start.format(DateTimeFormatter.ofPattern("EEE d", Locale.UK)) + " · " +
                        listOf(event.time, event.title).filter(String::isNotEmpty).joinToString(" ")
                    cell(row, 7, caption, caption, 11f, base, ink, accent, eventLink(context, event, range))
                    drawRow(row)
                }
            } else {
                val layout = weekLayout(range.first, events, lanes)
                fun spacer(row: RemoteViews, first: Int, end: Int) {
                    if (end > first) cell(row, end - first, " ", "", 12f, Color.TRANSPARENT, ink, position = first)
                }
                layout.rows.forEach { line ->
                    val row = row()
                    var position = 0
                    line.forEach { span ->
                        spacer(row, position, span.first)
                        val hue = runCatching { Color.parseColor(span.event.color) }.getOrDefault(accent)
                        val title = (if (span.carryIn) "‹ " else "") + span.event.title + if (span.carryOut) " ›" else ""
                        cell(row, span.last - span.first + 1, title, span.event.title, 12f,
                            ColorUtils.blendARGB(base, hue, .24f), ink, hue, eventLink(context, span.event, range),
                            position = span.first, maxLines = frame.eventLines)
                        position = span.last + 1
                    }
                    spacer(row, position, 7)
                    drawRow(row)
                }
                if (layout.hidden.any { it > 0 }) {
                    val row = row()
                    layout.hidden.forEachIndexed { index, count ->
                        cell(row, 1, if (count > 0) "+$count" else " ", if (count > 0) "$count more entries" else "",
                            11f, Color.TRANSPARENT, accent, click = widgetOpen(context, "day", range.first.plusDays(index.toLong()).toString()), center = true, position = index)
                    }
                    drawRow(row)
                }
            }
            view.setTextColor(R.id.calendar_status, accent)
            view.setTextViewText(R.id.calendar_status, frame.status)
            view.setViewVisibility(R.id.calendar_status, if (frame.status.isEmpty()) View.GONE else View.VISIBLE)
            view.setOnClickPendingIntent(R.id.calendar_status, if (frame.connected) control(context, id, "refresh") else widgetOpen(context, "connect-widgets"))
            return view
        }

        private fun title(range: WeekRange): String {
            fun show(date: LocalDate, format: String) = date.format(DateTimeFormatter.ofPattern(format, Locale.UK))
            return when {
                range.first.month == range.last.month -> show(range.first, "d") + "–" + show(range.last, "d MMM yyyy")
                range.first.year == range.last.year -> show(range.first, "d MMM") + "–" + show(range.last, "d MMM yyyy")
                else -> show(range.first, "d MMM yy") + "–" + show(range.last, "d MMM yy")
            }
        }

        private fun eventLink(context: Context, event: DayEvent, range: WeekRange) =
            widgetOpen(context, "event", maxOf(event.start, range.first).toString(), event.id)

        private fun control(context: Context, id: Int, action: String): PendingIntent {
            val intent = Intent(context, CalendarReceiver::class.java).setAction("net.five5stones.familyhuddle.CALENDAR")
                .setData(Uri.parse("familyhuddle://calendar/$id/$action")).putExtra("widget", id).putExtra("command", action)
            return PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        }
    }
}
