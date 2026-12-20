package net.five5stones.familyhuddle

import android.content.Intent
import android.webkit.CookieManager
import android.webkit.WebView
import android.widget.LinearLayout
import android.widget.ScrollView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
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

    @Test fun widgetConnectOpensCalendarWithoutAnApprovalPage() {
        val intent = Intent().putExtra("screen", "connect-widgets")
        Robolectric.buildActivity(MainActivity::class.java, intent).setup().use { controller ->
            val root = controller.get().findViewById<android.widget.FrameLayout>(android.R.id.content)
                .getChildAt(0) as LinearLayout
            assertEquals(1, root.childCount)
            assertEquals("https://huddle.example/", shadowOf(root.getChildAt(0) as WebView).lastLoadedUrl)
        }
    }

    @Test fun signingOutBlocksTheOldWidgetSessionAndAllowsTheNextLogin() {
        val state = State(RuntimeEnvironment.getApplication())
        val cookies = CookieManager.getInstance()
        val first = "huddle=" + "a".repeat(64)
        val second = "huddle=" + "b".repeat(64)
        cookies.setCookie(state.server, first)
        val previous = requireNotNull(state.widgetSession())
        assertEquals(first, previous.cookie)
        assertTrue(state.canConnect(previous))

        state.endWebSession()
        assertFalse(state.canConnect(previous))
        cookies.setCookie(state.server, second)
        val next = requireNotNull(state.widgetSession())
        assertEquals(second, next.cookie)
        assertTrue(state.canConnect(next))
    }

    @Test fun widgetPairingUsesOnlyTheFamilyHuddleCookie() {
        val cookie = "huddle=" + "a".repeat(64)
        assertEquals(cookie, huddleCookie("language=en; other=example; $cookie"))
        assertNull(huddleCookie("huddle=invalid; other=$cookie"))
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
