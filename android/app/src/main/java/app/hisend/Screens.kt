package app.hisend

import android.Manifest
import android.app.DownloadManager
import android.app.LocaleManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.LocaleList
import android.provider.Settings
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

enum class Page { Home, What, Gallery, Text, Devices, Settings, Received }

/** Where the person is in the app. Outlives the screen, so turning the phone loses nothing. */
class Place {
    var page by mutableStateOf(Page.Home)
    var parcel by mutableStateOf<Parcel?>(null)
    var watching by mutableStateOf<String?>(null)
    var problem by mutableStateOf(false)
}

@Composable
fun Screens(app: App, shared: Parcel?, unreadable: Boolean, sharedTaken: () -> Unit) {
    val state = app.state
    val place = app.place
    var page by place::page
    var parcel by place::parcel
    var watching by place::watching
    var problem by place::problem

    LaunchedEffect(shared, unreadable) {
        if (shared != null || unreadable) {
            parcel = shared
            problem = unreadable
            page = if (shared != null) Page.Devices else Page.What
            watching = null
            sharedTaken()
        }
    }
    val go = { to: Page -> problem = false; page = to }
    val chosen = { p: Parcel? -> parcel = p; problem = p == null; page = if (p != null) Page.Devices else Page.What }

    Box(Modifier.fillMaxSize().background(look.ground).safeDrawingPadding(), Alignment.TopCenter) {
        val request = state.transfers.firstOrNull { !it.out && it.status in setOf("compare", "request") }
        val watched = state.transfers.firstOrNull { it.id == watching }
        when {
            app.broken -> Middle { Title(stringResource(R.string.start_failed), center = true) }
            request != null -> {
                BackHandler { }
                Request(app, request) { watching = request.id; page = Page.Home }
            }
            watched != null -> {
                BackHandler { watching = null }
                Watch(app, watched, leave = { watching = null }, again = {
                    app.sent[watched.id]?.let { parcel = it; page = Page.Devices }
                    app.command("dismiss", "id" to watched.id)
                    watching = null
                })
            }
            page == Page.Home -> Home(app, state, go) { watching = it }
            page == Page.What -> { BackHandler { go(Page.Home) }; What(problem, go, chosen) }
            page == Page.Gallery -> { BackHandler { go(Page.What) }; Gallery({ go(Page.What) }) { chosen(it?.let { items -> Parcel(items) }) } }
            page == Page.Text -> { BackHandler { go(Page.What) }; TextPage({ go(Page.What) }) { chosen(Parcel(text = it)) } }
            page == Page.Devices -> {
                BackHandler { go(Page.What) }
                Devices(app, state, { go(Page.What) }) { peer ->
                    parcel?.let { p -> app.send(peer, p) { id -> if (id != null) { watching = id; page = Page.Home } } }
                }
            }
            page == Page.Settings -> { BackHandler { go(Page.Home) }; SettingsPage(app, state) { go(Page.Home) } }
            page == Page.Received -> { BackHandler { go(Page.Home) }; Received(app, state) { go(Page.Home) } }
        }
    }
}

@Composable
private fun Scroll(content: @Composable ColumnScope.() -> Unit) = Column(
    Modifier.widthIn(max = 600.dp).fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp),
    Arrangement.spacedBy(14.dp), content = content,
)

/** One message in the middle, its buttons always reachable below. */
@Composable
private fun Middle(buttons: @Composable ColumnScope.() -> Unit, content: @Composable ColumnScope.() -> Unit) = Column(Modifier.widthIn(max = 600.dp).fillMaxSize().padding(20.dp)) {
    Column(
        Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()),
        Arrangement.spacedBy(16.dp, Alignment.CenterVertically), Alignment.CenterHorizontally, content,
    )
    Column(Modifier.padding(top = 16.dp), Arrangement.spacedBy(12.dp), content = buttons)
}

@Composable
private fun Middle(content: @Composable ColumnScope.() -> Unit) = Middle({}, content)

// ---------------------------------------------------------------- home

