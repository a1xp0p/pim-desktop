package ru.pim.chat

import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import java.io.ByteArrayOutputStream

// Один микрофон, максимум минута PCM16. Не создаём временных файлов.
class VoiceInput {
    private var thread: Thread? = null
    @Volatile private var running = false
    private var data = ByteArrayOutputStream()
    @Volatile private var failed = false

    @Synchronized fun start() {
        check(thread == null)
        val channel = AudioFormat.CHANNEL_IN_MONO
        val format = AudioFormat.ENCODING_PCM_16BIT
        val size = AudioRecord.getMinBufferSize(16000, channel, format)
        require(size > 0)
        val mic = AudioRecord(MediaRecorder.AudioSource.MIC,16000,channel,format,maxOf(8192,size*2))
        try {
            mic.startRecording()
            check(mic.recordingState == AudioRecord.RECORDSTATE_RECORDING)
        } catch (e: Exception) {
            mic.release()
            throw e
        }
        data = ByteArrayOutputStream()
        running = true
        failed = false
        thread = Thread {
            val chunk = ByteArray(3200)
            try {
                while (running && data.size() < 60*32000) {
                    val n = mic.read(chunk,0,chunk.size)
                    check(n > 0)
                    data.write(chunk,0,minOf(n,60*32000-data.size()))
                }
            } catch (_: Exception) { failed = true }
            finally { mic.release() }
        }.also { it.start() }
    }

    @Synchronized fun stop(cancel: Boolean): ByteArray {
        running = false
        thread?.join(1500)
        // Если драйвер задержал чтение, не закрываем Activity с исключением
        // и не разрешаем новую запись поверх незавершённой.
        if (thread?.isAlive == true) return ByteArray(0)
        thread = null
        val bytes = if (cancel || failed) ByteArray(0) else data.toByteArray()
        data = ByteArrayOutputStream()
        return bytes
    }
}
