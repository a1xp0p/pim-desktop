package ru.pim.chat

import android.app.Activity
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Base64
import app.tauri.plugin.JSObject
import java.io.ByteArrayOutputStream
import java.util.UUID
import org.json.JSONObject

// Передаём в WebView только идентификатор выбранного файла. Содержимое читает
// Android по выданному пользователем разрешению, без доступа ко всему диску.
class ChatFiles(private val host: Activity) {
    private val picked = mutableMapOf<String,Pair<String,Uri>>()
    private val limit = 8 * 1024 * 1024
    private var saving: ByteArray? = null

    fun pick(uri: Uri): JSObject {
        require(uri.scheme == "content")
        val name = host.contentResolver.query(uri,arrayOf(OpenableColumns.DISPLAY_NAME,OpenableColumns.SIZE),
            null,null,null)?.use {
            if (it.moveToFirst()) {
                require(it.getLong(1) <= limit)
                it.getString(0)
            } else null
        } ?: "file"
        val id = UUID.randomUUID().toString()
        picked[id] = Pair(name,uri)
        return JSObject().apply { put("id",id); put("name",name) }
    }

    fun discard(id: String) {
        if (id.isEmpty()) picked.clear() else picked.remove(id)
    }

    fun upload(id: String): JSONObject {
        val (name,uri) = requireNotNull(picked[id])
        val output = ByteArrayOutputStream()
        requireNotNull(host.contentResolver.openInputStream(uri)).use { input ->
            val block = ByteArray(32768)
            while (true) {
                val n = input.read(block)
                if (n < 0) break
                require(n > 0 && output.size()+n <= limit)
                output.write(block,0,n)
            }
        }
        return JSONObject().put("name",name).put("bytes",Base64.encodeToString(output.toByteArray(),Base64.NO_WRAP))
    }

    fun decode(reply: JSONObject, args: JSObject): ByteArray {
        require(reply.getString("name") == args.getString("name"))
        val bytes = Base64.decode(reply.getString("bytes"),Base64.DEFAULT)
        require(bytes.size <= limit && bytes.size == args.getInt("size"))
        return bytes
    }

    fun prepareSave(bytes: ByteArray) {
        check(saving == null)
        saving = bytes
    }

    fun finishSave(uri: Uri?) {
        val bytes = requireNotNull(saving)
        saving = null
        require(uri != null && uri.scheme == "content")
        requireNotNull(host.contentResolver.openOutputStream(uri,"wt")).use { it.write(bytes) }
    }

    // Декодируем только уменьшенную копию. Исходный файл сохраняется без преобразования.
    fun preview(bytes: ByteArray): JSObject {
        val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes,0,bytes.size,options)
        require(options.outWidth in 1..32768 && options.outHeight in 1..32768)
        options.inJustDecodeBounds = false
        options.inSampleSize = 1
        while (maxOf(options.outWidth,options.outHeight)/options.inSampleSize > 1024)
            options.inSampleSize *= 2
        val image = requireNotNull(BitmapFactory.decodeByteArray(bytes,0,bytes.size,options))
        val out = ByteArrayOutputStream()
        try { check(image.compress(Bitmap.CompressFormat.JPEG,84,out)) }
        finally { image.recycle() }
        return JSObject().apply { put("jpeg",Base64.encodeToString(out.toByteArray(),Base64.NO_WRAP)) }
    }
}