@Composable
private fun Home(app: App, state: State, go: (Page) -> Unit, watch: (String) -> Unit) = Scroll {
    val notices = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {}
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Image(painterResource(R.drawable.ic_logo), null, Modifier.size(44.dp))
        Spacer(Modifier.width(12.dp))
        Title(stringResource(R.string.app_name), Modifier.weight(1f))
        IconSpot(R.drawable.i_settings, stringResource(R.string.settings)) { go(Page.Settings) }
    }
    // What is running, and only the latest result, so that "Send" stays in reach.
    val (over, running) = state.transfers.filter { it.out || it.status !in setOf("pairing", "compare", "request") }.partition { it.over }
    (running.take(3) + over.take(1)).forEach { t ->
        BigRow(statusIcon(t), t.peer, headline(t), name = true, onClick = { watch(t.id) })
    }
    Column(
        Modifier.fillMaxWidth().background(look.primary, RoundedCornerShape(28.dp)).tap { go(Page.What) }.padding(vertical = 36.dp, horizontal = 20.dp),
        Arrangement.spacedBy(12.dp), Alignment.CenterHorizontally,
    ) {
        Sign(R.drawable.i_send, 56.dp, look.onPrimary)
        Words(stringResource(R.string.send), size = 32, bold = true, color = look.onPrimary)
        Words(stringResource(R.string.send_sub), color = look.onPrimary, center = true)
    }
    SwitchRow(stringResource(R.string.receive), stringResource(if (state.receiving) R.string.receive_on else R.string.receive_off), state.receiving) { on ->
        app.command("receiving", "on" to on)
        if (on && Build.VERSION.SDK_INT >= 33) notices.launch(Manifest.permission.POST_NOTIFICATIONS)
    }
    BigRow(R.drawable.i_folder, stringResource(R.string.received), onClick = { go(Page.Received) })
    if (state.name.isNotEmpty()) {
        Words(stringResource(R.string.my_name) + ": " + "\u2068${state.name}\u2069", Modifier.fillMaxWidth(), size = 16, color = look.muted, center = true)
    }
}

private fun statusIcon(t: Transfer) = when (t.status) {
    "done" -> R.drawable.i_check
    "failed", "lost", "declined", "cancelled" -> R.drawable.i_alert
    else -> if (t.out) R.drawable.i_send else R.drawable.i_receive
}

@Composable
private fun headline(t: Transfer): String {
    val peer = "\u2068${t.peer}\u2069"
    return when (t.status) {
        "connecting", "pairing" -> stringResource(R.string.connecting, peer)
        "compare" -> stringResource(R.string.compare_title, peer)
        "waiting" -> stringResource(R.string.waiting, peer)
        "active" -> stringResource(if (t.out) R.string.sending_to else R.string.receiving_from, peer)
        "paused" -> stringResource(R.string.paused)
        "checking" -> stringResource(R.string.checking)
        "lost" -> stringResource(R.string.lost)
        "done" -> if (t.out) stringResource(R.string.sent_ok, peer) else stringResource(R.string.received_ok)
        "declined" -> if (t.out) stringResource(R.string.declined, peer) else stringResource(R.string.declined_in)
        "cancelled" -> stringResource(R.string.cancelled)
        else -> stringResource(R.string.failed)
    }
}

fun reason(code: String?): Int = when (code) {
    "unreachable", "peer_gone" -> R.string.e_unreachable
    "connection_lost" -> R.string.e_connection_lost
    "code_mismatch" -> R.string.e_code
    "not_same_device", "no_identity" -> R.string.e_not_same
    "too_many_tries" -> R.string.e_tries
    "no_answer" -> R.string.e_no_answer
    "space" -> R.string.e_space
    "peer_space" -> R.string.e_peer_space
    "peer_off", "off" -> R.string.e_peer_off
    "peer_busy", "busy" -> R.string.e_busy
    "read_failed" -> R.string.e_read
    "source_changed" -> R.string.e_changed
    "write_failed", "peer_write_failed" -> R.string.e_write
    "damaged" -> R.string.e_damaged
    "bad_name" -> R.string.e_name
    "update_needed" -> R.string.e_update
    else -> R.string.e_other
}

// ---------------------------------------------------------------- choosing

@Composable
private fun What(problem: Boolean, go: (Page) -> Unit, chosen: (Parcel?) -> Unit) = Scroll {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    fun load(read: () -> List<Item>?) {
        scope.launch { chosen(withContext(Dispatchers.IO) { read() }?.takeIf { it.isNotEmpty() }?.let { Parcel(it) }) }
    }
    fun keep(uri: Uri) {
        runCatching { context.contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
    }
    val files = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (uris.isNotEmpty()) { uris.take(400).forEach(::keep); load { Picker.items(context, uris) } }
    }
    val folder = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        if (uri != null) { keep(uri); load { Picker.folder(context, uri) } }
    }
    BackBar(stringResource(R.string.send_sub)) { go(Page.Home) }
    if (problem) Note(stringResource(R.string.cannot_read))
    BigRow(R.drawable.i_photo, stringResource(R.string.photos), onClick = { go(Page.Gallery) })
    BigRow(R.drawable.i_file, stringResource(R.string.files), onClick = { files.launch(arrayOf("*/*")) })
    BigRow(R.drawable.i_text, stringResource(R.string.text), onClick = { go(Page.Text) })
    BigRow(R.drawable.i_folder, stringResource(R.string.folder), onClick = { folder.launch(null) })
}

