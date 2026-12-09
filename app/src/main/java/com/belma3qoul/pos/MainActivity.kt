package com.belma3qoul.pos

import android.annotation.SuppressLint
import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.Build
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.ValueCallback
import android.webkit.WebView
import android.webkit.WebViewClient
import android.net.Uri
import android.util.Base64
import androidx.core.content.FileProvider
import java.io.File
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import androidx.webkit.WebViewAssetLoader
import android.widget.*
import androidx.appcompat.app.AppCompatActivity
import androidx.activity.OnBackPressedCallback
import androidx.core.app.ActivityCompat
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.Socket
import java.net.SocketTimeoutException
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import android.net.wifi.WifiManager
import android.print.PrintAttributes
import android.print.PrintManager
import android.print.PrintJob

class MainActivity : AppCompatActivity() {

    private var apiUrl = ""
    private var discoveryLock = Any()
    private lateinit var webView: WebView
    private var pendingCameraRequest: PermissionRequest? = null
    private var fileChooserCallback: ValueCallback<Array<Uri>>? = null
    private var nativeBarcodeScanner: NativeBarcodeScanner? = null
    private var pendingNativeNotification: Pair<String, String>? = null
    private var pendingExportBytes: ByteArray? = null
    private var activePdfPrintWebView: WebView? = null
    private var activePdfPrintJob: PrintJob? = null

    companion object {
        private const val PREFS = "connection"
        private const val API_URL_KEY = "api_url"
        private const val CLOUD_API_URL_KEY = "cloud_api_url"
        private const val CONNECTION_MODE_KEY = "connection_mode"
        private const val API_PORT = 8787
        private const val DISCOVERY_PORT = 8788
        private const val CAMERA_PERMISSION_REQUEST = 4101
        private const val FILE_CHOOSER_REQUEST = 4103
        private const val SAVE_EXPORT_REQUEST = 4104
        private const val NOTIFICATION_PERMISSION_REQUEST = 4102
        private const val NOTIFICATION_CHANNEL_ID = "bazaar_notifications"
    }

