package net.five5stones.familyhuddle

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.ClipData
import android.content.ComponentName
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.view.View
import android.webkit.CookieManager
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONObject
import java.io.File
import java.time.LocalDate
import java.util.concurrent.Executors

internal fun Activity.column(): LinearLayout = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
internal fun LinearLayout.text(value: String, size: Float = 16f): TextView = TextView(context).also {
    it.text = value; it.textSize = size; it.setPadding(12.dp(context), 8.dp(context), 12.dp(context), 8.dp(context)); addView(it)
}
internal fun LinearLayout.button(label: String, action: () -> Unit): Button = Button(context).also {
    it.text = label; it.isAllCaps = false; it.setOnClickListener { action() }; addView(it)
}
internal fun Int.dp(context: android.content.Context) = (this * context.resources.displayMetrics.density).toInt()
internal fun Activity.inset(view: View) {
    ViewCompat.setOnApplyWindowInsetsListener(view) { v, insets ->
        val bounds = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
        val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
        v.setPadding(bounds.left, bounds.top, bounds.right, maxOf(bounds.bottom, keyboard))
        insets
    }
}

internal object Navigation {
    val id = Regex("[a-f0-9-]{36}")
    private val eventId = Regex("[a-f0-9-]{36}(--[0-9]{4}-[0-9]{2}-[0-9]{2}|-[0-9]{4})?")
    fun route(intent: Intent): String = when (intent.getStringExtra("screen")) {
        "day", "event", "add-event", "add-task" -> {
            val date = runCatching { LocalDate.parse(intent.getStringExtra("date")) }.getOrNull()
            val entry = intent.getStringExtra("record").orEmpty()
            if (date == null || date.year !in 1900..9999) "/"
            else "/?open=" + intent.getStringExtra("screen") + "&date=" + date + if (eventId.matches(entry)) "&id=" + entry else ""
        }
        "shopping", "add-item" -> {
            val list = intent.getStringExtra("record").orEmpty()
            "/lists?view=shopping" + (if (id.matches(list)) "&list=$list" else "") +
                (if (intent.getStringExtra("screen") == "add-item") "&add=1" else "")
        }
        "prices" -> {
            val store = intent.getStringExtra("record").orEmpty()
            val date = runCatching { LocalDate.parse(intent.getStringExtra("date")) }.getOrNull()
            val product = intent.getStringExtra("product").orEmpty()
            "/lists?view=reports" + (if (id.matches(store)) "&store=$store" else "") +
                (if (date != null) "&from=$date" else "") + (if (id.matches(product)) "&product=$product" else "")
        }
        else -> "/"
    }
}