@Composable
fun Note(text: String) = Words(text, Modifier.fillMaxWidth().background(look.dangerTint, RoundedCornerShape(18.dp)).padding(16.dp).semantics { liveRegion = LiveRegionMode.Polite }, color = look.danger)

@Composable
private fun TextPage(back: () -> Unit, next: (String) -> Unit) = Scroll {
    var text by remember { mutableStateOf("") }
    BackBar(stringResource(R.string.text), back)
    Field(text, { text = it.take(12_000) }, stringResource(R.string.write_here), Modifier.heightIn(min = 160.dp), single = false)
    BigButton(stringResource(R.string.next_step), enabled = text.isNotBlank()) { next(text) }
}

@Composable
private fun Devices(app: App, state: State, back: () -> Unit, send: (String) -> Unit) = Scroll {
    var help by remember { mutableStateOf(false) }
    var address by remember { mutableStateOf("") }
    var wrong by remember { mutableStateOf(false) }
    BackBar(stringResource(R.string.to_whom), back)
    state.peers.filter { !it.id.startsWith("manual:") }.forEach { p ->
        val sub = when (p.trust) { "mine" -> R.string.mine; "known" -> R.string.known; else -> R.string.stranger }
        BigRow(deviceIcon(p.kind), p.name, stringResource(sub), name = true, onClick = { send(p.id) })
    }
    Column(Modifier.fillMaxWidth().padding(vertical = 20.dp), Arrangement.spacedBy(8.dp), Alignment.CenterHorizontally) {
        Words(stringResource(R.string.searching), bold = true, center = true)
        Words(stringResource(R.string.search_hint), size = 17, color = look.muted, center = true)
    }
    if (!help) BigButton(stringResource(R.string.not_seen), tone = Tone.Quiet) { help = true }
    else Card {
        Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Words(stringResource(R.string.help_wifi))
            Words(stringResource(R.string.help_address))
            Field(address, { address = it; wrong = false }, "192.168.1.5", keyboard = KeyboardOptions(keyboardType = KeyboardType.Decimal))
            if (wrong) Note(stringResource(R.string.bad_address))
            BigButton(stringResource(R.string.connect), enabled = address.isNotBlank()) {
                app.command("address", "address" to address) { r -> if (r.has("ok")) send(r.getString("id")) else wrong = true }
            }
        }
    }
}

// ---------------------------------------------------------------- incoming request

@Composable
private fun Code(code: String) = Words(
    "${code.take(3)} ${code.drop(3)}", Modifier.background(look.surface, RoundedCornerShape(24.dp)).padding(horizontal = 28.dp, vertical = 14.dp),
    size = 46, bold = true, color = look.primary, center = true, direction = TextDirection.Ltr,
)

@Composable
private fun Request(app: App, t: Transfer, accepted: () -> Unit) {
    val context = LocalContext.current
    val peer = "\u2068${t.peer}\u2069"
    fun answer(yes: Boolean) = app.command("answer", "id" to t.id, "yes" to yes)
    if (t.status == "compare") {
        Middle({ BigButton(stringResource(R.string.refuse), tone = Tone.Danger) { answer(false) } }) {
            RoundSign(R.drawable.i_receive, 84.dp)
            Title(stringResource(R.string.compare_in, peer), center = true)
            t.code?.let { Code(it) }
            Words(stringResource(R.string.compare_in_sub), center = true, color = look.muted)
        }
        return
    }
    Middle({
        BigButton(stringResource(R.string.accept), icon = R.drawable.i_check) { answer(true); accepted() }
        BigButton(stringResource(R.string.refuse), tone = Tone.Quiet) { answer(false) }
    }) {
        RoundSign(R.drawable.i_receive, 84.dp)
        Title(if (t.text != null) stringResource(R.string.wants_text, peer) else stringResource(R.string.wants_files, peer, context.files(t.count)), center = true)
        if (t.text == null) {
            Words(context.size(t.total), color = look.muted, center = true)
            Card { t.files.take(4).forEach { Words(it, Modifier.fillMaxWidth().padding(vertical = 4.dp), size = 17, lines = 1, direction = TextDirection.Content) } }
        }
    }
}

// ---------------------------------------------------------------- one transfer

