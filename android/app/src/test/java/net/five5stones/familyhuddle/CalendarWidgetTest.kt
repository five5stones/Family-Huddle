package net.five5stones.familyhuddle

import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.LocalDate

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "en-rGB-mdpi")
class CalendarWidgetTest {
    private val first = LocalDate.parse("2026-12-14")
    private val disconnected = CalendarFrame(1, first, first.plusDays(6), false, false, false, 4, emptyList(), "Connect Family Huddle")

    @Test fun refreshButtonIsVisibleAndRequestsTheCalendarRefresh() {
        val context = RuntimeEnvironment.getApplication()
        val widget = CalendarReceiver.render(context, disconnected.copy(connected = true, status = ""))
            .apply(context, FrameLayout(context))
        val button = widget.findViewById<View>(R.id.refresh)

        assertEquals("Refresh now", button.contentDescription)
        assertEquals(View.VISIBLE, button.visibility)
        assertTrue(button.performClick())
        val request = shadowOf(context).broadcastIntents.last()
        assertEquals("refresh", request.getStringExtra("command"))
        assertEquals(disconnected.widgetId, request.getIntExtra("widget", -1))
    }

    @Test fun disconnectedCalendarDateAndAddButtonsOpenTheCalendar() {
        val context = RuntimeEnvironment.getApplication()
        val widget = CalendarReceiver.render(context, disconnected).apply(context, FrameLayout(context))

        assertTrue(widget.findViewById<View>(R.id.calendar_day_1).performClick())
        val day = shadowOf(context).nextStartedActivity
        assertEquals("day", day.getStringExtra("screen"))
        assertEquals("2026-12-14", day.getStringExtra("date"))

        assertTrue(widget.findViewById<View>(R.id.add).performClick())
        assertEquals("add-event", shadowOf(context).nextStartedActivity.getStringExtra("screen"))

        assertTrue(widget.findViewById<View>(R.id.calendar_status).performClick())
        assertEquals("connect-widgets", shadowOf(context).nextStartedActivity.getStringExtra("screen"))
    }

    @Test fun launcherHasSpaceForEveryDateAtNormalAndLargeFontSizes() {
        val context = RuntimeEnvironment.getApplication()
        for (scale in listOf(1f, 1.5f)) {
            val config = android.content.res.Configuration(context.resources.configuration).apply { fontScale = scale }
            val host = context.createConfigurationContext(config)
            val widget = CalendarReceiver.render(host, disconnected).apply(host, FrameLayout(host))
            widget.measure(View.MeasureSpec.makeMeasureSpec(220, View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(128, View.MeasureSpec.EXACTLY))
            widget.layout(0, 0, 220, 128)
            val headings = widget.findViewById<LinearLayout>(R.id.calendar_headings)
            val status = widget.findViewById<TextView>(R.id.calendar_status)
            assertEquals(7, headings.childCount)
            assertTrue(headings.bottom <= status.top)
            assertEquals(disconnected.status, status.text.toString())
            for (i in 0 until headings.childCount) {
                val column = headings.getChildAt(i) as ViewGroup
                val day = column.getChildAt(0) as TextView
                val number = column.getChildAt(1) as TextView
                assertEquals((14 + i).toString(), number.text.toString())
                assertEquals(0, number.layout.getEllipsisCount(0))
                assertTrue(day.bottom <= number.top)
                assertTrue(number.bottom <= column.height)
                assertTrue(number.height >= number.lineHeight)
            }
        }
    }

    @Test fun aPopulatedWeekKeepsTheDatesAboveTheEvents() {
        val context = RuntimeEnvironment.getApplication()
        val events = listOf(DayEvent("holiday", first, first.plusDays(2), "", "Holiday", "#51418b"),
            DayEvent("appointment", first, first, "10:00", "Appointment", "#bf5738"))
        val widget = CalendarReceiver.render(context, disconnected.copy(connected = true, events = events, status = ""))
            .apply(context, FrameLayout(context))
        widget.measure(View.MeasureSpec.makeMeasureSpec(320, View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(220, View.MeasureSpec.EXACTLY))
        widget.layout(0, 0, 320, 220)
        val headings = widget.findViewById<LinearLayout>(R.id.calendar_headings)
        val rows = widget.findViewById<LinearLayout>(R.id.calendar_rows)
        assertEquals(headings.bottom, rows.top)
        assertEquals(2, rows.childCount)
        assertEquals("Holiday", rows.getChildAt(0).findViewById<TextView>(R.id.chip).text.toString())
        assertEquals("Appointment", rows.getChildAt(1).findViewById<TextView>(R.id.chip).text.toString())
    }

    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun eventTitlesWrapAndFitInsideTheWidgetRows() {
        val context = RuntimeEnvironment.getApplication()
        val event = DayEvent("lesson", first, first, "", "Piano lesson", "#51418b")
        for (lines in 1..2) {
            val frame = disconnected.copy(connected = true, events = listOf(event), status = "", eventLines = lines)
            val widget = CalendarReceiver.render(context, frame).apply(context, FrameLayout(context))
            val height = if (lines == 1) 122 else 260
            widget.measure(View.MeasureSpec.makeMeasureSpec(330, View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY))
            widget.layout(0, 0, 330, height)

            val rows = widget.findViewById<LinearLayout>(R.id.calendar_rows)
            val chip = rows.findViewById<TextView>(R.id.chip)
            val textLayout = chip.layout
            assertEquals(lines, textLayout.lineCount)
            assertTrue(chip.height >= textLayout.height + chip.compoundPaddingTop + chip.compoundPaddingBottom)
            assertTrue(rows.bottom <= height - widget.paddingBottom)
            if (lines == 2) assertEquals(0, textLayout.getEllipsisCount(1))
            else assertTrue(textLayout.getEllipsisCount(0) > 0)
        }
    }

    @Test fun reapplyingAnUpdatedWeekReusesTheLauncherRows() {
        val context = RuntimeEnvironment.getApplication()
        val event = DayEvent("holiday", first, first.plusDays(2), "", "Holiday", "#51418b")
        val connected = disconnected.copy(connected = true, events = listOf(event), status = "")
        val widget = CalendarReceiver.render(context, connected).apply(context, FrameLayout(context))
        val rows = widget.findViewById<LinearLayout>(R.id.calendar_rows)
        val firstRow = rows.getChildAt(0)
        val heading = widget.findViewById<TextView>(R.id.calendar_date_1)
        CalendarReceiver.render(context, connected.copy(events = listOf(event.copy(title = "Family holiday"))))
            .reapply(context, widget)

        assertSame(heading, widget.findViewById<TextView>(R.id.calendar_date_1))
        assertSame(firstRow, rows.getChildAt(0))
        assertEquals(1, rows.childCount)
        assertEquals("Family holiday", firstRow.findViewById<TextView>(R.id.chip).text.toString())
    }

    @Test fun repeatedLauncherCallbacksReuseThePreviousFrame() {
        val frames = CalendarFrames()
        assertTrue(frames.changed(disconnected))
        frames.record(disconnected)
        assertFalse(frames.changed(disconnected.copy()))
        assertTrue(frames.changed(disconnected.copy(widgetId = 2)))
        assertTrue(frames.changed(disconnected.copy(first = first.plusWeeks(1))))
        assertTrue(frames.changed(disconnected.copy(lanes = 3)))
        assertTrue(frames.changed(disconnected.copy(eventLines = 2)))
        assertTrue(frames.changed(disconnected.copy(connected = true, status = "")))
        frames.forget(disconnected.widgetId)
        assertTrue(frames.changed(disconnected))
    }
}
