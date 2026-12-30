package app.hisend

import android.Manifest
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.StatFs
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import java.io.File
import java.util.concurrent.ConcurrentHashMap

/** Opens files for the engine. Called from its threads, also when no screen is open. */
class Storage(private val context: Context) {
    private val resolver = context.contentResolver
    private val partial = ConcurrentHashMap<String, Uri>()

    fun openSource(source: String): Int =
        resolver.openFileDescriptor(original(Uri.parse(source)), "r")?.detachFd() ?: -1

    /** Asks for the photo exactly as it was taken, including the place stored in it. */
    private fun original(uri: Uri): Uri {
        val fromGallery = uri.authority == MediaStore.AUTHORITY && uri.pathSegments.firstOrNull() != "picker"
        val allowed = context.checkSelfPermission(Manifest.permission.ACCESS_MEDIA_LOCATION) == PackageManager.PERMISSION_GRANTED
        return if (fromGallery && allowed) MediaStore.setRequireOriginal(uri) else uri
    }

    fun openSink(transfer: String, index: Int, path: String, size: Long, resume: Boolean): Int {
        val key = "$transfer/$index"
        if (!resume) partial.remove(key)?.let { resolver.delete(it, null, null) }
        val uri = partial[key] ?: create(path).also { partial[key] = it }
        return resolver.openFileDescriptor(uri, "rw")?.detachFd() ?: -1
    }

    /** "Pending" keeps the file invisible to every other app until it is complete and checked. */
    private fun create(path: String): Uri {
        val name = path.substringAfterLast('/')
        val folder = path.substringBeforeLast('/', "")
        val type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase())
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(MediaStore.MediaColumns.MIME_TYPE, type ?: "application/octet-stream")
            put(MediaStore.MediaColumns.RELATIVE_PATH, listOf(FOLDER, folder).filter(String::isNotEmpty).joinToString("/"))
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        return checkNotNull(resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values))
    }

    fun finishSink(transfer: String, index: Int, path: String, modifiedMs: Long): String? {
        val uri = partial["$transfer/$index"] ?: return null
        val shown = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
        if (resolver.update(uri, shown, null, null) != 1) return null
        partial.remove("$transfer/$index")
        val columns = arrayOf(MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.MediaColumns.DATA)
        val (name, file) = resolver.query(uri, columns, null, null, null)?.use {
            if (it.moveToFirst()) it.getString(0) to it.getString(1) else null
        } ?: return path
        // Best effort: keeps old photos at their own date.
        if (modifiedMs > 0 && file != null) runCatching { File(file).setLastModified(modifiedMs) }
        return if ('/' in path) "${path.substringBeforeLast('/')}/$name" else name
    }

    fun abort(transfer: String) {
        partial.keys.filter { it.startsWith("$transfer/") }.forEach { key ->
            partial.remove(key)?.let { runCatching { resolver.delete(it, null, null) } }
        }
    }

    fun freeSpace(): Long = StatFs(Environment.getExternalStorageDirectory().path).availableBytes

    /** Unfinished files left behind when the app was killed. Only our own invisible files match. */
    fun removeLeftovers() {
        if (Build.VERSION.SDK_INT < 30) return
        val table = MediaStore.Downloads.EXTERNAL_CONTENT_URI
        val query = Bundle().apply {
            putInt(MediaStore.QUERY_ARG_MATCH_PENDING, MediaStore.MATCH_ONLY)
            putString(android.content.ContentResolver.QUERY_ARG_SQL_SELECTION, "${MediaStore.MediaColumns.OWNER_PACKAGE_NAME} = ?")
            putStringArray(android.content.ContentResolver.QUERY_ARG_SQL_SELECTION_ARGS, arrayOf(context.packageName))
        }
        val ids = resolver.query(table, arrayOf(MediaStore.MediaColumns._ID), query, null)?.use { c ->
            buildList { while (c.moveToNext()) add(c.getLong(0)) }
        }.orEmpty()
        ids.forEach { runCatching { resolver.delete(ContentUris.withAppendedId(table, it), null, null) } }
    }

    companion object {
        val FOLDER = "${Environment.DIRECTORY_DOWNLOADS}/HiSend"
    }
}
