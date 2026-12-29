package ru.pim.chat

import android.app.Service
import android.content.Context
import android.content.Intent
import android.net.VpnService
import android.os.PowerManager
import com.wireguard.config.Config
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

// Пароль и ключ туннеля не дублируем в Intent и настройках. Восстановление
// разрешено только для записи хранилища, которой принадлежит курсор.
private class Account(entry: JSONObject, @Volatile var token: String, after: Long) {
    val id = entry.getString("stream")
    val user = entry.getString("user")
    val ip = entry.getString("ip")
    val port = entry.getInt("port")
    val internal = entry.getBoolean("internal")
    val saved = entry.optBoolean("persistent")
    val cursor = MessageCursor(user,after)
    @Volatile var lastWindowSync = 0L
}

class ChatService : Service() {
    companion object {
        @Volatile private var instance: ChatService? = null
        @Volatile private var account: Account? = null
        @Volatile private var visible = false
        @Volatile var enabled = false
            private set
        private fun prefs(c: Context) = c.getSharedPreferences("delivery",Context.MODE_PRIVATE)

        fun visibility(foreground: Boolean) {
            visible = foreground
            instance?.apply {
                power()
                if (foreground) alerts.clear()
            }
        }

        // При ручном входе новая запись получает отдельный случайный идентификатор.
        @Synchronized fun bind(c: Context, entry: JSONObject, token: String) {
            val id = entry.getString("stream")
            val previous = account
            if (previous != null && previous.id != id) stop(c,true)
            val state = prefs(c)
            val after = if (state.getString("stream","") == id) state.getLong("after",-1) else -1
            account = Account(entry,token,after)
        }

        @Synchronized fun start(c: Context, token: String, cursor: Long) {
            val a = requireNotNull(account)
            require(token == a.token && cursor >= 0)
            if (!enabled) a.lastWindowSync = android.os.SystemClock.elapsedRealtime()
            a.cursor.advance(cursor,false)
            enabled = true
            checkpoint(c,a)
            try {
                c.startForegroundService(Intent(c,ChatService::class.java))
            } catch (e: Exception) {
                enabled = false
                prefs(c).edit().clear().apply()
                throw e
            }
        }

        private fun checkpoint(c: Context,a: Account) {
            if (a.saved) prefs(c).edit().putString("stream",a.id).putLong("after",a.cursor.after).apply()
            else prefs(c).edit().clear().apply()
        }

        @Synchronized fun stop(c: Context, forget: Boolean) {
            enabled = false
            if (forget) account = null
            prefs(c).edit().clear().apply()
            instance?.alerts?.clear()
            c.stopService(Intent(c,ChatService::class.java))
        }

        // Один курсор на интерфейс и службу. При одновременных ответах
        // обработанный диапазон не оповещает повторно и не откатывает курсор.
        @Synchronized fun received(c: Context, token: String, reply: JSONObject, open: String? = null) {
            val a = account ?: return
            if (!enabled || token != a.token) return
            if (open != null) a.lastWindowSync = android.os.SystemClock.elapsedRealtime()
            val end = reply.getLong("cursor")
            val cursor = a.cursor
            if (end <= cursor.after) return
            val rows = reply.getJSONArray("messages")
            val read = reply.getJSONObject("read")
            val foreground = visible && c.getSystemService(PowerManager::class.java).isInteractive
            var notify = false
            for (i in 0 until rows.length()) {
                val m = rows.getJSONObject(i)
                val from = m.getString("from")
                val to = m.getString("to")
                val channel = if (to == a.user) from else to
                if (cursor.incoming(m.getLong("seq"),from,to,read.optLong(channel,0),if (foreground) open else null))
                    notify = true
            }
            cursor.advance(end,reply.getBoolean("more"))
            checkpoint(c,a)
            if (notify) (instance?.alerts ?: ChatAlerts(c)).alert()
        }
    }

    private val executor = Executors.newSingleThreadScheduledExecutor()
    private lateinit var alerts: ChatAlerts
    private lateinit var wake: PowerManager.WakeLock
    @Volatile private var lastStatus = ""
    private var retry = 5L
    @Volatile private var started = false

