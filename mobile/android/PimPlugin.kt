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
import java.net.InetSocketAddress
import java.net.SocketTimeoutException
import java.net.ConnectException
import java.net.NoRouteToHostException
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

    @Command
    fun post(invoke: Invoke) = exchange(invoke, false)

    @Command
    fun probe(invoke: Invoke) = exchange(invoke, true)

    // У теста и чата один путь через VPN. Проверяем сеть заново на каждом шаге,
    // потому что Android может сменить её между двумя вызовами.
    private fun exchange(invoke: Invoke, testing: Boolean) {
        worker.execute {
            try {
                val args = invoke.getArgs()
                val stage = if (testing) args.getString("stage") else "post"
                if (testing) require(stage in setOf("vpn", "route", "tcp", "http"))
                val ip = args.getString("ip")
                val port = args.getInt("port")
                require(ip.matches(Regex("""\d{1,3}(\.\d{1,3}){3}""")) && port in 1..65535 && port != 48884)
                val address = InetAddress.getByName(ip)
                require(address.isSiteLocalAddress && address.hostAddress == ip)
                val cm = host.getSystemService(ConnectivityManager::class.java)
                val net = cm.activeNetwork
                if (net == null || cm.getNetworkCapabilities(net)?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) != true ||
                    (args.getBoolean("internal") && !up)) {
                    return@execute invoke.reject("VPN недоступен для PIM. Включите туннель и проверьте список приложений.")
                }
                if (stage == "vpn") return@execute invoke.resolve(JSObject())
                if (cm.getLinkProperties(net)?.routes?.any { it.matches(address) } != true) {
                    return@execute invoke.reject("Нет маршрута через VPN. Проверьте AllowedIPs для адреса сервера.")
                }
                if (stage == "route") return@execute invoke.resolve(JSObject())
                if (stage == "tcp") {
                    net.socketFactory.createSocket().use { it.connect(InetSocketAddress(address, port), 6000) }
                    return@execute invoke.resolve(JSObject())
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
                    // В 0.8.9 нет отдельного метода проверки. Неизвестная операция
                    // отклоняется до авторизации, записи в журнал и изменения данных.
                    val json = if (testing) """{"op":"pim_connection_test"}""" else args.getString("body")
                    val body = json.toByteArray(Charsets.UTF_8)
                    conn.setFixedLengthStreamingMode(body.size)
                    conn.outputStream.use { it.write(body) }
                    if (testing) {
                        val status = conn.responseCode
                        if (status !in 100..599) return@execute invoke.reject("Нет корректного ответа HTTP")
                        // Не передаём в интерфейс произвольные страницы и тексты ошибок.
                        val reply = if (status == 422) conn.errorStream?.bufferedReader()?.use { reader ->
                            val buf = CharArray(1024)
                            var n = 0
                            while (n < buf.size) {
                                val count = reader.read(buf, n, buf.size - n)
                                if (count <= 0) break
                                n += count
                            }
                            String(buf, 0, n)
                        }.orEmpty() else ""
                        val result = JSObject()
                        result.put("status", status)
                        result.put("pim", listOf("pim_connection_test", "login", "sync", "send", "group", "read")
                            .all { reply.contains(it) })
                        return@execute invoke.resolve(result)
                    }
                    when (conn.responseCode) {
                        200 -> invoke.resolve(JSObject(conn.inputStream.bufferedReader().use { it.readText() }))
                        401 -> invoke.reject("PIM_HTTP_401")
                        404 -> invoke.reject("API /v1 не найден. Проверьте порт сервера сообщений")
                        400 -> invoke.reject("Проверьте получателя и текст сообщения")
                        else -> invoke.reject("Ошибка сервера HTTP " + conn.responseCode)
                    }
                } finally { conn.disconnect() }
            } catch (_: SocketTimeoutException) {
                invoke.reject("Истекло время ожидания. Проверьте туннель, доступность сервера и брандмауэр.")
            } catch (_: NoRouteToHostException) {
                invoke.reject("Узел недоступен. Проверьте маршрутизацию VPN и обратный маршрут.")
            } catch (_: ConnectException) {
                invoke.reject("Не удалось подключиться. Проверьте запуск pim-server, адрес прослушивания и порт.")
            } catch (_: Exception) { invoke.reject("Сервер недоступен. Проверьте VPN, адрес и порт") }
        }
    }
}
