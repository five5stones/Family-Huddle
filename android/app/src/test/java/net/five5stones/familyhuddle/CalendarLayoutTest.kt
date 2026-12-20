package net.five5stones.familyhuddle

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate

class CalendarLayoutTest {
    private val monday = LocalDate.parse("2026-12-28")

    private fun event(id: String, from: Long, to: Long = from, time: String = "") =
        DayEvent(id, monday.plusDays(from), monday.plusDays(to), time, id, "#51418b")

    @Test fun defaultLauncherHeightLeavesAnEventRowWhenTheWeekHasLoaded() {
        assertTrue(calendarLanes(122, 1f, showsStatus = false) >= 1)
        assertTrue(calendarLanes(122, 1f, showsStatus = true) < calendarLanes(122, 1f, showsStatus = false))
    }

    @Test fun tallWidgetHasRoomForMoreThanOneTwoLineEventRow() {
        assertTrue(calendarLanes(122, 1f, showsStatus = false, eventLines = 2) < 2)
        assertTrue(calendarLanes(260, 1f, showsStatus = true, eventLines = 2) >= 2)
        assertTrue(calendarLanes(300, 1.5f, showsStatus = false, eventLines = 2) >= 2)
    }

    @Test fun emptyWeekHasNoHiddenEntries() {
        assertEquals(List(7) { 0 }, weekLayout(monday, emptyList(), 4).hidden)
    }

    @Test fun overlappingSpansClipAcrossWeekAndYearBoundaries() {
        val layout = weekLayout(monday, listOf(event("holiday", -2, 10), event("leave", 0, 4), event("visit", 5, 6)), 4)
        val whole = layout.rows[0].single()
        assertEquals(0, whole.first)
        assertEquals(6, whole.last)
        assertTrue(whole.carryIn)
        assertTrue(whole.carryOut)
        assertEquals(listOf("leave", "visit"), layout.rows[1].map { it.event.id })
        assertEquals(4, layout.rows[1][0].last)
    }

    @Test fun overflowCountsEveryAffectedDateAndTimedEventsSortChronologically() {
        val events = listOf(event("span", 0, 6), event("late", 2, time = "19:30"),
            event("first", 2, time = "08:00"), event("mid", 2, time = "12:00"), event("last", 2, time = "22:15"))
        val layout = weekLayout(monday, events, 3)
        assertEquals(listOf("first", "mid"), layout.rows.drop(1).flatten().map { it.event.id })
        assertEquals(listOf(0, 0, 2, 0, 0, 0, 0), layout.hidden)
        assertEquals(listOf(1, 1, 5, 1, 1, 1, 1), weekLayout(monday, events, 0).hidden)
    }

    @Test fun durationIsLocalCalendarDaysAtUkDstTransition() {
        val week = LocalDate.parse("2027-03-22")
        val event = DayEvent("leave", week.plusDays(5), week.plusDays(7), "", "Leave", "#4422a0")
        val cell = weekLayout(week, listOf(event), 1).rows.single().single()
        assertEquals(5, cell.first)
        assertEquals(6, cell.last)
        assertTrue(cell.carryOut)
    }

    @Test fun serverOriginAllowsHttpsPortsAndRejectsCredentialsPathsOrCleartext() {
        assertEquals("https://huddle.example:8443", origin(" https://huddle.example:8443/ "))
        assertNotNull(origin("https://house.example"))
        for (invalid in listOf("http://example.org", "https://example.org/users", "https://user@example.org",
            "https://example.org?secret=1", "https://example.org/#hello", "file:///tmp")) assertNull(invalid, origin(invalid))
    }
}