    override fun onBind(intent: Intent?) = null
    override fun onCreate() {
        super.onCreate()
        alerts = ChatAlerts(this)
        wake = getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,"PIM:Messages")
            .apply { setReferenceCounted(false) }
        instance = this
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        startForeground(ChatAlerts.SERVICE_ID,alerts.status("Подключение к серверу…"))
        lastStatus = ""
        if (!started) {
            started = true
            executor.execute {
                if (intent == null && account == null) restore()
                if (enabled && account != null) poll() else stopSelf()
            }
        }
        power()
        return START_STICKY
    }

    // Перезапуск Android возможен без окна. Новых разрешений из фона не запрашиваем.
    private fun restore() {
        try {
            val entry = LoginVault(this).read() ?: return
            synchronized(Companion) {
                if (account == null && prefs(this).getString("stream",null) == entry.getString("stream")) {
                    bind(this,entry,"")
                    enabled = true
                }
            }
        } catch (_: Exception) { /* До следующего ручного входа. */ }
    }

    // Для частного сервера без внешней push-службы нужен работающий процессор.
    // Ограничиваем срок блокировки и продлеваем только при работающем опросе.
    @Synchronized private fun power() {
        if (enabled && started && instance === this &&
            (!visible || !getSystemService(PowerManager::class.java).isInteractive)) wake.acquire(120000L)
        else if (wake.isHeld) wake.release()
    }

    private fun status(text: String) {
        if (instance === this && enabled && text != lastStatus) {
            alerts.update(text)
            lastStatus = text
        }
    }

    private class Unauthorized : Exception()

    private fun post(a: Account, body: JSONObject): JSONObject {
        check(enabled && account === a && instance === this)
        val network = ChatLink.network(this,a.ip,a.port,a.internal)
        val conn = ChatLink.connection(network,a.ip,a.port)
        try {
            val data = body.toString().toByteArray()
            conn.setFixedLengthStreamingMode(data.size)
            conn.outputStream.use { it.write(data) }
            if (conn.responseCode == 401) throw Unauthorized()
            check(conn.responseCode == 200)
            return JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
        } finally { conn.disconnect() }
    }

    private fun saved(a: Account): JSONObject {
        val entry = requireNotNull(LoginVault(this).read())
        check(a.saved && entry.getString("stream") == a.id)
        return entry
    }

    private fun sync(a: Account): Boolean {
        if (a.internal && !ChatLink.up) {
            if (VpnService.prepare(this) != null) throw ChatLink.Unavailable("Откройте PIM Chat для разрешения VPN")
            val profile = ChatLink.active ?: Config.parse(saved(a).getString("config").byteInputStream())
            synchronized(ChatLink) {
                check(enabled && account === a && instance === this)
                ChatLink.connect(this,profile)
            }
        }
        val renewing = a.token.isEmpty()
        if (renewing) {
            if (!a.saved) throw Unauthorized()
            val entry = saved(a)
            if (a.internal) check(ChatLink.active?.toWgQuickString() == entry.getString("config"))
            val login = JSONObject().put("op","login").put("user",a.user).put("password",entry.getString("password"))
            a.token = post(a,login).getString("token")
        }
        val token = a.token
        val reply = try {
            post(a,JSONObject().put("op","sync").put("after",a.cursor.after).put("token",token))
        } catch (e: Unauthorized) {
            if (!a.saved || renewing) throw e
            a.token = ""
            return true
        }
        received(this,token,reply)
        return reply.getBoolean("more")
    }

    private fun poll() {
        if (instance !== this || !enabled) return
        val a = account ?: return
        power()
        var delay = 10L
        try {
            // Если WebView остановился или потерял VPN, служба подхватит опрос
            // даже при видимом окне, например после смены сети.
            if (!visible || !getSystemService(PowerManager::class.java).isInteractive ||
                android.os.SystemClock.elapsedRealtime() - a.lastWindowSync > 15000L) {
                if (sync(a)) delay = 0
            }
            retry = 5L
            status("Фоновая доставка включена")
        } catch (_: Unauthorized) {
            if (a === account && enabled) {
                status("Требуется повторный вход в PIM Chat")
                if (wake.isHeld) wake.release()
                started = false
                return
            }
        } catch (e: Exception) {
            delay = retry
            retry = minOf(60L,retry*2)
            status(if (e is ChatLink.Unavailable) e.message!! else "Нет связи · повтор через $delay с")
        }
        if (instance === this && enabled && !executor.isShutdown)
            executor.schedule({poll()},delay,TimeUnit.SECONDS)
    }

    override fun onDestroy() {
        if (instance === this) instance = null
        executor.shutdownNow()
        power()
        super.onDestroy()
    }
}
