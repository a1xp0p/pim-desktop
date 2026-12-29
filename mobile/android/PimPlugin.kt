package ru.pim.chat

import android.app.Activity
import android.Manifest
import android.content.pm.PackageManager
import android.util.Base64
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import org.json.JSONObject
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

@TauriPlugin(permissions = [Permission(strings = [Manifest.permission.RECORD_AUDIO], alias = "mic")])
class PimPlugin(private val host: Activity) : Plugin(host), Tunnel {
    private val worker = Executors.newSingleThreadExecutor()
    private val vault = LoginVault(host)
    private val files = ChatFiles(host)
    private val audio = VoiceInput()
    private var active: Config? = null
    private val backend by lazy { GoBackend(host.applicationContext) }
    @Volatile private var up = false
    private var pending: Config? = null
    override fun getName() = "PIM"
    override fun onStateChange(state: Tunnel.State) { up = state == Tunnel.State.UP }

    // В WebView возвращаются только открытые параметры подключения.
    private fun metadata(entry: JSONObject) = JSObject().apply {
        for (key in listOf("ip","port","user","internal")) put(key,entry.get(key))
    }

    @Command
    fun restore(invoke: Invoke) {
        worker.execute {
            try {
                val saved = vault.read() ?: return@execute invoke.resolve(JSObject())
                if (!saved.getBoolean("internal")) return@execute invoke.resolve(metadata(saved))
                val config = Config.parse(saved.getString("config").byteInputStream())
                if (up && config == active) return@execute invoke.resolve(metadata(saved))
                pending = config
                authorize(invoke)
            } catch (_: Exception) { invoke.reject("Не удалось восстановить вход. Удалите сохранённые данные и войдите снова.") }
        }
    }

    @Command
    fun forget(invoke: Invoke) {
        worker.execute {
            try {
                vault.forget()
                files.discard("")
                if (up) backend.setState(this, Tunnel.State.DOWN, null)
                active = null
                invoke.resolve(JSObject())
            } catch (_: Exception) { invoke.reject("Не удалось завершить выход. Повторите удаление данных.") }
        }
    }

