package net.five5stones.familyhuddle

import java.time.LocalDate
import java.time.temporal.ChronoUnit

internal data class DayEvent(val id: String, val start: LocalDate, val end: LocalDate, val time: String,
    val title: String, val color: String)
internal data class EventCell(val event: DayEvent, val first: Int, val last: Int, val carryIn: Boolean, val carryOut: Boolean)
internal data class WeekLayout(val rows: List<List<EventCell>>, val hidden: List<Int>)

internal fun weekLayout(first: LocalDate, events: List<DayEvent>, height: Int): WeekLayout {
    val last = first.plusDays(6)
    val cells = events.filter { it.start <= last && it.end >= first && it.start <= it.end }.map {
        EventCell(it, ChronoUnit.DAYS.between(first, maxOf(first, it.start)).toInt(),
            ChronoUnit.DAYS.between(first, minOf(last, it.end)).toInt(), (it.start < first), (it.end > last))
    }
    val lanes = mutableListOf<MutableList<EventCell>>()
    val pinned = cells.filter { it.event.time.isEmpty() || it.first != it.last || it.carryIn || it.carryOut }
        .sortedWith(compareBy<EventCell> { it.first }.thenByDescending { it.last }.thenBy { it.event.title }.thenBy { it.event.id })
    for (cell in pinned) {
        val lane = lanes.firstOrNull { lane -> lane.none { it.last >= cell.first && it.first <= cell.last } }
            ?: mutableListOf<EventCell>().also(lanes::add)
        lane.add(cell)
    }
    val times = cells.filterNot(pinned.toHashSet()::contains).groupBy { it.first }
        .mapValues { (_, day) -> day.sortedWith(compareBy<EventCell> { it.event.time }.thenBy { it.event.id }) }
    val rows = lanes + List(times.values.maxOfOrNull(List<EventCell>::size) ?: 0) { index ->
        times.values.mapNotNull { it.getOrNull(index) }
    }
    val hidden = MutableList(7) { 0 }
    rows.drop(height).flatten().forEach { cell -> (cell.first..cell.last).forEach { hidden[it]++ } }
    return WeekLayout(rows.take(height).map { it.sortedBy(EventCell::first) }, hidden)
}

// Keep the launcher from reinflating an unchanged widget after a size or sync callback.
internal data class CalendarFrame(val widgetId: Int, val first: LocalDate, val today: LocalDate, val night: Boolean,
    val connected: Boolean, val agenda: Boolean, val lanes: Int, val events: List<DayEvent>, val status: String,
    val eventLines: Int = 1)

internal class CalendarFrames {
    private val frames = mutableMapOf<Int, CalendarFrame>()

    fun changed(frame: CalendarFrame) = frames[frame.widgetId] != frame
    fun record(frame: CalendarFrame) { frames[frame.widgetId] = frame }
    fun forget(id: Int) { frames.remove(id) }
}

internal fun calendarLanes(height: Int, fontScale: Float, showsStatus: Boolean, eventLines: Int = 1): Int {
    val scale = fontScale.coerceAtLeast(1f)
    val headerHeight = 44 + maxOf(38f, 33 * scale)
    val statusHeight = if (showsStatus) 15 * scale else 0f
    val overflowHeight = 14 * scale + 6
    val rowHeight = 14 * scale * eventLines + 6
    val eventHeight = height - headerHeight - statusHeight - overflowHeight
    return (eventHeight / rowHeight).toInt().coerceIn(0, 8)
}
