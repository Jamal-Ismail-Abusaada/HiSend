package app.hisend

import android.app.Application
import android.content.Intent
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors
import kotlin.concurrent.thread

class App : Application() {
    var state by mutableStateOf(State())
        private set
    var broken by mutableStateOf(false)
        private set

    val place = Place()

    /** Whether a HiSend screen is visible. */
    var visible = false
        private set

    /** Kept in memory only, to offer "try again". */
    val sent = HashMap<String, Parcel>()

    private val main = Handler(Looper.getMainLooper())
    private val commands = Executors.newSingleThreadExecutor()
    private val multicast by lazy { getSystemService(WifiManager::class.java).createMulticastLock("hisend").apply { setReferenceCounted(false) } }
    @Suppress("DEPRECATION")
    private val wifi by lazy { getSystemService(WifiManager::class.java).createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "hisend").apply { setReferenceCounted(false) } }
    private val cpu by lazy { getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "hisend:transfer").apply { setReferenceCounted(false) } }

    override fun onCreate() {
        super.onCreate()
        Notices.createChannels(this)
        commands.execute {
            // Nothing has been started yet, so nothing can still need these.
            runCatching { contentResolver.persistedUriPermissions.forEach { contentResolver.releasePersistableUriPermission(it.uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) } }
            val storage = Storage(this)
            runCatching { storage.removeLeftovers() }
            val name = Settings.Global.getString(contentResolver, Settings.Global.DEVICE_NAME) ?: Build.MODEL
            val tablet = resources.configuration.smallestScreenWidthDp >= 600
            val error = Core.start(filesDir.path, name, if (tablet) "tablet" else "phone", storage)
            if (error.isNotEmpty()) {
                main.post { broken = true }
                return@execute
            }
            val first = getSharedPreferences("app", MODE_PRIVATE)
            if (first.getBoolean("first", true)) {
                Core.command("""{"cmd":"receiving","on":true}""")
                first.edit().putBoolean("first", false).apply()
            }
            thread(name = "state", isDaemon = true) { follow() }
        }
    }

    private fun follow() {
        var version = 0L
        while (true) {
            val next = parseState(Core.await(version, 30_000)) ?: return
            version = next.version
            main.post {
                val before = state
                state = next
                changed(before, next)
            }
        }
    }

    private fun changed(before: State, now: State) {
        val moving = now.transfers.any { it.moving && it.status != "paused" }
        if (moving) {
            cpu.acquire(10 * 60_000L)
            if (!wifi.isHeld) wifi.acquire()
        } else {
            if (cpu.isHeld) cpu.release()
            if (wifi.isHeld) wifi.release()
        }
        holdDiscovery()
        TransferService.sync(this)
        Notices.update(this, before, now)
    }

    /** Many phones drop broadcasts unless an app asks for them. */
    private fun holdDiscovery() {
        val wanted = visible || state.receiving
        if (wanted && !multicast.isHeld) multicast.acquire()
        if (!wanted && multicast.isHeld) multicast.release()
    }

    fun seen(now: Boolean) {
        visible = now
        command("active", "on" to now)
        if (state.version > 0) {
            holdDiscovery()
            TransferService.sync(this)
        }
    }

    fun command(name: String, vararg values: Pair<String, Any>, then: (JSONObject) -> Unit = {}) {
        val json = JSONObject().put("cmd", name)
        values.forEach { (k, v) -> json.put(k, v) }
        commands.execute {
            val reply = JSONObject(Core.command(json.toString()))
            main.post { then(reply) }
        }
    }

    fun send(peer: String, parcel: Parcel, then: (id: String?) -> Unit) {
        val values = if (parcel.text != null) arrayOf<Pair<String, Any>>("peer" to peer, "text" to parcel.text)
        else arrayOf("peer" to peer, "items" to JSONArray(parcel.items.map {
            JSONObject().put("path", it.path).put("size", it.size).put("modified_ms", it.modifiedMs).put("source", it.uri.toString())
        }))
        command("send", *values) { reply ->
            val id = reply.optString("id").takeIf { reply.has("ok") && it.isNotEmpty() }
            if (id != null) sent[id] = parcel
            then(id)
        }
    }
}