    @Deprecated("Deprecated by Android; retained for WebView file chooser compatibility")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)

        if (requestCode == FILE_CHOOSER_REQUEST) {
            val callback = fileChooserCallback
            fileChooserCallback = null

            val selectedFiles: Array<Uri>? = if (resultCode == RESULT_OK) {
                when {
                    data?.clipData != null -> {
                        val clip = data.clipData!!
                        Array(clip.itemCount) { index -> clip.getItemAt(index).uri }
                    }
                    data?.data != null -> arrayOf(data.data!!)
                    else -> null
                }
            } else {
                null
            }

            callback?.onReceiveValue(selectedFiles)
            return
        }

        if (requestCode == SAVE_EXPORT_REQUEST) {
            val bytes = pendingExportBytes
            pendingExportBytes = null
            val target = data?.data
            if (resultCode == RESULT_OK && target != null && bytes != null) {
                try {
                    contentResolver.openOutputStream(target, "w")?.use { it.write(bytes) }
                        ?: throw IllegalStateException("تعذر فتح الملف للحفظ")
                    notifyWebFileAction("__nativeFileSaved", true, "تم حفظ الملف على الهاتف")
                } catch (error: Exception) {
                    notifyWebFileAction("__nativeFileSaved", false, error.message ?: "تعذر حفظ الملف")
                }
            } else {
                notifyWebFileAction("__nativeFileSaved", false, "تم إلغاء الحفظ")
            }
            return
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // The app uses a WebView-based UI. On newer Android versions the
        // window can draw edge-to-edge by default, which makes the status bar
        // and gesture/navigation bar overlap the app buttons. We keep the
        // modern edge-to-edge behavior but consume the system bar insets
        // ourselves so the entire UI sits safely between the bars.
        WindowCompat.setDecorFitsSystemWindows(window, false)
        // Create the FCM sales channel before Android receives background messages.
        ensureNotificationChannel()
        scheduleRelaySync()
        val prefs = getSharedPreferences(PREFS, MODE_PRIVATE)
        // AUTO is the startup policy. A previously selected Cloud/Local route must
        // never prevent a fresh local discovery when the phone is back on LAN/Wi-Fi.
        prefs.edit().putString(CONNECTION_MODE_KEY, "auto").apply()
        // Do not preload a stale Cloud URL into the active API. Local discovery must
        // be attempted first; Cloud is only the final AUTO fallback.
        apiUrl = ""
        showLogin()
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (!::webView.isInitialized) {
                    finish()
                    return
                }
                if (webView.canGoBack()) {
                    webView.goBack()
                } else {
                    finish()
                }
            }
        })
    }

    private fun scheduleRelaySync(oneTime: Boolean = false) {
        val manager = WorkManager.getInstance(applicationContext)
        val constraints = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
        if (oneTime) {
            val request = OneTimeWorkRequestBuilder<RelaySyncWorker>().setConstraints(constraints).build()
            manager.enqueueUniqueWork("bazaar-relay-sync-now", ExistingWorkPolicy.KEEP, request)
        } else {
            val request = PeriodicWorkRequestBuilder<RelaySyncWorker>(15, TimeUnit.MINUTES)
                .setConstraints(constraints)
                .build()
            manager.enqueueUniquePeriodicWork("bazaar-relay-sync-periodic", ExistingPeriodicWorkPolicy.KEEP, request)
        }
    }

    private fun normalizeBase(value: String?): String = value?.trim()?.trimEnd('/') ?: ""

    /**
     * Verify the actual HTTP API instead of relying only on UDP discovery.
     * This is important because UDP broadcast can be blocked by the Wi-Fi/AP
     * while TCP 8787 is still perfectly reachable.
     */
    private fun isBazaarApiReachable(base: String, timeoutMs: Int = 700): Boolean {
        val normalized = normalizeBase(base)
        if (normalized.isBlank()) return false
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL("$normalized/api/health").openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = timeoutMs
                readTimeout = timeoutMs
                useCaches = false
                setRequestProperty("Accept", "application/json")
            }
            if (conn.responseCode !in 200..299) return false
            val body = conn.inputStream.bufferedReader().use { it.readText() }
            val json = JSONObject(if (body.isBlank()) "{}" else body)
            json.optBoolean("ok", false) && json.optString("service") == "bazaar-api"
        } catch (_: Exception) {
            false
        } finally {
            conn?.disconnect()
        }
    }

    private fun rememberApi(base: String): String {
        val normalized = normalizeBase(base)
        if (normalized.isNotBlank()) {
            apiUrl = normalized
            getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                .putString(API_URL_KEY, normalized)
                .apply()
        }
        return normalized
    }

    /**
     * Find the desktop on the current LAN using HTTP 8787 as a fallback when
     * UDP 8788 discovery is unavailable. We scan only the /24 networks exposed
     * by the phone's active IPv4 interfaces and accept only Bazaar's /api/health.
     */
    /**
     * Classify a successful local connection for the UI.
     * Normal Wi-Fi/internet is shown as Wi-Fi; a direct hotspot/local link
     * without validated internet is shown as محلي.
     */
    private fun localConnectionLabel(): String {
        return try {
            val cm = getSystemService(CONNECTIVITY_SERVICE) as ConnectivityManager
            val network = cm.activeNetwork ?: return "محلي"
            val caps = cm.getNetworkCapabilities(network) ?: return "محلي"
            if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) &&
                caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)) "Wi-Fi" else "محلي"
        } catch (_: Exception) {
            "محلي"
        }
    }

    private fun scanLocalHttpApi(): String? {
        // Build the actual subnet from each interface's prefix length. The old
        // implementation reduced every address to a /24 and could miss POS
        // servers on /23, /25, hotspot, or VPN-backed LANs.
        val networks = LinkedHashMap<Pair<Long, Int>, Long>() // network/prefix -> our IP
        fun ipv4ToLong(ip: String): Long? {
            val parts = ip.split('.')
            if (parts.size != 4) return null
            val values = parts.map { it.toIntOrNull() ?: return null }
            if (values.any { it !in 0..255 }) return null
            return values.fold(0L) { acc, value -> (acc shl 8) or value.toLong() }
        }
        fun addAddress(ip: String, prefixLength: Int) {
            val value = ipv4ToLong(ip) ?: return
            if (prefixLength !in 16..30) return // avoid unbounded scans and /31-/32 links
            val first = ((value ushr 24) and 0xff).toInt()
            val second = ((value ushr 16) and 0xff).toInt()
            val isPrivate = first == 10 || (first == 192 && second == 168) ||
                (first == 172 && second in 16..31) || (first == 100 && second in 64..127)
            if (!isPrivate) return
            val mask = (0xffffffffL shl (32 - prefixLength)) and 0xffffffffL
            val network = value and mask
            networks.putIfAbsent(network to prefixLength, value)
        }

        // Android's DHCP data is preferred on Wi-Fi/tethering interfaces.
        try {
            val wifi = applicationContext.getSystemService(WIFI_SERVICE) as WifiManager
            val dhcp = wifi.dhcpInfo
            if (dhcp.ipAddress != 0 && dhcp.netmask != 0) {
                fun littleEndianToLong(v: Int): Long =
                    (v and 0xff).toLong() shl 24 or
                    ((v ushr 8) and 0xff).toLong() shl 16 or
                    ((v ushr 16) and 0xff).toLong() shl 8 or
                    ((v ushr 24) and 0xff).toLong()
                val ip = littleEndianToLong(dhcp.ipAddress)
                val mask = littleEndianToLong(dhcp.netmask)
                val prefix = java.lang.Long.bitCount(mask)
                val contiguous = mask == 0L || ((mask or (mask - 1)) == 0xffffffffL)
                if (contiguous && prefix in 16..30) {
                    val textIp = listOf(24, 16, 8, 0).joinToString(".") { ((ip ushr it) and 0xff).toString() }
                    addAddress(textIp, prefix)
                }
            }
        } catch (_: Exception) {}

        // Include active interfaces (including tethering) and their real CIDR prefix.
        try {
            val interfaces = NetworkInterface.getNetworkInterfaces()
            while (interfaces.hasMoreElements()) {
                val ni = interfaces.nextElement()
                if (!ni.isUp || ni.isLoopback) continue
                for (entry in ni.interfaceAddresses) {
                    val address = entry.address
                    if (address is Inet4Address && !address.isLoopbackAddress) {
                        addAddress(address.hostAddress ?: continue, entry.networkPrefixLength.toInt())
                    }
                }
            }
        } catch (_: Exception) {}

        if (networks.isEmpty()) return null
        val ownHosts = networks.values.toSet()
        val candidates = ArrayList<String>()
        for ((key, ownIp) in networks) {
            val (network, prefix) = key
            val broadcast = network or ((1L shl (32 - prefix)) - 1L)
            var firstHost = network + 1
            var lastHost = broadcast - 1
            // Keep discovery bounded on unusually large private networks. Search
            // a 4096-address window around this device rather than scanning /16+.
            if (lastHost - firstHost + 1 > 4096) {
                firstHost = maxOf(firstHost, ownIp - 2048)
                lastHost = minOf(lastHost, ownIp + 2048)
            }
            for (host in firstHost..lastHost) {
                if (host == ownIp || ownHosts.contains(host)) continue
                candidates.add("${(host ushr 24) and 0xff}.${(host ushr 16) and 0xff}.${(host ushr 8) and 0xff}.${host and 0xff}")
            }
        }
        if (candidates.isEmpty()) return null
        val reference = networks.values.first()
        candidates.sortBy { ip -> kotlin.math.abs((ipv4ToLong(ip) ?: 0L) - reference) }

        val executor = Executors.newFixedThreadPool(48)
        val found = AtomicBoolean(false)
        val result = java.util.concurrent.atomic.AtomicReference<String?>(null)
        try {
            val futures = candidates.map { ip ->
                executor.submit {
                    if (found.get()) return@submit
                    val base = "http://$ip:$API_PORT"
                    if (isBazaarApiReachable(base, 700) && found.compareAndSet(false, true)) result.set(base)
                }
            }
            val deadline = System.currentTimeMillis() + 12000
            for (future in futures) {
                val remaining = deadline - System.currentTimeMillis()
                if (remaining <= 0) break
                try { future.get(remaining, TimeUnit.MILLISECONDS) } catch (_: Exception) {}
                if (found.get()) break
            }
        } finally {
            executor.shutdownNow()
        }
        return result.get()
    }

    private fun udpDiscoverComputer(): String? {
        var socket: DatagramSocket? = null
        var multicastLock: WifiManager.MulticastLock? = null
        try {
            val wifi = applicationContext.getSystemService(WIFI_SERVICE) as WifiManager
            multicastLock = wifi.createMulticastLock("bazaar-pos-discovery").apply {
                setReferenceCounted(false)
                acquire()
            }
            socket = DatagramSocket().apply {
                broadcast = true
                soTimeout = 1800
            }
            val payload = "BAZAAR_POS_DISCOVER_V1".toByteArray(Charsets.UTF_8)
            val packet = DatagramPacket(
                payload,
                payload.size,
                InetAddress.getByName("255.255.255.255"),
                DISCOVERY_PORT
            )
            socket.send(packet)
            val buffer = ByteArray(2048)
            val started = System.currentTimeMillis()
            while (System.currentTimeMillis() - started < 2200) {
                try {
                    val response = DatagramPacket(buffer, buffer.size)
                    socket.receive(response)
                    val text = String(response.data, 0, response.length, Charsets.UTF_8)
                    val json = JSONObject(text)
                    if (json.optString("service") == "bazaar-pos" && json.optInt("port", 0) > 0) {
                        return "http://${response.address.hostAddress}:${json.optInt("port")}"
                    }
                } catch (_: SocketTimeoutException) {
                    break
                }
            }
        } catch (_: Exception) {
        } finally {
            try { socket?.close() } catch (_: Exception) {}
            try { multicastLock?.release() } catch (_: Exception) {}
        }
        return null
    }

    // Cloudflare/remote.json discovery is disabled. Remote access uses
    // the user's explicitly configured Tailscale endpoint instead.
    private fun discoverCloudApi(): String? = null

    private fun discoverComputer(): String? {
        synchronized(discoveryLock) {
            // This function is LOCAL-ONLY. Cloud discovery is kept separate and is
            // handled by the JS AUTO fallback. A saved Cloud mode can never block LAN.

            // Prefer the explicitly configured endpoint first. This supports
            // Tailscale addresses (100.64.0.0/10) as well as a saved LAN address.
            val savedLocal = getSharedPreferences(PREFS, MODE_PRIVATE)
                .getString(API_URL_KEY, "")?.trimEnd('/') ?: ""
            if (savedLocal.isNotBlank() && isBazaarApiReachable(savedLocal, 1800)) {
                return rememberApi(savedLocal)
            }

            // If no saved endpoint is reachable, discover a computer on the local LAN.
            val udp = udpDiscoverComputer()?.trimEnd('/')
            if (!udp.isNullOrBlank() && isBazaarApiReachable(udp, 1200)) {
                return rememberApi(udp)
            }

            // Final local fallback: scan the phone's current LAN.
            val scanned = scanLocalHttpApi()?.trimEnd('/')
            if (!scanned.isNullOrBlank()) {
                return rememberApi(scanned)
            }

            apiUrl = ""
            return null
        }
    }

    private fun showLogin() {
        setContentView(R.layout.login_screen)
        applySystemBarInsets(findViewById(android.R.id.content))

        val user = findViewById<com.google.android.material.textfield.TextInputEditText>(R.id.username_input)
        val pass = findViewById<com.google.android.material.textfield.TextInputEditText>(R.id.password_input)
        val tailscaleServer = findViewById<com.google.android.material.textfield.TextInputEditText>(R.id.tailscale_server_input)
        val savedServer = getSharedPreferences(PREFS, MODE_PRIVATE).getString(API_URL_KEY, "") ?: ""
        tailscaleServer.setText(savedServer)
        val btn = findViewById<com.google.android.material.button.MaterialButton>(R.id.login_button)
        val status = findViewById<TextView>(R.id.login_status)

        fun showStatus(message: String, isError: Boolean = true) {
            status.text = message
            status.visibility = if (message.isBlank()) android.view.View.GONE else android.view.View.VISIBLE
            status.setTextColor(ContextCompat.getColor(this, if (isError) android.R.color.holo_red_dark else android.R.color.holo_green_dark))
        }

        btn.setOnClickListener {
            val username = user.text?.toString()?.trim() ?: ""
            val password = pass.text?.toString() ?: ""
            if (username.isEmpty() || password.isEmpty()) {
                showStatus("أدخل اسم المستخدم وكلمة المرور")
                return@setOnClickListener
            }
            val configuredServer = tailscaleServer.text?.toString()?.trim().orEmpty()
            if (configuredServer.isNotBlank()) {
                val normalizedServer = normalizeBase(configuredServer)
                if (!normalizedServer.startsWith("http://") && !normalizedServer.startsWith("https://")) {
                    showStatus("أدخل العنوان كاملاً، مثل http://100.x.x.x:8787")
                    return@setOnClickListener
                }
                getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                    .putString(API_URL_KEY, normalizedServer.trimEnd('/'))
                    .apply()
                apiUrl = normalizedServer.trimEnd('/')
            }
            btn.isEnabled = false
            btn.text = "جارٍ الدخول..."
            showStatus("جاري الاتصال...", false)

            Thread {
                var lastError: Exception? = null
                var successToken = ""
                var responseCode = 0
                var errorMessage = ""
                val requestBody = JSONObject().apply {
                    put("username", username)
                    put("password", password)
                }.toString()

                for (attempt in 0..1) {
                    var conn: HttpURLConnection? = null
                    try {
                        if (attempt == 1) apiUrl = ""
                        if (apiUrl.isBlank()) {
                            apiUrl = if (attempt == 0) {
                                // AUTO login always tries the local computer first.
                                discoverComputer()?.trimEnd('/') ?: ""
                            } else {
                                // Retry local discovery (saved Tailscale endpoint first,
                                // then LAN). Cloudflare discovery is intentionally disabled.
                                discoverComputer()?.trimEnd('/') ?: ""
                            }
                        }

                        if (apiUrl.isBlank()) {
                            throw Exception("Unable to find a reachable Bazaar server")
                        }

                        val loginUrl = URL("$apiUrl/api/auth/login")
                        conn = loginUrl.openConnection() as HttpURLConnection
                        conn.requestMethod = "POST"
                        conn.setRequestProperty("Content-Type", "application/json")
                        conn.setRequestProperty("Accept", "application/json")
                        conn.doOutput = true
                        conn.connectTimeout = 6000
                        conn.readTimeout = 10000
                        conn.outputStream.use { it.write(requestBody.toByteArray(Charsets.UTF_8)) }

                        responseCode = conn.responseCode
                        val response = if (responseCode in 200..299) {
                            conn.inputStream.bufferedReader().use { it.readText() }
                        } else {
                            conn.errorStream?.bufferedReader()?.use { it.readText() } ?: ""
                        }
                        val json = JSONObject(if (response.isBlank()) "{}" else response)
                        val data = json.optJSONObject("data")
                        successToken = data?.optString("token", "") ?: json.optString("token", "")
                        val ok = json.optBoolean("ok", false)

                        if (responseCode in 200..299 && ok && successToken.isNotEmpty()) {
                            val cloudApi = getSharedPreferences(PREFS, MODE_PRIVATE)
                                .getString(CLOUD_API_URL_KEY, "")?.trimEnd('/') ?: ""
                            val isCloudLogin = cloudApi.isNotBlank() &&
                                apiUrl.trimEnd('/') == cloudApi.removeSuffix("/api")
                            if (isCloudLogin) {
                                // A session token belongs to the server that issued it.
                                // Never switch the active API to LAN after Cloud login;
                                // the local server may have a different signing secret,
                                // user database, or token audience.
                                val prefs = getSharedPreferences(PREFS, MODE_PRIVATE)
                                prefs.edit()
                                    .putString(CONNECTION_MODE_KEY, "cloud")
                                    .putString(CLOUD_API_URL_KEY, "${apiUrl.trimEnd('/')}/api")
                                    .apply()
                            } else {
                                getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                                    .putString(CONNECTION_MODE_KEY, "local")
                                    .apply()
                            }
                            // Keep Cloud and Local endpoints in separate preferences.
                            // A successful Cloud login must never be saved as the LAN
                            // endpoint, otherwise the next AUTO startup can mistake
                            // the Cloud server for the local POS computer.
                            if (cloudApi.isNotBlank() &&
                                apiUrl.trimEnd('/') == cloudApi.removeSuffix("/api")) {
                                apiUrl = normalizeBase(apiUrl)
                            } else {
                                rememberApi(apiUrl)
                            }
                            break
                        }

                        errorMessage = if (responseCode == 401 || responseCode == 403) {
                            "بيانات الدخول غير صحيحة"
                        } else {
                            json.optString("error", json.optString("message", "فشل تسجيل الدخول"))
                        }

                        // A reachable local POS can have a different database/account
                        // state from the Cloud server. If the local login is rejected,
                        // do not stop here: AUTO must still try the Cloud endpoint.
                        // This is especially important when the user is using Cloud
                        // login while a different local POS is visible on the LAN.
                        if (attempt == 0) {
                            apiUrl = ""
                            continue
                        }
                        break
                    } catch (e: Exception) {
                        lastError = e
                        if (attempt == 0) apiUrl = ""
                    } finally {
                        conn?.disconnect()
                    }
                }

                runOnUiThread {
                    btn.isEnabled = true
                    btn.text = "دخول"
                    if (successToken.isNotEmpty()) {
                        getSharedPreferences("auth", MODE_PRIVATE).edit().putString("token", successToken).apply()
                        openWebView()
                    } else if (errorMessage.isNotEmpty()) {
                        showStatus(errorMessage)
                    } else {
                        showStatus("خطأ اتصال: ${lastError?.message ?: "تعذر الاتصال بالخادم"}")
                    }
                }
            }.start()
        }
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

        if (manager.getNotificationChannel(NOTIFICATION_CHANNEL_ID) == null) {
            manager.createNotificationChannel(
                NotificationChannel(
                    NOTIFICATION_CHANNEL_ID,
                    "إشعارات بزار",
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = "تنبيهات التطبيق العامة"
                }
            )
        }

        // Android displays FCM notification payloads itself when the app is in
        // the background; onMessageReceived is not called first. Therefore this
        // sales channel must be created during app startup, not only in the service.
        val salesChannelId = "bazaar_sales"
        if (manager.getNotificationChannel(salesChannelId) == null) {
            manager.createNotificationChannel(
                NotificationChannel(
                    salesChannelId,
                    "إشعارات المبيعات",
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = "إشعار عند تسجيل فاتورة بيع جديدة"
                }
            )
        }
    }

    private fun requestNotificationPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            ActivityCompat.requestPermissions(
                this,
                arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                NOTIFICATION_PERMISSION_REQUEST
            )
        }
    }

    private fun showNativeNotification(title: String, message: String) {
        ensureNotificationChannel()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            pendingNativeNotification = title to message
            requestNotificationPermission()
            return
        }
        val intent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pendingIntent = PendingIntent.getActivity(
            this,
            0,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0
        )
        val notification = NotificationCompat.Builder(this, NOTIFICATION_CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(title.ifBlank { "بزار كل شيء بالمعقول" })
            .setContentText(message)
            .setStyle(NotificationCompat.BigTextStyle().bigText(message))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)
            .build()
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        manager.notify((System.currentTimeMillis() and 0x7fffffff).toInt(), notification)
    }

    private inner class AndroidAuthBridge {
        @JavascriptInterface
        fun getToken(): String = getSharedPreferences("auth", MODE_PRIVATE).getString("token", "") ?: ""

        @JavascriptInterface
        fun saveRelayCredentials(token: String, relayUrl: String, expiresAt: String, refreshToken: String, storeId: String, deviceId: String) {
            if (token.isBlank() || token.length > 8192 || expiresAt.isBlank() || refreshToken.isBlank() || refreshToken.length > 128) return
            val parsed = try { URL(relayUrl) } catch (_: Exception) { return }
            if (parsed.protocol != "https" || parsed.host.isBlank()) return
            val credentialSaved = RelayCredentialStore.save(this@MainActivity, token, relayUrl, expiresAt, refreshToken, storeId, deviceId)
            if (!credentialSaved) return
            getSharedPreferences(RelaySyncWorker.PREFS, MODE_PRIVATE).edit()
                .remove("relay_token")
                .remove("relay_url")
                .remove("relay_expires_at")
                .commit()
            getSharedPreferences(RelaySyncWorker.PREFS, MODE_PRIVATE).edit()
                .putString(RelaySyncWorker.KEY_STORE_ID, storeId)
                .putString(RelaySyncWorker.KEY_DEVICE_ID, deviceId)
                .commit()
            scheduleRelaySync()
        }

        @JavascriptInterface
        fun getRelayCredentials(): String {
            val credentials = RelayCredentialStore.read(this@MainActivity) ?: return ""
            credentials.remove("refreshToken")
            return credentials.toString()
        }

        @JavascriptInterface
        fun refreshRelayCredentials(): String = RelayCredentialStore.refresh(this@MainActivity)?.toString() ?: ""

        @JavascriptInterface
        fun enqueueRelayEvent(eventJson: String): Boolean {
            if (eventJson.length > 256_000) return false
            return try {
                val event = JSONObject(eventJson)
                val operationId = event.optString("operation_id")
                if (operationId.isBlank() || event.optString("store_id").isBlank() ||
                    event.optString("event_type").isBlank()) return false
                synchronized(RelaySyncWorker.QUEUE_LOCK) {
                    val prefs = getSharedPreferences(RelaySyncWorker.PREFS, MODE_PRIVATE)
                    val queue = org.json.JSONArray(prefs.getString(RelaySyncWorker.KEY_QUEUE, "[]"))
                    for (index in 0 until queue.length()) {
                        val existing = queue.optJSONObject(index) ?: continue
                        if (existing.optString("operation_id") == operationId) {
                            return existing.toString() == event.toString()
                        }
                    }
                    if (queue.length() >= 1000) return false
                    queue.put(event)
                    val saved = prefs.edit().putString(RelaySyncWorker.KEY_QUEUE, queue.toString()).commit()
                    if (saved) scheduleRelaySync(true)
                    saved
                }
            } catch (_: Exception) { false }
        }

        @JavascriptInterface
        fun saveRelayCursor(storeId: String, sequence: Long) {
            if (storeId.isBlank() || sequence < 0) return
            val prefs = getSharedPreferences(RelaySyncWorker.PREFS, MODE_PRIVATE)
            val existingStore = prefs.getString(RelaySyncWorker.KEY_STORE_ID, "").orEmpty()
            if (existingStore.isNotBlank() && existingStore != storeId) return
            val current = prefs.getLong(RelaySyncWorker.KEY_CURSOR, 0L)
            if (sequence > current || !prefs.getBoolean(RelaySyncWorker.KEY_BOOTSTRAP_READY, false)) prefs.edit().putLong(RelaySyncWorker.KEY_CURSOR, maxOf(sequence, current)).putBoolean(RelaySyncWorker.KEY_BOOTSTRAP_READY, true).commit()
        }

        @JavascriptInterface
        fun takeRelayInbox(): String {
            val prefs = getSharedPreferences(RelaySyncWorker.PREFS, MODE_PRIVATE)
            synchronized(RelaySyncWorker.QUEUE_LOCK) {
                val events = prefs.getString(RelaySyncWorker.KEY_INBOX, "[]") ?: "[]"
                val cursor = prefs.getLong(RelaySyncWorker.KEY_CURSOR, 0L)
                val storeId = prefs.getString(RelaySyncWorker.KEY_STORE_ID, "").orEmpty()
                return JSONObject().put("events", org.json.JSONArray(events))
                    .put("sequence", cursor).put("storeId", storeId).put("ready", prefs.getBoolean(RelaySyncWorker.KEY_BOOTSTRAP_READY, false)).toString()
            }
        }

        @JavascriptInterface
        fun acknowledgeRelayInbox(sequence: Long) {
            if (sequence < 0) return
            synchronized(RelaySyncWorker.QUEUE_LOCK) {
                val prefs = getSharedPreferences(RelaySyncWorker.PREFS, MODE_PRIVATE)
                val current = try { org.json.JSONArray(prefs.getString(RelaySyncWorker.KEY_INBOX, "[]")) } catch (_: Exception) { org.json.JSONArray() }
                val remaining = org.json.JSONArray()
                for (index in 0 until current.length()) {
                    val event = current.optJSONObject(index) ?: continue
                    if (event.optLong("sequence", Long.MAX_VALUE) > sequence) remaining.put(event)
                }
                prefs.edit().putString(RelaySyncWorker.KEY_INBOX, remaining.toString()).commit()
            }
        }

        @JavascriptInterface
        fun takeRelayAcknowledgements(): String {
            val prefs = getSharedPreferences(RelaySyncWorker.PREFS, MODE_PRIVATE)
            synchronized(RelaySyncWorker.QUEUE_LOCK) {
                val value = prefs.getString(RelaySyncWorker.KEY_ACKS, "[]") ?: "[]"
                prefs.edit().putString(RelaySyncWorker.KEY_ACKS, "[]").commit()
                return value
            }
        }

        @JavascriptInterface
        fun acknowledgeRelayEvent(operationId: String) {
            if (operationId.isBlank()) return
            synchronized(RelaySyncWorker.QUEUE_LOCK) {
                val prefs = getSharedPreferences(RelaySyncWorker.PREFS, MODE_PRIVATE)
                val queue = try { org.json.JSONArray(prefs.getString(RelaySyncWorker.KEY_QUEUE, "[]")) } catch (_: Exception) { org.json.JSONArray() }
                val remaining = org.json.JSONArray()
                for (index in 0 until queue.length()) {
                    val event = queue.optJSONObject(index) ?: continue
                    if (event.optString("operation_id") != operationId) remaining.put(event)
                }
                prefs.edit().putString(RelaySyncWorker.KEY_QUEUE, remaining.toString()).commit()
            }
        }


        @JavascriptInterface
        fun getFcmToken() {
            try {
                com.google.firebase.messaging.FirebaseMessaging.getInstance().token
                    .addOnSuccessListener { value ->
                        getSharedPreferences("bazaar_fcm", MODE_PRIVATE).edit().putString("fcm_token", value).apply()
                        runOnUiThread { if (::webView.isInitialized) webView.evaluateJavascript("window.__bazaarFcmToken && window.__bazaarFcmToken(" + JSONObject.quote(value) + ");", null) }
                    }
            } catch (_: Exception) { }
        }

        @JavascriptInterface
        fun discoverComputer(): String {
            return discoverComputer()?.also { apiUrl = it } ?: ""
        }

        @JavascriptInterface
        fun saveCloudApi(value: String) {
            val normalized = normalizeBase(value)
            if (normalized.isBlank()) return
            val api = if (normalized.endsWith("/api")) normalized else "$normalized/api"
            getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                .putString(CLOUD_API_URL_KEY, api)
                .apply()
        }

        @JavascriptInterface
        fun getConnectionMode(): String {
            return getSharedPreferences(PREFS, MODE_PRIVATE)
                .getString(CONNECTION_MODE_KEY, "") ?: ""
        }

        @JavascriptInterface
        fun setConnectionMode(mode: String) {
            val allowed = setOf("auto", "local", "wifi", "cloud")
            if (mode !in allowed) return
            getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                .putString(CONNECTION_MODE_KEY, mode)
                .apply()
        }

        @JavascriptInterface
        fun getLocalConnectionLabel(): String = localConnectionLabel()

        @JavascriptInterface
        fun getCloudApi(): String {
            return getSharedPreferences(PREFS, MODE_PRIVATE)
                .getString(CLOUD_API_URL_KEY, "")?.trimEnd('/') ?: ""
        }

        @JavascriptInterface
        fun requestNotificationPermission() {
            runOnUiThread {
                ensureNotificationChannel()
                this@MainActivity.requestNotificationPermission()
            }
        }

        @JavascriptInterface
        fun showNotification(title: String, message: String) {
            runOnUiThread {
                showNativeNotification(title, message)
            }
        }

        @JavascriptInterface
        fun saveFile(fileName: String, mimeType: String, base64Data: String): Boolean {
            return try {
                if (base64Data.length > 28_000_000) return false
                val bytes = Base64.decode(base64Data, Base64.DEFAULT)
                if (bytes.size > 20 * 1024 * 1024) return false
                val safeName = fileName.substringAfterLast('/').substringAfterLast('\\')
                    .replace(Regex("[^\\p{L}\\p{N}._ -]"), "_")
                    .ifBlank { "export.csv" }
                val requestedMime = mimeType.substringBefore(';').trim()
                val safeMime = requestedMime.takeIf { it.matches(Regex("[A-Za-z0-9.+-]+/[A-Za-z0-9.+-]+")) } ?: "application/octet-stream"
                runOnUiThread {
                    pendingExportBytes = bytes
                    try {
                        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                            addCategory(Intent.CATEGORY_OPENABLE)
                            type = safeMime
                            putExtra(Intent.EXTRA_TITLE, safeName)
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
                        }
                        startActivityForResult(intent, SAVE_EXPORT_REQUEST)
                    } catch (error: Exception) {
                        pendingExportBytes = null
                        notifyWebFileAction("__nativeFileSaved", false, error.message ?: "تعذر فتح نافذة الحفظ")
                    }
                }
                true
            } catch (_: Exception) {
                false
            }
        }

        @JavascriptInterface
        fun printHtmlAsPdf(fileName: String, html: String): Boolean {
            if (html.length > 2_000_000) return false
            val safeJobName = fileName.substringAfterLast('/').substringAfterLast('\\')
                .replace(Regex("[^\\p{L}\\p{N}._ -]"), "_")
                .substringBeforeLast('.')
                .take(80)
                .ifBlank { "Bazaar Report" }
            runOnUiThread {
                try {
                    val previousJob = activePdfPrintJob
                    if (previousJob != null && !previousJob.isCompleted && !previousJob.isCancelled && !previousJob.isFailed) {
                        notifyWebFileAction("__nativePdfReady", false, "هناك عملية PDF مفتوحة بالفعل. أكملها أو ألغها أولاً.")
                        return@runOnUiThread
                    }
                    activePdfPrintWebView?.apply {
                        stopLoading()
                        destroy()
                    }
                    activePdfPrintWebView = null
                    activePdfPrintJob = null

                    val printView = WebView(this@MainActivity)
                    activePdfPrintWebView = printView
                    printView.settings.javaScriptEnabled = false
                    printView.settings.domStorageEnabled = false
                    printView.settings.allowFileAccess = false
                    printView.settings.allowContentAccess = false
                    printView.webViewClient = object : WebViewClient() {
                        override fun onPageFinished(view: WebView, url: String) {
                            try {
                                val printManager = getSystemService(Context.PRINT_SERVICE) as PrintManager
                                val adapter = view.createPrintDocumentAdapter(safeJobName)
                                val attributes = PrintAttributes.Builder()
                                    .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
                                    .setResolution(PrintAttributes.Resolution("bazaar_pdf_300", "300 dpi", 300, 300))
                                    .setMinMargins(PrintAttributes.Margins(250, 250, 250, 250))
                                    .build()
                                activePdfPrintJob = printManager.print(safeJobName, adapter, attributes)
                                notifyWebFileAction("__nativePdfReady", true, "اختر «Save as PDF / حفظ كملف PDF» من قائمة الطباعة، ثم حدد مجلد الحفظ.")
                            } catch (error: Exception) {
                                notifyWebFileAction("__nativePdfReady", false, error.message ?: "تعذر فتح حفظ PDF")
                            }
                        }
                    }
                    printView.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null)
                } catch (error: Exception) {
                    notifyWebFileAction("__nativePdfReady", false, error.message ?: "تعذر تجهيز ملف PDF")
                }
            }
            return true
        }

        @JavascriptInterface
        fun shareFile(fileName: String, mimeType: String, base64Data: String): Boolean {
            return try {
                if (base64Data.length > 28_000_000) return false
                val bytes = Base64.decode(base64Data, Base64.DEFAULT)
                if (bytes.size > 20 * 1024 * 1024) return false
                val safeName = fileName.substringAfterLast('/').substringAfterLast('\\')
                    .replace(Regex("[^\\p{L}\\p{N}._ -]"), "_")
                    .ifBlank { "export.csv" }
                val requestedMime = mimeType.substringBefore(';').trim()
                val safeMime = requestedMime.takeIf { it.matches(Regex("[A-Za-z0-9.+-]+/[A-Za-z0-9.+-]+")) } ?: "application/octet-stream"
                runOnUiThread {
                    try {
                        val directory = File(cacheDir, "shared_exports").apply { mkdirs() }
                        directory.listFiles()?.filter { System.currentTimeMillis() - it.lastModified() > 24L * 60 * 60 * 1000 }?.forEach { it.delete() }
                        val file = File(directory, safeName)
                        file.writeBytes(bytes)
                        val uri = FileProvider.getUriForFile(this@MainActivity, "$packageName.fileprovider", file)
                        val sendIntent = Intent(Intent.ACTION_SEND).apply {
                            type = safeMime
                            putExtra(Intent.EXTRA_STREAM, uri)
                            putExtra(Intent.EXTRA_SUBJECT, safeName)
                            clipData = android.content.ClipData.newUri(contentResolver, safeName, uri)
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }
                        startActivity(Intent.createChooser(sendIntent, "مشاركة الملف"))
                        notifyWebFileAction("__nativeFileShared", true, "تم فتح قائمة مشاركة الملف")
                    } catch (error: Exception) {
                        notifyWebFileAction("__nativeFileShared", false, error.message ?: "تعذرت مشاركة الملف")
                    }
                }
                true
            } catch (_: Exception) {
                false
            }
        }

        @JavascriptInterface
        fun logout() {
            getSharedPreferences("auth", MODE_PRIVATE).edit().remove("token").apply()
            runOnUiThread { showLogin() }
        }

        @JavascriptInterface
        fun openBarcodeScanner(): Boolean {
            runOnUiThread {
                if (ContextCompat.checkSelfPermission(
                        this@MainActivity,
                        Manifest.permission.CAMERA
                    ) == PackageManager.PERMISSION_GRANTED
                ) {
                    nativeBarcodeScanner?.close()
                    nativeBarcodeScanner = NativeBarcodeScanner(
                        this@MainActivity,
                        this@MainActivity
                    ) { value ->
                        val escaped = JSONObject.quote(value)
                        if (::webView.isInitialized) {
                            webView.evaluateJavascript(
                                "window.__nativeBarcodeResult && window.__nativeBarcodeResult($escaped);",
                                null
                            )
                        }
                    }.also { it.show() }
                } else {
                    ActivityCompat.requestPermissions(
                        this@MainActivity,
                        arrayOf(Manifest.permission.CAMERA),
                        CAMERA_PERMISSION_REQUEST
                    )
                }
            }
            return true
        }
    }

    private fun handleWebViewCameraRequest(request: PermissionRequest) {
        if (!request.resources.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)) {
            request.deny()
            return
        }

        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            request.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE))
            return
        }

        pendingCameraRequest?.deny()
        pendingCameraRequest = request
        ActivityCompat.requestPermissions(
            this,
            arrayOf(Manifest.permission.CAMERA),
            CAMERA_PERMISSION_REQUEST
        )
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == NOTIFICATION_PERMISSION_REQUEST) {
            if (grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                pendingNativeNotification?.let { (title, message) ->
                    pendingNativeNotification = null
                    showNativeNotification(title, message)
                }
            } else {
                pendingNativeNotification = null
            }
            return
        }
        if (requestCode != CAMERA_PERMISSION_REQUEST) return

        val request = pendingCameraRequest
        pendingCameraRequest = null
        if (request == null) return

        if (grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
            request.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE))
        } else {
            request.deny()
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun notifyWebFileAction(callbackName: String, success: Boolean, message: String) {
        if (!::webView.isInitialized) return
        val escaped = JSONObject.quote(message)
        runOnUiThread {
            if (::webView.isInitialized) {
                webView.evaluateJavascript("window.$callbackName && window.$callbackName($success, $escaped);", null)
            }
        }
    }

    private fun openWebView() {
        webView = WebView(this)
        webView.settings.javaScriptEnabled = true
        webView.settings.domStorageEnabled = true
        // The local Bazaar API intentionally uses HTTP on the LAN (for example
        // http://10.x.x.x:8787), while the bundled WebView page is served from
        // https://appassets.androidplatform.net. Chromium otherwise blocks these
        // local API requests as Mixed Content. Android native discovery already
        // establishes the local endpoint, so allow mixed content inside this
        // dedicated app WebView; external/cloud endpoints should still use HTTPS.
        webView.settings.mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
        // The UI is served through WebViewAssetLoader; direct file:// access is
        // unnecessary and is disabled to reduce the impact of content injection.
        webView.settings.allowFileAccess = false
        webView.settings.allowContentAccess = true
        webView.addJavascriptInterface(AndroidAuthBridge(), "AndroidAuth")
        webView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                runOnUiThread { handleWebViewCameraRequest(request) }
            }

            // Open Android's document picker for HTML file inputs in the WebView.
            override fun onShowFileChooser(
                view: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                if (filePathCallback == null) return false

                // Complete any previous request before starting a new one.
                fileChooserCallback?.onReceiveValue(null)
                fileChooserCallback = filePathCallback

                return try {
                    val pickerIntent = fileChooserParams?.createIntent()
                        ?: Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                            addCategory(Intent.CATEGORY_OPENABLE)
                            type = "*/*"
                        }

                    startActivityForResult(
                        pickerIntent,
                        FILE_CHOOSER_REQUEST
                    )
                    true
                } catch (error: Exception) {
                    fileChooserCallback?.onReceiveValue(null)
                    fileChooserCallback = null
                    false
                }
            }
        }
        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this@MainActivity))
            .build()
        webView.webViewClient = object : WebViewClient() {
            private fun isTrustedAppAsset(uri: Uri): Boolean =
                uri.scheme.equals("https", ignoreCase = true) &&
                    uri.host.equals("appassets.androidplatform.net", ignoreCase = true) &&
                    (uri.path ?: "").startsWith("/assets/")

            private fun openExternalHttpUrl(rawUrl: String?) {
                if (rawUrl.isNullOrBlank()) return
                val uri = try { Uri.parse(rawUrl) } catch (_: Exception) { return }
                // Never forward javascript:, file:, intent:, or custom schemes.
                if (!uri.scheme.equals("https", true) && !uri.scheme.equals("http", true)) return
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, uri))
                } catch (_: Exception) {
                    // No browser is installed or the URL cannot be handled.
                }
            }

            override fun shouldOverrideUrlLoading(
                view: WebView?,
                request: android.webkit.WebResourceRequest?
            ): Boolean {
                val uri = request?.url ?: return true
                if (isTrustedAppAsset(uri)) return false
                if (request.isForMainFrame) openExternalHttpUrl(uri.toString())
                // Block all untrusted subframes and keep external top-level links
                // outside the WebView, where AndroidAuth is not exposed.
                return true
            }

            @Suppress("DEPRECATION")
            override fun shouldOverrideUrlLoading(view: WebView?, url: String?): Boolean {
                val uri = try { Uri.parse(url ?: return true) } catch (_: Exception) { return true }
                if (isTrustedAppAsset(uri)) return false
                openExternalHttpUrl(uri.toString())
                return true
            }

            override fun shouldInterceptRequest(view: WebView?, url: String?): android.webkit.WebResourceResponse? {
                return url?.let { assetLoader.shouldInterceptRequest(Uri.parse(it)) }
            }
            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)

                // Keep WebView connection storage synchronized with native mode.
                val prefs = getSharedPreferences(PREFS, MODE_PRIVATE)
                val mode = prefs.getString(CONNECTION_MODE_KEY, "") ?: ""
                val base = apiUrl.trimEnd('/')
                if (base.isNotEmpty()) {
                    val apiBase = if (base.endsWith("/api")) base else "$base/api"
                    val escaped = JSONObject.quote(apiBase)
                    val script = if (mode == "cloud") {
                        "localStorage.setItem('bazaar_cloud_api_url', $escaped);" +
                            "localStorage.setItem('bazaar_connection_mode', 'cloud');"
                    } else {
                        "localStorage.setItem('bazaar_local_api_url', $escaped);" +
                            "localStorage.setItem('bazaar_wifi_api_url', $escaped);" +
                            "localStorage.setItem('bazaar_connection_mode', 'auto');"
                    }
                    view?.evaluateJavascript(script, null)
                }

                // The barcode scanner runs inside the WebView. Ask Chromium/WebView
                // for the rear camera with continuous autofocus, then apply the
                // focus mode directly to the camera track when the device exposes it.
                // This fixes the common case where the barcode is visible but blurry.
                view?.evaluateJavascript(
                    """
                    (function () {
                        try {
                            if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
                            if (navigator.mediaDevices.__bazaarCameraFocusPatched) return;

                            const originalGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);

                            navigator.mediaDevices.getUserMedia = async function (constraints) {
                                let requested = constraints || {};

                                if (requested.video) {
                                    requested = Object.assign({}, requested);
                                    let video = requested.video === true ? {} : Object.assign({}, requested.video);

                                    if (!video.facingMode) {
                                        video.facingMode = { ideal: "environment" };
                                    }

                                    // Prefer a high enough resolution for barcode OCR/decoding.
                                    if (!video.width) video.width = { ideal: 1920 };
                                    if (!video.height) video.height = { ideal: 1080 };

                                    requested.video = video;
                                }

                                let stream;
                                try {
                                    stream = await originalGetUserMedia(requested);
                                } catch (firstError) {
                                    // Some WebView/camera combinations reject focusMode
                                    // in the initial constraints. Retry without it.
                                    if (requested.video && requested.video.advanced) {
                                        const retry = Object.assign({}, requested);
                                        retry.video = Object.assign({}, requested.video);
                                        delete retry.video.advanced;
                                        stream = await originalGetUserMedia(retry);
                                    } else {
                                        throw firstError;
                                    }
                                }

                                try {
                                    for (const track of stream.getVideoTracks()) {
                                        const capabilities = track.getCapabilities ? track.getCapabilities() : {};
                                        if (capabilities.focusMode && capabilities.focusMode.includes("continuous")) {
                                            try {
                                                await track.applyConstraints({
                                                    advanced: [{ focusMode: "continuous" }]
                                                });
                                            } catch (_) {}
                                        }
                                    }
                                } catch (_) {}

                                return stream;
                            };

                            navigator.mediaDevices.__bazaarCameraFocusPatched = true;
                        } catch (_) {}
                    })();
                    """.trimIndent(),
                    null
                )
            }
        }
        val content = FrameLayout(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(android.graphics.Color.WHITE)
            addView(
                webView,
                FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT,
                    FrameLayout.LayoutParams.MATCH_PARENT
                )
            )
        }

        // Keep the WebView away from the status bar at the top and the
        // gesture/navigation area at the bottom. This fixes the buttons
        // being hidden underneath the phone system UI across the whole app.
        applySystemBarInsets(content)
        setContentView(content)
        webView.loadUrl("https://appassets.androidplatform.net/assets/mobile/index.html")
    }

    private fun applySystemBarInsets(view: View) {
        ViewCompat.setOnApplyWindowInsetsListener(view) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            // Keep the HTML application below the Android status bar.
            // The previous mobile build intentionally used a zero top inset,
            // which allowed the HTML top toolbar to slide underneath the
            // phone's notification/status area. Consume the top inset here so
            // the toolbar always starts below the system UI.
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        ViewCompat.requestApplyInsets(view)
    }

    override fun onDestroy() {
        nativeBarcodeScanner?.close()
        nativeBarcodeScanner = null
        pendingCameraRequest?.deny()
        pendingCameraRequest = null
        activePdfPrintWebView?.apply {
            stopLoading()
            destroy()
        }
        activePdfPrintWebView = null
        if (::webView.isInitialized) {
            webView.webChromeClient = null
            webView.stopLoading()
            webView.destroy()
        }
        super.onDestroy()
    }
}
