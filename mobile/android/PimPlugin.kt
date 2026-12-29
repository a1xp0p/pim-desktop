package ru.pim.chat

import android.app.Activity
import android.content.Intent
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.VpnService
import androidx.activity.result.ActivityResult
import androidx.appcompat.app.AppCompatActivity
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import com.wireguard.android.backend.GoBackend
import com.wireguard.android.backend.Tunnel
import com.wireguard.config.Config
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.Proxy
import java.net.URL
import java.util.concurrent.Executors

@TauriPlugin
class PimPlugin(private val host: Activity) : Plugin(host), Tunnel {
    private val worker = Executors.newSingleThreadExecutor()
    private val backend by lazy { GoBackend(host.applicationContext) }
    @Volatile private var up = false
    private var pending: Config? = null
    override fun getName() = "PIM"
    override fun onStateChange(state: Tunnel.State) { up = state == Tunnel.State.UP }

    // Конфигурация остаётся в памяти Android. Не передаём ключ в JS и журнал.
    @Command
    fun connect(invoke: Invoke) {
        val pick = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            type = "*/*"
            addCategory(Intent.CATEGORY_OPENABLE)
        }
        startActivityForResult(invoke, pick, "picked")
    }

    @ActivityCallback
    fun picked(invoke: Invoke, result: ActivityResult) {
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null || uri.scheme != "content")
            return invoke.reject("Файл не выбран")
        worker.execute {
            try {
                val input = host.contentResolver.openInputStream(uri) ?: error("file")
                val bytes = ByteArray(65537)
                var n = 0
                input.use {
                    while (n < bytes.size) {
                        val count = it.read(bytes, n, bytes.size - n)
                        if (count <= 0) break
                        n += count
                    }
                }
                require(n < bytes.size)
                // Игнорируем списки приложений из файла, VPN только для PIM.
                val config = String(bytes, 0, n, Charsets.UTF_8).removePrefix("\uFEFF")
                    .lineSequence().filterNot {
                        it.substringBefore('=').trim().lowercase() in listOf("includedapplications", "excludedapplications")
                    }.joinToString("\n") {
                        if (it.substringBefore('#').trim().equals("[Interface]", true))
                            "[Interface]\nIncludedApplications = " + host.packageName else it
                    }
                pending = Config.parse(config.byteInputStream())
                require(pending!!.peers.isNotEmpty())
                host.runOnUiThread {
                    val permission = VpnService.prepare(host)
                    if (permission == null) activate(invoke)
                    else startActivityForResult(invoke, permission, "approved")
                }
            } catch (_: Exception) {
                pending = null
                invoke.reject("Проверьте файл WireGuard .conf")
            }
        }
    }

    @ActivityCallback
    fun approved(invoke: Invoke, result: ActivityResult) {
        if (result.resultCode == Activity.RESULT_OK) activate(invoke)
        else {
            pending = null
            invoke.reject("Android не разрешил VPN")
        }
    }

    private fun activate(invoke: Invoke) {
        worker.execute {
            try {
                val profile = requireNotNull(pending)
                require(profile.getInterface().includedApplications == setOf(host.packageName))
                check(backend.setState(this, Tunnel.State.UP, profile) == Tunnel.State.UP)
                invoke.resolve(JSObject())
            } catch (_: Exception) {
                invoke.reject("Не удалось запустить WireGuard")
            } finally { pending = null }
        }
    }

    @Command
    fun disconnect(invoke: Invoke) {
        worker.execute {
            try {
                if (up) backend.setState(this, Tunnel.State.DOWN, null)
                invoke.resolve(JSObject())
            } catch (_: Exception) { invoke.reject("Отключите VPN в Android") }
        }
    }

    override fun onDestroy(activity: AppCompatActivity) {
        worker.execute { if (up) backend.setState(this, Tunnel.State.DOWN, null) }
        worker.shutdown()
    }

    // pim-server использует HTTP. Привязываем каждый запрос к сети VPN,
    // проверяем маршрут и запрещаем прокси и перенаправления на другой узел.
    @Command
    fun post(invoke: Invoke) {
        worker.execute {
            try {
                val args = invoke.getArgs()
                val ip = args.getString("ip")
                val port = args.getInt("port")
                require(ip.matches(Regex("""\d{1,3}(\.\d{1,3}){3}""")) && port in 1..65535)
                val address = InetAddress.getByName(ip)
                require(address.isSiteLocalAddress && address.hostAddress == ip)
                val cm = host.getSystemService(ConnectivityManager::class.java)
                val net = cm.activeNetwork
                if (net == null || cm.getNetworkCapabilities(net)?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) != true ||
                    cm.getLinkProperties(net)?.routes?.none { it.matches(address) } != false ||
                    (args.getBoolean("internal") && !up)) {
                    invoke.reject("Нет VPN или маршрута к серверу. Проверьте AllowedIPs")
                    return@execute
                }
                val conn = net.openConnection(URL("http://$ip:$port/v1"), Proxy.NO_PROXY) as HttpURLConnection
                try {
                    conn.connectTimeout = 6000
                    conn.readTimeout = 12000
                    conn.instanceFollowRedirects = false
                    conn.requestMethod = "POST"
                    conn.doOutput = true
                    conn.setRequestProperty("Content-Type", "application/json")
                    // Сохраняем исходную строку JSON без повторного разбора полей
                    // Android. Длина запроса задаётся в байтах UTF-8.
                    val body = args.getString("body").toByteArray(Charsets.UTF_8)
                    conn.setFixedLengthStreamingMode(body.size)
                    conn.outputStream.use { it.write(body) }
                    when (conn.responseCode) {
                        200 -> invoke.resolve(JSObject(conn.inputStream.bufferedReader().use { it.readText() }))
                        401 -> invoke.reject("PIM_HTTP_401")
                        404 -> invoke.reject("API /v1 не найден. Проверьте порт сервера сообщений")
                        400 -> invoke.reject("Проверьте получателя и текст сообщения")
                        else -> invoke.reject("Ошибка сервера HTTP " + conn.responseCode)
                    }
                } finally { conn.disconnect() }
            } catch (_: Exception) { invoke.reject("Сервер недоступен. Проверьте VPN, адрес и порт") }
        }
    }
}