    // Конфигурацию сохраняем только после успешного входа. Не передаём ключ в JS и журнал.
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
                authorize(invoke)
            } catch (_: Exception) {
                pending = null
                invoke.reject("Проверьте файл WireGuard .conf")
            }
        }
    }

    private fun authorize(invoke: Invoke) {
        host.runOnUiThread {
            val permission = VpnService.prepare(host)
            if (permission == null) activate(invoke)
            else startActivityForResult(invoke, permission, "approved")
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
                active = profile
                if (invoke.command == "restore") invoke.resolve(metadata(requireNotNull(vault.read())))
                else invoke.resolve(JSObject())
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
                active = null
                invoke.resolve(JSObject())
            } catch (_: Exception) { invoke.reject("Отключите VPN в Android") }
        }
    }

    override fun onDestroy(activity: AppCompatActivity) {
        audio.stop(true)
        worker.execute { if (up) backend.setState(this, Tunnel.State.DOWN, null) }
        worker.shutdown()
    }

    override fun onStop(activity: AppCompatActivity) {
        audio.stop(true)
    }

    @Command
    fun startAudio(invoke: Invoke) {
        if (host.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED)
            micAllowed(invoke)
        else requestPermissionForAlias("mic",invoke,"micAllowed")
    }

    @PermissionCallback
    fun micAllowed(invoke: Invoke) {
        try {
            check(host.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED)
            audio.start()
            invoke.resolve(JSObject())
        } catch (_: Exception) { invoke.reject("Микрофон недоступен. Проверьте разрешение в Android.") }
    }

    @Command
    fun finishAudio(invoke: Invoke) {
        try {
            val pcm = audio.stop(false)
            require(pcm.isNotEmpty())
            invoke.resolve(JSObject().apply { put("pcm",Base64.encodeToString(pcm,Base64.NO_WRAP)) })
        } catch (_: Exception) { invoke.reject("Нет записи. Повторите диктовку.") }
    }

    @Command
    fun cancelAudio(invoke: Invoke) {
        audio.stop(true)
        invoke.resolve(JSObject())
    }

    @Command
    fun pickChat(invoke: Invoke) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            type = if (invoke.getArgs().optBoolean("image")) "image/*" else "*/*"
            addCategory(Intent.CATEGORY_OPENABLE)
        }
        startActivityForResult(invoke,intent,"chatPicked")
    }

    @ActivityCallback
    fun chatPicked(invoke: Invoke, result: ActivityResult) {
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null) return invoke.resolve(JSObject())
        worker.execute {
            try { invoke.resolve(files.pick(uri)) }
            catch (_: Exception) { invoke.reject("Не удалось выбрать файл. Лимит 8 МиБ.") }
        }
    }

    @Command
    fun discardChat(invoke: Invoke) {
        worker.execute {
            files.discard(invoke.getArgs().getString("id"))
            invoke.resolve(JSObject())
        }
    }

    @ActivityCallback
    fun chatSaved(invoke: Invoke, result: ActivityResult) {
        worker.execute {
            try {
                files.finishSave(if (result.resultCode == Activity.RESULT_OK) result.data?.data else null)
                invoke.resolve(JSObject())
            } catch (_: Exception) { invoke.reject("Файл не сохранён") }
        }
    }

    @Command
    fun saveChat(invoke: Invoke) = exchange(invoke,false)
    @Command
    fun showChat(invoke: Invoke) = exchange(invoke,false)
    @Command
    fun resumeLogin(invoke: Invoke) = exchange(invoke,false)

    @Command
    fun post(invoke: Invoke) = exchange(invoke, false)

    @Command
    fun probe(invoke: Invoke) = exchange(invoke, true)

    // У теста и чата один путь через VPN. Проверяем сеть заново на каждом шаге,
    // потому что Android может сменить её между двумя вызовами.
    private fun exchange(invoke: Invoke, testing: Boolean) {
        worker.execute {
            try {
                // Автовход читает назначение и секрет из одной записи. Параметры
                // сервера из WebView при этом не используются.
                val saved = if (invoke.command == "resumeLogin") requireNotNull(vault.read()) else null
                val args = saved?.let { metadata(it) } ?: invoke.getArgs()
                if (saved != null && args.getBoolean("internal") &&
                    saved.getString("config") != active?.toWgQuickString())
                    return@execute invoke.reject("Профиль VPN изменился. Войдите вручную.")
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
                val download = invoke.command == "saveChat" || invoke.command == "showChat"
                val upload = args.has("pickedId") && !testing
                val path = if (download || upload) "/v1/files" else "/v1"
                val conn = net.openConnection(URL("http://$ip:$port$path"), Proxy.NO_PROXY) as HttpURLConnection
                try {
                    conn.connectTimeout = 6000
                    conn.readTimeout = if (download || upload) 60000 else 12000
                    conn.instanceFollowRedirects = false
                    conn.requestMethod = "POST"
                    conn.doOutput = true
                    conn.setRequestProperty("Content-Type", "application/json")
                    // Сохраняем исходную строку JSON без повторного разбора полей
                    // Android. Длина запроса задаётся в байтах UTF-8.
                    // В 0.8.9 нет отдельного метода проверки. Неизвестная операция
                    // отклоняется до авторизации, записи в журнал и изменения данных.
                    val json = when {
                        testing -> """{"op":"pim_connection_test"}"""
                        saved != null -> JSONObject().put("op","login").put("user",saved.getString("user"))
                            .put("password",saved.getString("password")).toString()
                        upload -> {
                            val file = try { files.upload(args.getString("pickedId")) }
                                catch (_: Exception) { return@execute invoke.reject("Выберите файл заново. Лимит 8 МиБ.") }
                            JSONObject(args.getString("body")).put("op","sendfile").put("file",file).toString()
                        }
                        else -> args.getString("body")
                    }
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
                        200 -> {
                            val reply = JSObject(conn.inputStream.bufferedReader().use { it.readText() })
                            if (download) {
                                try {
                                    val bytes = files.decode(reply,args)
                                    if (invoke.command == "showChat") return@execute invoke.resolve(files.preview(bytes))
                                    files.prepareSave(bytes)
                                    val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                                        addCategory(Intent.CATEGORY_OPENABLE)
                                        type = "application/octet-stream"
                                        putExtra(Intent.EXTRA_TITLE,reply.getString("name"))
                                    }
                                    host.runOnUiThread { startActivityForResult(invoke,intent,"chatSaved") }
                                } catch (_: Exception) { invoke.reject("Не удалось прочитать вложение") }
                                return@execute
                            }
                            if (saved == null && reply.has("token") && JSONObject(json).getString("op") == "login") {
                                try {
                                    if (args.optBoolean("remember")) {
                                        val entry = JSONObject(json).put("ip",ip).put("port",port)
                                            .put("internal",args.getBoolean("internal"))
                                        if (args.getBoolean("internal")) entry.put("config",requireNotNull(active).toWgQuickString())
                                        vault.save(entry)
                                    } else vault.forget()
                                } catch (_: Exception) {
                                    return@execute invoke.reject("Не удалось обновить защищённое хранилище Android")
                                }
                            }
                            if (saved != null) reply.put("account",metadata(saved))
                            invoke.resolve(reply)
                        }
                        401 -> invoke.reject("PIM_HTTP_401")
                        422 -> invoke.reject("Проверьте версию сервера. Для вложений нужен pim-server 0.8.12")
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
