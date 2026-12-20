package net.five5stones.familyhuddle

import androidx.work.Configuration
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.testing.SynchronousExecutor
import androidx.work.testing.WorkManagerTestInitHelper
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.time.ZoneId
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class WidgetRefreshTest {
    @Test fun repeatedLauncherUpdatesDoNotReplaceThePendingRefresh() {
        val context = RuntimeEnvironment.getApplication()
        WorkManagerTestInitHelper.initializeTestWorkManager(context,
            Configuration.Builder().setExecutor(SynchronousExecutor()).build())
        val work = WorkManager.getInstance(context)
        fun jobs() = work.getWorkInfosForUniqueWork("huddle-widget-refresh").get(5, TimeUnit.SECONDS)

        WidgetWork.refresh(context, afterCurrent = false)
        val first = jobs().single()
        repeat(6) { WidgetWork.refresh(context, afterCurrent = false) }
        assertEquals(listOf(first.id), jobs().map { it.id })
        assertEquals(WorkInfo.State.ENQUEUED, jobs().single().state)

        // The user changes the displayed week while the first refresh is still pending.
        WidgetWork.refresh(context)
        val queued = jobs()
        assertEquals(2, queued.size)
        assertTrue(queued.any { it.id == first.id && it.state == WorkInfo.State.ENQUEUED })
        assertTrue(queued.any { it.id != first.id && it.state == WorkInfo.State.BLOCKED })
    }

    @Test fun weeklyRefreshTargetsTheVisibleWeekWithOneLeadingSlash() {
        val config = JSONObject().put("cursor", "2026-12-16").put("member", "A & B")
        val path = widgetPath(WidgetKind.CALENDAR, config, ZoneId.of("Europe/London"))
        assertEquals("/calendar?from=2026-12-14&to=2026-12-20&member=A%20%26%20B", path)
    }
}
