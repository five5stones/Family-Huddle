package net.five5stones.familyhuddle

import android.content.Intent
import android.webkit.WebView
import android.widget.LinearLayout
import android.widget.ScrollView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class MainActivityTest {
    @Before fun configureServer() {
        State(RuntimeEnvironment.getApplication()).server = "https://huddle.example"
    }

    @Test fun launcherOpensCalendarWithoutASettingsBar() {
        Robolectric.buildActivity(MainActivity::class.java, Intent(Intent.ACTION_MAIN)).setup().use { controller ->
            val root = controller.get().findViewById<android.widget.FrameLayout>(android.R.id.content)
                .getChildAt(0) as LinearLayout
            assertEquals(1, root.childCount)
            val web = root.getChildAt(0) as WebView
            assertEquals("https://huddle.example/", shadowOf(web).lastLoadedUrl)
        }
    }

    @Test fun launcherShortcutStillOpensWidgetSetup() {
        Robolectric.buildActivity(MainActivity::class.java,
            Intent("net.five5stones.familyhuddle.WIDGET_SETTINGS")).setup().use { controller ->
            val root = controller.get().findViewById<android.widget.FrameLayout>(android.R.id.content)
                .getChildAt(0) as LinearLayout
            assertTrue(root.getChildAt(0) is ScrollView)
        }
    }
}
