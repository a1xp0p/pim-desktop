package ru.pim.chat

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.VpnService
import com.wireguard.android.backend.GoBackend
import com.wireguard.android.backend.Tunnel
import com.wireguard.config.Config
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.Proxy
import java.net.URL

// Туннель принадлежит процессу. Поворот экрана или закрытие Activity
// не должны создавать второй GoBackend и обрывать работу службы.
object ChatLink : Tunnel {
    private var backend: GoBackend? = null
    @Volatile var active: Config? = null
        private set
    @Volatile var up = false
        private set
    override fun getName() = "PIM"
    override fun onStateChange(state: Tunnel.State) { up = state == Tunnel.State.UP }

    @Synchronized fun connect(context: Context, profile: Config) {
        require(profile.getInterface().includedApplications == setOf(context.packageName))
        check(VpnService.prepare(context) == null)
        if (up && profile == active) return
        val go = backend ?: GoBackend(context.applicationContext).also { backend = it }
        check(go.setState(this, Tunnel.State.UP, profile) == Tunnel.State.UP)
        active = profile
    }

    @Synchronized fun disconnect() {
        if (up) backend?.setState(this, Tunnel.State.DOWN, null)
        active = null
    }

    // Не используем обычную сеть даже при разрыве туннеля между проверкой и POST.
    fun network(context: Context, ip: String, port: Int, internal: Boolean, vpnOnly: Boolean = false): Network {
        require(ip.matches(Regex("""\d{1,3}(\.\d{1,3}){3}""")) && port in 1..65535 && port != 48884)
        val address = InetAddress.getByName(ip)
        require(address.isSiteLocalAddress && address.hostAddress == ip)
        val cm = context.getSystemService(ConnectivityManager::class.java)
        val net = cm.activeNetwork
        if (net == null || cm.getNetworkCapabilities(net)?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) != true ||
            (internal && (!up || VpnService.prepare(context) != null)))
            throw Unavailable("VPN недоступен для PIM. Включите туннель и проверьте список приложений.")
        if (!vpnOnly && cm.getLinkProperties(net)?.routes?.any { it.matches(address) } != true)
            throw Unavailable("Нет маршрута через VPN. Проверьте AllowedIPs для адреса сервера.")
        return net
    }

    class Unavailable(message: String): Exception(message)
    fun connection(net: Network, ip: String, port: Int, files: Boolean = false): HttpURLConnection {
        val path = if (files) "/v1/files" else "/v1"
        return (net.openConnection(URL("http://$ip:$port$path"), Proxy.NO_PROXY) as HttpURLConnection).apply {
            connectTimeout = 6000
            readTimeout = if (files) 60000 else 12000
            instanceFollowRedirects = false
            requestMethod = "POST"
            doOutput = true
            setRequestProperty("Content-Type","application/json")
        }
    }
}
