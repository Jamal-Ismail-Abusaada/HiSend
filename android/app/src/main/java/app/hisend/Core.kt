package app.hisend

import org.json.JSONArray
import org.json.JSONObject

/** The Rust engine. Everything about security and transfers happens there. */
object Core {
    init {
        System.loadLibrary("hisend_core")
    }

    /** Returns an empty string, or what went wrong. */
    @JvmStatic external fun start(dir: String, name: String, kind: String, storage: Storage): String

    /** Blocks until something changed after version [since], then returns the whole state. */
    @JvmStatic external fun await(since: Long, timeoutMs: Long): String

    @JvmStatic external fun command(json: String): String
}

class Peer(val id: String, val name: String, val kind: String, val trust: String?)

class Device(val id: String, val name: String, val kind: String, val trust: String)

class Transfer(
    val id: String, val out: Boolean, val peer: String, val device: String, val status: String, val code: String?,
    val count: Int, val total: Long, val done: Long, val current: String, val rate: Long,
    val files: List<String>, val text: String?, val error: String?,
) {
    val over get() = status in setOf("done", "declined", "cancelled", "failed")
    val moving get() = status in setOf("active", "paused", "lost", "checking")
    val percent get() = if (total <= 0) 0f else (done.toFloat() / total).coerceIn(0f, 1f)
}

class State(
    val version: Long = 0, val name: String = "", val receiving: Boolean = false, val addresses: List<String> = emptyList(),
    val peers: List<Peer> = emptyList(), val transfers: List<Transfer> = emptyList(),
    val devices: List<Device> = emptyList(), val history: List<Transfer> = emptyList(),
)

private fun JSONObject.text(key: String): String? = if (isNull(key)) null else getString(key)

private inline fun <T> JSONArray?.map(make: (JSONObject) -> T): List<T> =
    if (this == null) emptyList() else (0 until length()).map { make(getJSONObject(it)) }

private fun transfer(o: JSONObject) = Transfer(
    o.getString("id"), o.getBoolean("out"), o.getString("peer"), o.getString("device"), o.getString("status"), o.text("code"),
    o.getInt("count"), o.getLong("total"), o.getLong("done"), o.getString("current"), o.getLong("rate"),
    o.optJSONArray("files").map { f -> f.text("saved") ?: f.getString("name") }, o.text("text"), o.text("error"),
)

fun parseState(json: String): State? {
    val o = JSONObject(json)
    val me = o.optJSONObject("me") ?: return null
    val addresses = me.getJSONArray("addresses")
    return State(
        o.getLong("version"), me.getString("name"), me.getBoolean("receiving"), (0 until addresses.length()).map(addresses::getString),
        o.optJSONArray("peers").map { Peer(it.getString("id"), it.getString("name"), it.getString("kind"), it.text("trust")) },
        o.optJSONArray("transfers").map(::transfer),
        o.optJSONArray("devices").map { Device(it.getString("id"), it.getString("name"), it.getString("kind"), it.getString("trust")) },
        o.optJSONArray("history").map(::transfer),
    )
}
