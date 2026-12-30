package app.hisend

import android.Manifest
import android.content.ContentUris
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.provider.MediaStore
import android.provider.OpenableColumns

class Item(val path: String, val size: Long, val modifiedMs: Long, val uri: Uri)

class Photo(val uri: Uri, val name: String, val size: Long, val modifiedMs: Long, val seconds: Long)

/** What is about to be sent. Kept until it is sent, so a failed attempt can be repeated. */
class Parcel(val items: List<Item> = emptyList(), val text: String? = null)

fun Context.allowed(permission: String) = checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

object Picker {
    val galleryPermissions: Array<String> = when {
        Build.VERSION.SDK_INT >= 34 -> arrayOf(
            Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VIDEO,
            Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED, Manifest.permission.ACCESS_MEDIA_LOCATION,
        )
        Build.VERSION.SDK_INT >= 33 -> arrayOf(
            Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VIDEO, Manifest.permission.ACCESS_MEDIA_LOCATION,
        )
        else -> arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE, Manifest.permission.ACCESS_MEDIA_LOCATION)
    }

    fun seesAll(c: Context) =
        if (Build.VERSION.SDK_INT >= 33) c.allowed(Manifest.permission.READ_MEDIA_IMAGES) && c.allowed(Manifest.permission.READ_MEDIA_VIDEO)
        else c.allowed(Manifest.permission.READ_EXTERNAL_STORAGE)

    fun seesSome(c: Context) = seesAll(c) ||
        Build.VERSION.SDK_INT >= 34 && c.allowed(Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED) ||
        Build.VERSION.SDK_INT >= 33 && (c.allowed(Manifest.permission.READ_MEDIA_IMAGES) || c.allowed(Manifest.permission.READ_MEDIA_VIDEO))

    fun photos(c: Context): List<Photo> {
        val table = MediaStore.Files.getContentUri(MediaStore.VOLUME_EXTERNAL)
        val columns = arrayOf(
            MediaStore.Files.FileColumns._ID, MediaStore.Files.FileColumns.DISPLAY_NAME, MediaStore.Files.FileColumns.SIZE,
            MediaStore.Files.FileColumns.DATE_MODIFIED, MediaStore.Files.FileColumns.MEDIA_TYPE, MediaStore.MediaColumns.DURATION,
        )
        val video = MediaStore.Files.FileColumns.MEDIA_TYPE_VIDEO
        val which = "${MediaStore.Files.FileColumns.MEDIA_TYPE} IN (${MediaStore.Files.FileColumns.MEDIA_TYPE_IMAGE}, $video)"
        return c.contentResolver.query(table, columns, which, null, "${MediaStore.Files.FileColumns.DATE_ADDED} DESC")?.use {
            buildList {
                while (it.moveToNext()) {
                    val isVideo = it.getInt(4) == video
                    val base = if (isVideo) MediaStore.Video.Media.EXTERNAL_CONTENT_URI else MediaStore.Images.Media.EXTERNAL_CONTENT_URI
                    val name = it.getString(1) ?: continue
                    add(Photo(ContentUris.withAppendedId(base, it.getLong(0)), name, it.getLong(2), it.getLong(3) * 1000, if (isVideo) it.getLong(5) / 1000 else -1))
                }
            }
        }.orEmpty()
    }

    /** The size is measured on the opened file: what other apps report about it can be wrong. */
    fun item(c: Context, uri: Uri): Item? = runCatching {
        var name: String? = null
        var modified = 0L
        c.contentResolver.query(uri, null, null, null, null)?.use {
            if (it.moveToFirst()) {
                val nameAt = it.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (nameAt >= 0) name = it.getString(nameAt)
                val documentTime = it.getColumnIndex(Document.COLUMN_LAST_MODIFIED)
                val mediaTime = it.getColumnIndex(MediaStore.MediaColumns.DATE_MODIFIED)
                if (documentTime >= 0) modified = it.getLong(documentTime) else if (mediaTime >= 0) modified = it.getLong(mediaTime) * 1000
            }
        }
        val size = c.contentResolver.openFileDescriptor(uri, "r")!!.use { it.statSize }
        if (size < 0) null else Item(name ?: uri.lastPathSegment?.substringAfterLast('/') ?: "file", size, modified.coerceAtLeast(0), uri)
    }.getOrNull()

    /** Null when any of them cannot be read, so that nothing goes missing silently. */
    fun items(c: Context, uris: List<Uri>): List<Item>? = uris.map { item(c, it) ?: return null }

    fun folder(c: Context, tree: Uri): List<Item>? = runCatching {
        val root = DocumentsContract.getTreeDocumentId(tree)
        val out = mutableListOf<Item>()
        val columns = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE, Document.COLUMN_SIZE, Document.COLUMN_LAST_MODIFIED)
        fun walk(id: String, path: String) {
            c.contentResolver.query(DocumentsContract.buildChildDocumentsUriUsingTree(tree, id), columns, null, null, null)!!.use {
                while (it.moveToNext()) {
                    val child = "$path/${it.getString(1)}"
                    if (it.getString(2) == Document.MIME_TYPE_DIR) walk(it.getString(0), child)
                    else out += Item(child, it.getLong(3), it.getLong(4), DocumentsContract.buildDocumentUriUsingTree(tree, it.getString(0)))
                }
            }
        }
        val name = c.contentResolver.query(DocumentsContract.buildDocumentUriUsingTree(tree, root), arrayOf(Document.COLUMN_DISPLAY_NAME), null, null, null)!!
            .use { if (it.moveToFirst()) it.getString(0) else null } ?: "folder"
        walk(root, name)
        out
    }.getOrNull()

    /** Something shared to HiSend from another app. */
    @Suppress("DEPRECATION")
    fun shared(c: Context, intent: Intent): Parcel? {
        val uris = when (intent.action) {
            Intent.ACTION_SEND -> listOfNotNull(intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM))
            Intent.ACTION_SEND_MULTIPLE -> intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM).orEmpty().filterNotNull()
            else -> return null
        // Only content that another app offered. A file:// address could point into our own private folder.
        }.filter { it.scheme == "content" && it.authority?.startsWith(c.packageName) != true }
        if (uris.isNotEmpty()) return items(c, uris)?.let { Parcel(it) }
        return intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.takeIf(String::isNotBlank)?.let { Parcel(text = it) }
    }
}