class MainActivity : ComponentActivity() {
    private val executor = Executors.newSingleThreadExecutor()
    private lateinit var state: State
    private lateinit var root: LinearLayout
    private lateinit var web: WebView
    private var showingSettings = false
    private var approvingWidgets = false
    private var exchangingWidgets = false
    private val pairingHandler = Handler(Looper.getMainLooper())
    private var upload: ValueCallback<Array<Uri>>? = null
    private var captureUri: Uri? = null
    private val chooseFile = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        finishFileChoice(result.resultCode, result.data)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        state = State(this)
        root = column()
        setContentView(root)
        inset(root)
        web = WebView(this)
        prepareWeb()
        display(intent)
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (approvingWidgets) settings()
                else if (showingSettings && state.server.isNotEmpty()) open("/", needsMainPage())
                else if (!showingSettings && web.canGoBack()) web.goBack()
                else finish()
            }
        })
    }

    override fun onStart() {
        super.onStart()
        WidgetWork.refreshFromLifecycle(this)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        display(intent)
    }

    private fun display(intent: Intent) {
        val screen = intent.getStringExtra("screen")
        when {
            state.server.isEmpty() -> settings(connectAfterSaving = screen == "connect-widgets")
            intent.action == "net.five5stones.familyhuddle.WIDGET_SETTINGS" || screen == "settings" -> settings()
            screen == "connect-widgets" && state.connection() == null -> beginWidgetApproval()
            else -> open(Navigation.route(intent))
        }
    }

    private fun prepareWeb() {
        web.settings.apply {
            @Suppress("SetJavaScriptEnabled")
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = true
            mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW
            javaScriptCanOpenWindowsAutomatically = false
            setSupportMultipleWindows(false)
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false)
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): android.webkit.WebResourceResponse? {
                val uri = request.url
                if (request.method == "POST" && uri.path == "/api/v1/widgets/pair/approve" &&
                    uri.scheme == "https" && origin("https://" + uri.encodedAuthority) == state.server) {
                    pairingHandler.post {
                        if (approvingWidgets) finishWidgetApproval(state.pairing, retries = 3)
                    }
                }
                if (uri.path == "/session" && uri.scheme == "https" && origin("https://" + uri.encodedAuthority) == state.server &&
                    request.method in setOf("DELETE", "POST") && state.connection() != null) {
                    state.clear()
                    WidgetWork.cancel(this@MainActivity)
                    WidgetWork.render(this@MainActivity)
                }
                return null
            }
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val uri = request.url
                val same = uri.scheme == "https" && origin("https://" + uri.encodedAuthority) == state.server
                if (same) return false
                if (request.isForMainFrame && request.hasGesture() && uri.scheme in setOf("https", "mailto", "tel", "otpauth")) {
                    runCatching { startActivity(Intent(Intent.ACTION_VIEW, uri)) }
                }
                return true
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, result: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                upload?.onReceiveValue(null)
                upload = result
                val types = params.acceptTypes.filter(String::isNotBlank)
                val pick = Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).apply {
                    type = types.singleOrNull() ?: "*/*"
                    if (types.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray())
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
                }
                val chooser = Intent.createChooser(pick, "Choose file")
                captureUri = null
                if (types.any { it.startsWith("image/") }) {
                    val folder = File(cacheDir, "receipts").apply { mkdirs(); listFiles()?.forEach { it.delete() } }
                    val uri = FileProvider.getUriForFile(this@MainActivity, "$packageName.files", File(folder, "receipt.jpg"))
                    captureUri = uri
                    val camera = Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
                        putExtra(MediaStore.EXTRA_OUTPUT, uri)
                        clipData = ClipData.newRawUri("Receipt photo", uri)
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
                    }
                    chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, arrayOf(camera))
                }
                val launched = runCatching { chooseFile.launch(chooser) }.isSuccess
                if (!launched) { upload?.onReceiveValue(null); upload = null }
                return true
            }
        }
    }

    private fun finishFileChoice(resultCode: Int, data: Intent?) {
        val files = when {
            resultCode != RESULT_OK -> null
            data?.clipData != null -> data.clipData?.let { clip -> Array(clip.itemCount) { clip.getItemAt(it).uri } }
            data?.data != null -> arrayOf(data.data!!)
            else -> captureUri?.let { arrayOf(it) }
        }
        upload?.onReceiveValue(files?.filter { it.scheme == "content" }?.toTypedArray())
        upload = null
        captureUri = null
    }

    private fun needsMainPage(): Boolean {
        val uri = web.url?.let(Uri::parse) ?: return true
        return !web.url.orEmpty().startsWith(state.server + "/") || uri.getQueryParameter("connect") == "android"
    }

    private fun open(path: String, reload: Boolean = true, approval: Boolean = false) {
        if (state.server.isEmpty()) { settings(); return }
        showingSettings = false
        approvingWidgets = approval
        root.removeAllViews()
        if (approval) root.button("Finish widget connection") {
            finishWidgetApproval(state.pairing, onFailure = ::showPairingMessage)
        }
        root.addView(web, LinearLayout.LayoutParams(-1, 0, 1f))
        if (reload || web.url.isNullOrBlank()) web.loadUrl(state.server + path)
    }

    private fun beginWidgetApproval() {
        val verifier = randomVerifier()
        state.pairing = verifier
        open("/?connect=android#widget-pair=" + challenge(verifier), approval = true)
    }

    private fun showPairingMessage(message: String) {
        android.widget.Toast.makeText(this, message, android.widget.Toast.LENGTH_LONG).show()
    }

    private fun finishWidgetApproval(verifier: String, retries: Int = 0, onFailure: ((String) -> Unit)? = null) {
        if (exchangingWidgets || verifier.isEmpty() || state.pairing != verifier || isDestroyed || isFinishing) return
        val server = state.server
        exchangingWidgets = true
        executor.execute {
            val result = runCatching { HuddleApi.request(server, "/pair/exchange", method = "POST",
                body = JSONObject().put("verifier", verifier)) }
            runOnUiThread {
                exchangingWidgets = false
                if (isDestroyed || isFinishing || state.server != server || state.pairing != verifier) return@runOnUiThread
                result.onSuccess {
                    state.connect(it)
                    WidgetWork.schedule(this)
                    WidgetWork.refresh(this)
                    if (approvingWidgets || showingSettings) open("/")
                    showPairingMessage("Widgets connected")
                }.onFailure { error ->
                    if (retries > 0 && approvingWidgets && error is HttpProblem && error.status == 404) {
                        // The WebView hook runs as the approval POST starts, before the server commits it.
                        pairingHandler.postDelayed({ finishWidgetApproval(verifier, retries - 1) }, 1_500)
                    } else {
                        val report = onFailure ?: if (approvingWidgets) ::showPairingMessage else null
                        report?.invoke(error.message ?: "Widget connection failed.")
                    }
                }
            }
        }
    }

    private fun disconnect(after: () -> Unit) {
        val old = state.connection()
        state.clear()
        WidgetWork.cancel(this)
        WidgetWork.render(this)
        CookieManager.getInstance().removeAllCookies { CookieManager.getInstance().flush() }
        web.stopLoading()
        web.clearHistory()
        web.loadUrl("about:blank")
        if (old != null) executor.execute { runCatching { HuddleApi.request(old.server, "/disconnect", old.token, "DELETE") } }
        after()
    }

    private fun settings(connectAfterSaving: Boolean = false) {
        showingSettings = true
        approvingWidgets = false
        root.removeAllViews()
        val scroll = ScrollView(this)
        val body = column()
        root.addView(scroll)
        scroll.addView(body)
        body.text(if (state.server.isEmpty()) "Connect to Family Huddle" else "Widgets & Settings", 24f)
        val address = EditText(this).apply {
            hint = "https://your-server"
            inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_URI
            setText(state.server)
        }
        body.addView(address)
        val message = body.text("")
        body.button("Save server") {
            val next = origin(address.text.toString())
            if (next == null) message.text = "Enter an HTTPS server address without a path."
            else if (next == state.server) settings()
            else if (state.server.isEmpty()) {
                state.server = next
                if (connectAfterSaving) beginWidgetApproval() else open("/")
            }
            else android.app.AlertDialog.Builder(this).setMessage("Changing server disconnects this phone and clears widget data.")
                .setNegativeButton("Cancel", null).setPositiveButton("Change server") { _, _ ->
                    disconnect { state.server = next; settings() }
                }.show()
        }
        if (state.server.isEmpty()) return
        body.button("Open Family Huddle") { open("/", needsMainPage()) }
        val connected = state.connection()
        body.text(connected?.let { "Widgets connected as ${it.username}" } ?: "Widgets are disconnected")
        if (connected == null) {
            body.button("Sign in and approve widgets", ::beginWidgetApproval)
            if (state.pairing.isNotEmpty()) body.button("Finish connection") {
                finishWidgetApproval(state.pairing) { message.text = it }
            }
        } else {
            body.button("Disconnect widgets and sign out on this phone") { disconnect { settings() } }
            body.button("Refresh widgets now") { WidgetWork.refresh(this); message.text = "Refresh requested" }
        }
        body.text("Background refresh")
        val intervals = listOf(15, 30, 60)
        val picker = android.widget.Spinner(this).apply {
            adapter = android.widget.ArrayAdapter(this@MainActivity, android.R.layout.simple_spinner_dropdown_item, intervals.map { "$it minutes" })
            setSelection(intervals.indexOf(state.interval).coerceAtLeast(0))
        }
        body.addView(picker)
        body.button("Save refresh setting") {
            state.interval = intervals[picker.selectedItemPosition]
            WidgetWork.schedule(this)
            message.text = "Refresh setting saved"
        }
        body.text("Long-press the home screen, choose Widgets, then Family Huddle. Each widget has its own filters and privacy settings.")
        val manager = getSystemService(AppWidgetManager::class.java)
        WidgetWork.installed(this).groupBy { it.first }.forEach { (kind, widgets) ->
            widgets.forEachIndexed { index, (_, id) ->
                val number = if (widgets.size > 1) " ${index + 1}" else ""
                body.button("Configure ${kind.title}$number") {
                    startActivity(Intent(this, ConfigureWidgetActivity::class.java).putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id))
                }
            }
        }
        if (manager.isRequestPinAppWidgetSupported) WidgetKind.entries.forEach { kind ->
            body.button("Pin ${kind.title}") { manager.requestPinAppWidget(ComponentName(this, kind.receiver), null, null) }
        }
    }

    override fun onDestroy() {
        upload?.onReceiveValue(null)
        pairingHandler.removeCallbacksAndMessages(null)
        executor.shutdown()
        (web.parent as? LinearLayout)?.removeView(web)
        web.destroy()
        super.onDestroy()
    }
}
