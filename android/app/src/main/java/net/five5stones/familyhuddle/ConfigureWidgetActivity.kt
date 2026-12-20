package net.five5stones.familyhuddle

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.Intent
import android.os.Bundle
import android.widget.ArrayAdapter
import android.widget.CheckBox
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Spinner
import org.json.JSONObject
import java.util.concurrent.Executors

class ConfigureWidgetActivity : Activity() {
    private val executor = Executors.newSingleThreadExecutor()
    private lateinit var state: State
    private var widgetId = AppWidgetManager.INVALID_APPWIDGET_ID

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setResult(RESULT_CANCELED)
        widgetId = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        val kind = WidgetKind.of(this, widgetId)
        if (kind == null) { finish(); return }
        state = State(this)
        val scroll = ScrollView(this)
        val body = column()
        scroll.addView(body)
        setContentView(scroll)
        inset(scroll)
        body.text(kind.title, 24f)
        val config = state.config(widgetId)
        val fields = column()
        body.addView(fields)
        val visible = fields.checkbox(
            if (kind == WidgetKind.PRICES) "Hide prices on the home screen" else "Hide names on the home screen",
            config.optBoolean("private"))
        val done = if (kind in listOf(WidgetKind.TASKS, WidgetKind.SHOPPING)) fields.checkbox("Show completed items", config.optBoolean("done")) else null
        val sunday = if (kind == WidgetKind.CALENDAR) fields.checkbox("Start weeks on Sunday", config.optBoolean("sunday")) else null
        val agenda = if (kind == WidgetKind.CALENDAR) fields.checkbox("Use compact agenda instead of the week grid", config.optBoolean("agenda")) else null
        val theme = fields.choice("Appearance", listOf("" to "System", "light" to "Light", "dark" to "Dark"), config.optString("theme"))
        val options = column()
        fields.addView(options)
        val selections = mutableMapOf<String, Choice>()
        val info = body.text("")
        val save = body.button("Save widget") {
            config.put("private", visible.isChecked).put("theme", theme.value())
            done?.let { config.put("done", it.isChecked) }
            sunday?.let { config.put("sunday", it.isChecked) }
            agenda?.let { config.put("agenda", it.isChecked) }
            selections.forEach { (key, choice) -> config.put(key, choice.value()) }
            state.saveConfig(widgetId, config)
            setResult(RESULT_OK, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId))
            WidgetWork.schedule(this)
            WidgetWork.render(this)
            WidgetWork.refresh(this)
            finish()
        }
        val connection = state.connection()
        if (connection == null) {
            info.text = "Connect in Family Huddle to load lists, stores and member filters."
            body.button("Connect Family Huddle") { startActivity(widgetActivity(this, "connect-widgets")) }
        } else {
            save.isEnabled = false
            info.text = "Loading filters…"
            executor.execute {
                val result = runCatching { HuddleApi.request(connection.server, "/profile", connection.token) }
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    save.isEnabled = true
                    result.onSuccess { profile ->
                        if (state.connection() != connection) return@onSuccess
                        state.updateZone(profile.optString("timezone"))
                        fun select(key: String, label: String, items: List<Pair<String, String>>) {
                            selections[key] = options.choice(label, items, config.optString(key))
                        }
                        if (kind == WidgetKind.CALENDAR || kind == WidgetKind.TASKS) {
                            val choices = listOf("" to "Everyone") + profile.objects("members").map { it.getString("id") to it.getString("name") }
                            select("member", "Family member", choices)
                        }
                        if (kind == WidgetKind.SHOPPING) {
                            select("list", "Shopping list", listOf("" to "Default list") + profile.objects("lists").map { it.getString("id") to it.getString("name") })
                        }
                        if (kind == WidgetKind.SHOPPING || kind == WidgetKind.PRICES) {
                            select(if (kind == WidgetKind.SHOPPING) "shopStore" else "store", "Store", listOf("" to "All stores") +
                                profile.objects("stores").map { it.getString(if (kind == WidgetKind.SHOPPING) "name" else "id") to it.getString("name") })
                        }
                        info.text = ""
                    }.onFailure {
                        if (it is HttpProblem && it.status == 401) {
                            state.clear(connection)
                            WidgetWork.render(this)
                        }
                        info.text = "Filters unavailable. Existing settings can still be saved."
                    }
                }
            }
        }
    }

    override fun onDestroy() {
        executor.shutdown()
        super.onDestroy()
    }

    private fun LinearLayout.checkbox(label: String, checked: Boolean) = CheckBox(this@ConfigureWidgetActivity).also {
        it.text = label; it.isChecked = checked; addView(it)
    }

    private fun LinearLayout.choice(label: String, items: List<Pair<String, String>>, previous: String): Choice {
        val title = text(label)
        val spinner = Spinner(this@ConfigureWidgetActivity).also {
            it.id = android.view.View.generateViewId()
            it.adapter = ArrayAdapter(context, android.R.layout.simple_spinner_dropdown_item, items.map { item -> item.second })
            it.setSelection(items.indexOfFirst { item -> item.first == previous }.coerceAtLeast(0))
            addView(it)
        }
        title.labelFor = spinner.id
        return Choice(spinner, items)
    }

    private data class Choice(val spinner: Spinner, val items: List<Pair<String, String>>) {
        fun value() = items[spinner.selectedItemPosition].first
    }
}