@Composable
private fun Watch(app: App, t: Transfer, leave: () -> Unit, again: () -> Unit) {
    val context = LocalContext.current
    val peer = "\u2068${t.peer}\u2069"
    val dismiss = { app.command("dismiss", "id" to t.id); app.sent.remove(t.id); leave() }
    val cancel: @Composable () -> Unit = { BigButton(stringResource(R.string.cancel), tone = Tone.Quiet) { app.command("cancel", "id" to t.id) } }
    when {
        t.status == "compare" -> Middle({
            BigButton(stringResource(R.string.yes_same), icon = R.drawable.i_check) { app.command("answer", "id" to t.id, "yes" to true) }
            BigButton(stringResource(R.string.no_different), tone = Tone.Danger) { app.command("answer", "id" to t.id, "yes" to false) }
        }) {
            Title(stringResource(R.string.compare_title, peer), center = true)
            t.code?.let { Code(it) }
            Words(stringResource(R.string.compare_why), center = true, color = look.muted)
        }
        t.status == "done" -> Middle({
            if (!t.out && t.text == null) BigButton(stringResource(R.string.open_files), icon = R.drawable.i_folder) { openDownloads(context) }
            if (!t.out && t.text != null) {
                BigButton(stringResource(R.string.copy), icon = R.drawable.i_text) { copy(context, t.text) }
                link(t.text)?.let { uri -> BigButton(stringResource(R.string.open_link), tone = Tone.Quiet) { runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, uri)) } } }
            }
            BigButton(stringResource(R.string.done), tone = if (t.out) Tone.Main else Tone.Quiet) { dismiss() }
        }) {
            RoundSign(R.drawable.i_check, 104.dp, look.primary, look.onPrimary)
            Title(headline(t), Modifier.semantics { liveRegion = LiveRegionMode.Polite }, center = true)
            if (!t.out && t.text != null) Card { SelectionContainer { Words(t.text, size = 19, direction = TextDirection.Content) } }
            else if (!t.out) Words(stringResource(R.string.saved_in), center = true, color = look.muted)
            val device = app.state.devices.firstOrNull { it.id == t.device }
            if (!t.out && device?.trust == "known") Card {
                Words(stringResource(R.string.is_mine, peer), bold = true)
                Words(stringResource(R.string.is_mine_sub), Modifier.padding(top = 4.dp, bottom = 14.dp), size = 17, color = look.muted)
                BigButton(stringResource(R.string.yes_mine), tone = Tone.Quiet) { app.command("trust", "device" to t.device, "level" to "mine") }
            }
        }
        t.over -> Middle({
            if (t.out && app.sent.containsKey(t.id)) BigButton(stringResource(R.string.try_again), onClick = again)
            BigButton(stringResource(R.string.done), tone = Tone.Quiet) { dismiss() }
        }) {
            RoundSign(R.drawable.i_alert, 84.dp, look.dangerTint, look.danger)
            Title(headline(t), Modifier.semantics { liveRegion = LiveRegionMode.Polite }, center = true)
            if (t.status == "failed") Words(stringResource(reason(t.error)), center = true, color = look.muted)
        }
        t.moving -> Middle({
            if (t.out && t.status == "active") BigButton(stringResource(R.string.pause), tone = Tone.Quiet, icon = R.drawable.i_pause) { app.command("pause", "id" to t.id, "on" to true) }
            if (t.out && t.status == "paused") BigButton(stringResource(R.string.resume), icon = R.drawable.i_play) { app.command("pause", "id" to t.id, "on" to false) }
            cancel()
        }) {
            Title(headline(t), center = true)
            if (t.status == "lost") Words(stringResource(R.string.lost_sub), center = true, color = look.muted)
            Words("${(t.percent * 100).toInt()}%", size = 60, bold = true, color = look.primary, center = true, direction = TextDirection.Ltr)
            Progress(t.percent)
            Words(stringResource(R.string.of, context.size(t.done), context.size(t.total)), center = true)
            if (t.status == "active" && t.rate > 0) {
                val seconds = (t.total - t.done) / t.rate
                val left = if (seconds < 60) stringResource(R.string.left_sec) else stringResource(R.string.left_min, ((seconds + 59) / 60).toString())
                Words(left, center = true, color = look.muted)
                Words("${context.size(t.rate)} ${stringResource(R.string.per_second)}", size = 16, center = true, color = look.muted)
            }
        }
        else -> Middle({ cancel() }) {
            RoundSign(R.drawable.i_send, 84.dp)
            Title(headline(t), center = true)
        }
    }
}

private fun copy(context: Context, text: String) =
    context.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("HiSend", text))

