package net.five5stones.familyhuddle

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.webkit.CookieManager
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal fun origin(input: String): String? {
    val url = input.trim().toHttpUrlOrNull() ?: return null
    if (!url.isHttps || url.username.isNotEmpty() || url.password.isNotEmpty() || url.encodedPath != "/" ||
        url.query != null || url.fragment != null) return null
    return url.toString().removeSuffix("/")
}

internal data class Connection(val server: String, val token: String, val username: String, val expires: Long)

internal data class WidgetSession(val server: String, val cookie: String) {
    val id = challenge("$server/$cookie")
}

internal fun huddleCookie(cookies: String?): String? = cookies?.split(';')?.asSequence()
    ?.map(String::trim)?.firstOrNull { it.matches(Regex("huddle=[a-f0-9]{64}")) }

internal class State(context: Context) {
    private val prefs = context.getSharedPreferences("widget_state", Context.MODE_PRIVATE)
    var server: String
        get() = prefs.getString("server", "") ?: ""
        set(value) = synchronized(lock) { prefs.edit().putString("server", value).apply() }
    val zone: java.time.ZoneId
        get() = java.time.ZoneId.of(prefs.getString("zone", "Europe/London") ?: "Europe/London")
    fun updateZone(value: String) {
        if (value != zone.id && runCatching { java.time.ZoneId.of(value) }.isSuccess) prefs.edit().putString("zone", value).apply()
    }
    fun clearExpired() {
        if (prefs.contains("connection") && connection() == null) clear()
    }

    var interval: Int
        get() = prefs.getInt("interval", 30)
        set(value) { prefs.edit().putInt("interval", value).apply() }
    var notificationsEnabled: Boolean
        get() = prefs.getBoolean("notifications_enabled", false)
        set(value) { prefs.edit().putBoolean("notifications_enabled", value).apply() }
    var notificationAdvance: Int
        get() = prefs.getInt("notification_advance", 15)
        set(value) { prefs.edit().putInt("notification_advance", value).apply() }
    fun notificationSent(key: String): Boolean = prefs.getStringSet("notification_sent", emptySet()).orEmpty().contains(key)
    fun markNotificationSent(key: String) {
        val current=prefs.getStringSet("notification_sent", emptySet()).orEmpty().toMutableSet()
        current.add(key)
        prefs.edit().putStringSet("notification_sent", current.toList().takeLast(100).toSet()).apply()
    }
    fun widgetSession(): WidgetSession? {
        val configured = server
        if (configured.isEmpty()) return null
        val cookie = huddleCookie(CookieManager.getInstance().getCookie("$configured/api/v1/widgets/pair/approve")) ?: return null
        return WidgetSession(configured, cookie)
    }

    fun canConnect(session: WidgetSession): Boolean =
        session.server == server && prefs.getString("paired_session", null) != session.id

    fun connection(): Connection? {
        val configured = server
        val data = secret("connection")?.let(::JSONObject) ?: return null
        val expires = data.getLong("expires")
        if (expires <= System.currentTimeMillis() || data.getString("server") != configured) return null
        return Connection(configured, data.getString("token"), data.getString("username"), expires)
    }

    fun connect(session: WidgetSession, value: JSONObject): Boolean = synchronized(lock) {
        if (!canConnect(session) || widgetSession() != session || connection() != null) return@synchronized false
        clear()
        saveSecret("connection", value.put("server", session.server).toString())
        rememberSession(session)
        true
    }

    fun endWebSession() = synchronized(lock) {
        rememberSession(widgetSession())
        clear()
    }

    private fun rememberSession(session: WidgetSession?) {
        if (session != null) prefs.edit().putString("paired_session", session.id).apply()
    }

    fun clear(expected: Connection? = null) = synchronized(lock) {
        if (expected != null) {
            if (connection() != expected) return@synchronized
            // Keep a device revocation in effect until the user starts a new web session.
            rememberSession(widgetSession())
        }
        val edit = prefs.edit().remove("connection").remove("pairing")
        prefs.all.keys.filter { it.startsWith("snapshot:") || it.startsWith("status:") || it.startsWith("history:") }.forEach(edit::remove)
        // Filters can contain household identifiers. Drop them when switching accounts.
        prefs.all.keys.filter { it.startsWith("config:") }.forEach { name ->
            val config = JSONObject(prefs.getString(name, "{}") ?: "{}")
            listOf("member", "store", "shopStore", "list", "cursor").forEach(config::remove)
            edit.putString(name, config.toString())
        }
        edit.apply()
    }

