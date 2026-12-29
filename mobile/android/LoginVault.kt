package ru.pim.chat

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONObject

// Адрес, учётная запись и туннель зашифрованы одной записью. Изменение поля
// адреса в интерфейсе не может направить сохранённый пароль другому серверу.
class LoginVault(context: Context) {
    // Служба и окно используют разные экземпляры. Не допускаем чтение
    // между началом записи AtomicFile и её подтверждением.
    private companion object { val lock = Any() }
    private val file = AtomicFile(File(context.noBackupFilesDir, "login.v1"))
    private val alias = "pim.chat.login.v1"
    private fun store() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    fun save(entry: JSONObject) = synchronized(lock) {
        val key = store().getKey(alias, null) as? SecretKey ?: run {
            val generator = KeyGenerator.getInstance("AES", "AndroidKeyStore")
            generator.init(KeyGenParameterSpec.Builder(alias,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256).build())
            generator.generateKey()
        }
        val aes = Cipher.getInstance("AES/GCM/NoPadding")
        aes.init(Cipher.ENCRYPT_MODE, key)
        require(aes.iv.size == 12)
        val data = aes.iv + aes.doFinal(entry.toString().toByteArray())
        val stream = file.startWrite()
        try {
            stream.write(data)
            file.finishWrite(stream)
        } catch (e: Exception) {
            file.failWrite(stream)
            throw e
        }
    }

    fun read(): JSONObject? = synchronized(lock) {
        if (!file.baseFile.exists()) return null
        val data = file.readFully()
        val aes = Cipher.getInstance("AES/GCM/NoPadding")
        aes.init(Cipher.DECRYPT_MODE, store().getKey(alias, null), GCMParameterSpec(128, data, 0, 12))
        return JSONObject(String(aes.doFinal(data, 12, data.size - 12), Charsets.UTF_8))
    }

    fun forget() = synchronized(lock) {
        file.delete()
        val keys = store()
        if (keys.containsAlias(alias)) keys.deleteEntry(alias)
        check(!file.baseFile.exists())
    }
}