/** Only a plain web address on its own. Nothing opens by itself. */
private fun link(text: String): Uri? = text.trim().takeIf { t -> t.none(Char::isWhitespace) }?.let(Uri::parse)
    ?.takeIf { it.scheme?.lowercase() in setOf("http", "https") && !it.host.isNullOrEmpty() }

private fun openDownloads(context: Context) {
    val folder = Uri.parse("content://com.android.externalstorage.documents/document/primary%3ADownload%2FHiSend")
    val view = Intent(Intent.ACTION_VIEW).setDataAndType(folder, "vnd.android.document/directory")
    runCatching { context.startActivity(view) }.onFailure { runCatching { context.startActivity(Intent(DownloadManager.ACTION_VIEW_DOWNLOADS)) } }
}

// ---------------------------------------------------------------- received, settings

@Composable
private fun Received(app: App, state: State, back: () -> Unit) = Scroll {
    val context = LocalContext.current
    val list = state.history.filter { !it.out && it.status == "done" && it.files.isNotEmpty() }
    BackBar(stringResource(R.string.received), back)
    BigButton(stringResource(R.string.open_files), icon = R.drawable.i_folder) { openDownloads(context) }
    Words(stringResource(R.string.saved_in), size = 16, color = look.muted)
    if (list.isEmpty()) Words(stringResource(R.string.nothing_yet), Modifier.fillMaxWidth().padding(vertical = 32.dp), center = true)
    list.take(30).forEach { t ->
        BigRow(R.drawable.i_file, if (t.count == 1) t.files.first() else context.files(t.count), "\u2068${t.peer}\u2069 · ${context.size(t.total)}", name = t.count == 1)
    }
    if (state.history.isNotEmpty()) {
        BigButton(stringResource(R.string.clear_list), tone = Tone.Quiet) { app.command("clear_history") }
        Words(stringResource(R.string.clear_note), Modifier.fillMaxWidth(), size = 16, color = look.muted, center = true)
    }
}

@Composable
private fun SettingsPage(app: App, state: State, back: () -> Unit) = Scroll {
    val context = LocalContext.current
    var name by remember { mutableStateOf(state.name) }
    var open by remember { mutableStateOf<String?>(null) }
    BackBar(stringResource(R.string.settings), back)
    Words(stringResource(R.string.my_name), bold = true)
    Field(name, { name = it.take(40) }, state.name)
    if (name.isNotBlank() && name.trim() != state.name) BigButton(stringResource(R.string.save)) { app.command("name", "name" to name) }

    if (Build.VERSION.SDK_INT >= 33) {
        Words(stringResource(R.string.language), Modifier.padding(top = 10.dp), bold = true)
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            val now = context.resources.configuration.locales[0].language
            listOf("ar" to "العربية", "en" to "English").forEach { (tag, label) ->
                BigButton(label, Modifier.weight(1f), if (now == tag) Tone.Main else Tone.Quiet) {
                    context.getSystemService(LocaleManager::class.java).applicationLocales = LocaleList.forLanguageTags(tag)
                }
            }
        }
    }

    Words(stringResource(R.string.my_devices), Modifier.padding(top = 10.dp), bold = true)
    if (state.devices.isEmpty()) Words(stringResource(R.string.no_devices), color = look.muted)
    state.devices.forEach { d ->
        val sub = when (d.trust) { "mine" -> R.string.mine; "blocked" -> R.string.blocked; else -> R.string.known }
        BigRow(deviceIcon(d.kind), d.name, stringResource(sub), name = true, onClick = { open = if (open == d.id) null else d.id })
        if (open == d.id) {
            fun level(to: String) { app.command("trust", "device" to d.id, "level" to to); open = null }
            if (d.trust == "blocked") BigButton(stringResource(R.string.unblock)) { level("known") }
            else {
                if (d.trust == "known") BigButton(stringResource(R.string.auto_accept)) { level("mine") }
                else BigButton(stringResource(R.string.ask_first)) { level("known") }
                BigButton(stringResource(R.string.block), tone = Tone.Danger) { level("blocked") }
            }
            BigButton(stringResource(R.string.forget), tone = Tone.Quiet) { level("forget") }
        }
    }

    Words(stringResource(R.string.address), Modifier.padding(top = 10.dp), bold = true)
    Words(state.addresses.joinToString("\n").ifEmpty { stringResource(R.string.no_network) }, size = 20, direction = TextDirection.Content)
    Words(stringResource(R.string.privacy), Modifier.padding(top = 10.dp), size = 16, color = look.muted)
    Spacer(Modifier.height(8.dp))
}

fun openAppSettings(context: Context) {
    context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)))
}