    fun config(id: Int) = JSONObject(prefs.getString("config:$id", "{}") ?: "{}")
    fun saveConfig(id: Int, config: JSONObject) { prefs.edit().putString("config:$id", config.toString()).apply() }
    fun status(id: Int) = prefs.getString("status:$id", "").orEmpty()
    fun status(id: Int, value: String) { prefs.edit().putString("status:$id", value).apply() }

    fun snapshot(id: Int, request: String): JSONObject? {
        val connection = connection() ?: return null
        val saved = secret("snapshot:$id:" + challenge(request))?.let(::JSONObject) ?: return null
        if (saved.optLong("time") + TimeUnit.HOURS.toMillis(24) < System.currentTimeMillis()) return null
        if (saved.optLong("expires") != connection.expires) return null
        return saved
    }

    fun saveSnapshot(id: Int, path: String, data: JSONObject, expected: Connection) = synchronized(lock) {
        if (connection() != expected) return@synchronized
        val prefix = "snapshot:$id:"
        val name = prefix + challenge(path)
        saveSecret(name, JSONObject().put("time", System.currentTimeMillis())
            .put("expires", expected.expires).put("data", data).toString())
        val index = prefs.getString("history:$id", "").orEmpty().split(' ').filter { it.startsWith(prefix) && it != name }
        val keep = (listOf(name) + index).take(4)
        val edit = prefs.edit().putString("history:$id", keep.joinToString(" "))
        (index - keep.toSet()).forEach(edit::remove)
        edit.apply()
    }

    fun remove(id: Int) {
        val edit = prefs.edit().remove("config:$id").remove("history:$id").remove("status:$id")
        prefs.all.keys.filter { it.startsWith("snapshot:$id:") }.forEach(edit::remove)
        edit.apply()
    }

    private fun key(): SecretKey = synchronized(lock) {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey("huddle_widgets", null) as? SecretKey) ?: KeyGenerator.getInstance("AES", "AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder("huddle_widgets", KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
            generateKey()
        }
    }

    private fun cipher() = Cipher.getInstance("AES/GCM/NoPadding")
    private fun saveSecret(name: String, value: String?) {
        val edit = prefs.edit()
        if (value == null) edit.remove(name) else {
            val cipher = cipher().apply { init(Cipher.ENCRYPT_MODE, key()) }
            val sealed = cipher.iv + cipher.doFinal(value.toByteArray())
            edit.putString(name, Base64.encodeToString(sealed, Base64.NO_WRAP))
        }
        edit.apply()
    }

    private fun secret(name: String): String? {
        val encoded = prefs.getString(name, null) ?: return null
        return runCatching {
            val blob = Base64.decode(encoded, Base64.NO_WRAP)
            val cipher = cipher().apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, blob.copyOfRange(0, 12))) }
            cipher.doFinal(blob.copyOfRange(12, blob.size)).decodeToString()
        }.getOrNull()
    }

    companion object { private val lock = Any() }
}

internal class HttpProblem(val status: Int, message: String) : IOException(message)

internal object HuddleApi {
    private val client = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
        .callTimeout(12, TimeUnit.SECONDS).build()
    private val json = "application/json".toMediaType()

    fun request(server: String, path: String, token: String? = null, method: String = "GET", body: JSONObject? = null,
        session: WidgetSession? = null): JSONObject {
        require(path.startsWith("/") && !path.startsWith("//") && origin(server) == server)
        val builder = Request.Builder().url(server + "/api/v1/widgets" + path)
            .method(method, body?.toString()?.toRequestBody(json))
        if (token != null) builder.header("Authorization", "Bearer $token")
        if (session != null) {
            require(session.server == server && path == "/pair/approve" && method == "POST")
            builder.header("Cookie", session.cookie)
        }
        client.newCall(builder.build()).execute().use {
            val data = it.body?.string().orEmpty()
            val payload = runCatching { JSONObject(data) }.getOrDefault(JSONObject())
            if (!it.isSuccessful) throw HttpProblem(it.code, payload.optString("error", "Family Huddle is unavailable."))
            if (data.isEmpty() || payload.length() == 0 && data.trim() != "{}") throw IOException("Invalid Family Huddle response.")
            return payload
        }
    }
}

internal fun randomVerifier() = ByteArray(32).also(SecureRandom()::nextBytes).hex()
internal fun challenge(value: String) = MessageDigest.getInstance("SHA-256").digest(value.toByteArray()).hex()
private fun ByteArray.hex() = joinToString("") { "%02x".format(it.toInt() and 255) }
internal fun JSONObject.objects(key: String): List<JSONObject> = (optJSONArray(key) ?: JSONArray()).let { array ->
    (0 until array.length()).mapNotNull(array::optJSONObject)
}
