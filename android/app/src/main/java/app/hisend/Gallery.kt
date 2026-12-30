package app.hisend

import android.Manifest
import android.graphics.Bitmap
import android.util.LruCache
import android.util.Size
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private val thumbnails = LruCache<String, Bitmap>(150)

/** HiSend's own photo list. Android's shared photo picker removes the place from photos. */
@Composable
fun Gallery(back: () -> Unit, next: (List<Item>?) -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var round by remember { mutableIntStateOf(0) }
    var refused by remember { mutableStateOf(false) }
    var photos by remember { mutableStateOf<List<Photo>?>(null) }
    var picked by remember { mutableStateOf(emptySet<Photo>()) }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        refused = !Picker.seesSome(context)
        round++
    }
    LaunchedEffect(round) {
        if (Picker.seesSome(context)) photos = withContext(Dispatchers.IO) { runCatching { Picker.photos(context) }.getOrDefault(emptyList()) }
        else if (round == 0) ask.launch(Picker.galleryPermissions)
    }
    Column(Modifier.fillMaxSize().padding(horizontal = 12.dp)) {
        Box(Modifier.padding(start = 8.dp, end = 8.dp, top = 20.dp)) { BackBar(stringResource(R.string.photos), back) }
        if (!Picker.seesSome(context)) {
            Column(Modifier.padding(8.dp), Arrangement.spacedBy(16.dp)) {
                Words(stringResource(R.string.gallery_why))
                BigButton(stringResource(R.string.allow)) { ask.launch(Picker.galleryPermissions) }
                // After two refusals Android stops asking, so offer the way that still works.
                if (refused) BigButton(stringResource(R.string.open_settings), tone = Tone.Quiet) { openAppSettings(context) }
            }
            return@Column
        }
        if (!Picker.seesAll(context)) BigButton(stringResource(R.string.more_photos), Modifier.padding(bottom = 12.dp), Tone.Quiet) { ask.launch(Picker.galleryPermissions) }
        if (!context.allowed(Manifest.permission.ACCESS_MEDIA_LOCATION)) Box(Modifier.padding(bottom = 12.dp)) { Note(stringResource(R.string.no_place)) }
        if (photos?.isEmpty() == true) Words(stringResource(R.string.no_photos), Modifier.padding(24.dp), center = true)
        LazyVerticalGrid(GridCells.Adaptive(104.dp), Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            items(photos.orEmpty(), key = { it.uri.toString() }) { p ->
                Tile(p, p in picked) { picked = if (it) picked + p else picked - p }
            }
        }
        Box(Modifier.padding(vertical = 14.dp)) {
            val count = if (picked.isEmpty()) "" else " (${picked.size})"
            BigButton(stringResource(R.string.next_step) + count, enabled = picked.isNotEmpty()) {
                val chosen = picked.toList()
                // The size in the photo index can be stale, so it is measured on the file itself.
                scope.launch { next(withContext(Dispatchers.IO) { measure(context, chosen) }) }
            }
        }
    }
}

@Composable
private fun Tile(photo: Photo, on: Boolean, change: (Boolean) -> Unit) {
    val context = LocalContext.current
    val key = photo.uri.toString()
    val picture by produceState(thumbnails[key], key) {
        if (value == null) value = withContext(Dispatchers.IO) {
            runCatching { context.contentResolver.loadThumbnail(photo.uri, Size(256, 256), null) }.getOrNull()
        }?.also { thumbnails.put(key, it) }
    }
    val shape = RoundedCornerShape(12.dp)
    Box(
        Modifier.aspectRatio(1f).clip(shape).background(look.sunk).toggleable(on, role = Role.Checkbox, onValueChange = change)
            .semantics { contentDescription = photo.name }.then(if (on) Modifier.border(5.dp, look.primary, shape) else Modifier),
    ) {
        picture?.let { Image(it.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop) }
        if (photo.seconds >= 0) Words(
            "%d:%02d".format(java.util.Locale.US, photo.seconds / 60, photo.seconds % 60),
            Modifier.align(Alignment.BottomStart).padding(6.dp).background(Color(0xB3000000), CircleShape).padding(horizontal = 8.dp), size = 13, color = Color.White,
        )
        if (on) Box(Modifier.align(Alignment.TopEnd).padding(8.dp).size(28.dp).background(look.primary, CircleShape), Alignment.Center) { Sign(R.drawable.i_check, 18.dp, look.onPrimary) }
    }
}

private fun measure(context: android.content.Context, photos: List<Photo>): List<Item>? = photos.map { p ->
    val size = runCatching { context.contentResolver.openFileDescriptor(p.uri, "r")!!.use { it.statSize } }.getOrDefault(-1)
    if (size < 0) return null
    Item(p.name, size, p.modifiedMs, p.uri)
}
