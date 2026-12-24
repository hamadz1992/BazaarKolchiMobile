package com.belma3qoul.pos

import android.annotation.SuppressLint
import android.Manifest
import android.content.Context
import android.content.BroadcastReceiver
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.Build
import android.os.StatFs
import android.app.ActivityManager
import android.app.KeyguardManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.print.PrintManager
import android.print.PrintAttributes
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
import android.util.Log
import androidx.core.content.FileProvider
import java.io.File
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import androidx.webkit.WebViewAssetLoader
import android.widget.*
import androidx.appcompat.app.AppCompatActivity
import com.google.firebase.crashlytics.FirebaseCrashlytics
import androidx.activity.OnBackPressedCallback
import androidx.core.app.ActivityCompat
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import org.json.JSONObject
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.MultiFormatWriter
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

class MainActivity : AppCompatActivity() {
    private val deviceReauthReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            runOnUiThread {
                val prefs = getSharedPreferences(RelaySyncWorker.PREFS, MODE_PRIVATE)
                // Ignore worker notifications during QR redemption; they may describe
                // the credential snapshot that this pairing operation is replacing.
                if (RelaySyncWorker.isPairingInProgress(this@MainActivity)) return@runOnUiThread
                if (!prefs.getBoolean(RelaySyncWorker.KEY_DEVICE_REAUTH_REQUIRED, false)) return@runOnUiThread

                // Broadcast delivery may lag behind a successful QR save. Do not tear
                // down the new session if the installation ID now matches its credentials.
                val enrolledDeviceId = prefs.getString(RelaySyncWorker.KEY_DEVICE_ID, "").orEmpty()
                val credentialDeviceId = RelayCredentialStore.read(this@MainActivity)
                    ?.optString("deviceId").orEmpty()
                if (enrolledDeviceId.isNotBlank() && enrolledDeviceId == credentialDeviceId) {
                    prefs.edit().remove(RelaySyncWorker.KEY_DEVICE_REAUTH_REQUIRED).commit()
                    return@runOnUiThread
                }
                showLogin()
            }
        }
    }


    private val trustedOfflineCryptoOrigin = AtomicBoolean(false)
    private var apiUrl = ""
    private var discoveryLock = Any()
    private lateinit var webView: WebView
    private var webViewRetired = false
    private var pendingCameraRequest: PermissionRequest? = null
    private var fileChooserCallback: ValueCallback<Array<Uri>>? = null
    private var nativeBarcodeScanner: NativeBarcodeScanner? = null
    private var pendingNativeNotification: Pair<String, String>? = null
    private var pendingExportBytes: ByteArray? = null

    companion object {
        private const val PREFS = "connection"
        private const val API_URL_KEY = "api_url"
        private const val CLOUD_API_URL_KEY = "cloud_api_url"
        private const val CLOUD_RELAY_URL = "https://sfkexloenuyjkofkrktl.supabase.co/functions/v1/payzina-sync-relay"
        private const val CONNECTION_MODE_KEY = "connection_mode"
        private const val API_PORT = 8787
        private const val DISCOVERY_PORT = 8788
        private const val CAMERA_PERMISSION_REQUEST = 4101
        private const val FILE_CHOOSER_REQUEST = 4103
        private const val SAVE_EXPORT_REQUEST = 4104
        private const val NOTIFICATION_PERMISSION_REQUEST = 4102
        private const val LOCAL_UNLOCK_REQUEST = 4105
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

        if (requestCode == LOCAL_UNLOCK_REQUEST) {
            if (resultCode == RESULT_OK) resumeLockedSession()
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

        // Remove bearer tokens left by pre-Keystore app versions on every launch.
        getSharedPreferences("auth", MODE_PRIVATE).edit().remove("token").apply()

        // Android 15+ enforces edge-to-edge for apps targeting SDK 35+.
        // Draw behind the system bars, then apply their insets to each native root.
        WindowCompat.setDecorFitsSystemWindows(window, false)
        window.statusBarColor = android.graphics.Color.TRANSPARENT
        WindowInsetsControllerCompat(window, window.decorView).isAppearanceLightStatusBars = true
        // Create the FCM sales channel before Android receives background messages.
        ensureNotificationChannel()
        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(deviceReauthReceiver, IntentFilter(RelaySyncWorker.ACTION_DEVICE_REAUTH_REQUIRED), Context.RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("DEPRECATION")
            registerReceiver(deviceReauthReceiver, IntentFilter(RelaySyncWorker.ACTION_DEVICE_REAUTH_REQUIRED))
        }
        val prefs = getSharedPreferences(PREFS, MODE_PRIVATE)
        // Android now has one supported transport: Supabase Cloud.
        // Clear legacy LAN/tunnel endpoints so older settings cannot re-enable them.
        prefs.edit().putString(CONNECTION_MODE_KEY, "cloud")
            .remove(API_URL_KEY).remove(CLOUD_API_URL_KEY).apply()
        apiUrl = CLOUD_RELAY_URL
        // Reuse the device-bound encrypted session on app restart. This lets a
        // previously authenticated user open the locally cached app while
        // offline; cloud sync/credential refresh can resume when connectivity
        // returns. Explicit logout and server-side device revocation still
        // clear the credential and require the normal online login flow.
        // The re-approval flag is stored with relay-worker state, not connection settings.
        val relayPrefs = getSharedPreferences(RelaySyncWorker.PREFS, MODE_PRIVATE)
        // Expire a pairing marker left behind by process death before deciding the login state.
        RelaySyncWorker.isPairingInProgress(this)
        val requiresDeviceReauth = relayPrefs.getBoolean(RelaySyncWorker.KEY_DEVICE_REAUTH_REQUIRED, false)
        val appLocked = relayPrefs.getBoolean(RelaySyncWorker.KEY_APP_LOCKED, false)
        val locallyLoggedOut = relayPrefs.getBoolean(RelaySyncWorker.KEY_LOCAL_LOGGED_OUT, false)
        if (!requiresDeviceReauth && !appLocked && !locallyLoggedOut && RelayCredentialStore.read(this) != null) {
            scheduleRelaySync()
            // Drain any durable outbox entries left pending before the app was closed.
            scheduleRelaySync(true)
            openWebView()
        } else {
            showLogin()
        }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (!::webView.isInitialized || webViewRetired) {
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
            manager.enqueueUniqueWork("bazaar-relay-sync-now", ExistingWorkPolicy.APPEND_OR_REPLACE, request)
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

    // Cloud discovery is handled by the JavaScript Supabase fallback.
    private fun discoverCloudApi(): String? = null

    private fun discoverComputer(): String? {
        synchronized(discoveryLock) {
            // This function is LOCAL-ONLY. Cloud discovery is kept separate and is
            // handled by the JS AUTO fallback. A saved Cloud mode can never block LAN.

            // Prefer a previously saved local endpoint when it is reachable.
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

    /** Minimal non-secret device metadata used for owner-visible audit notifications. */
    private fun deviceAuditInfo(): JSONObject = JSONObject()
        .put("manufacturer", Build.MANUFACTURER.take(80))
        .put("model", Build.MODEL.take(100))
        .put("androidVersion", Build.VERSION.RELEASE.take(40))
        .put("androidSdk", Build.VERSION.SDK_INT)
        .put("architecture", Build.SUPPORTED_ABIS.firstOrNull().orEmpty().take(40))
        .put("buildFingerprint", Build.FINGERPRINT.take(240))

    /** Saves a cloud session (password login or QR pairing). Returns "" on success, otherwise a user message. */
    private fun persistLoginSession(
        data: JSONObject,
        successToken: String,
        deviceId: String,
        relayPrefs: android.content.SharedPreferences,
        storeKey: String
    ): String {
        val refreshToken = data.optString("refreshToken")
        val expiresAt = data.optString("expiresAt")
        val storeId = data.optString("storeId")
        val relayUrl = data.optString("relayUrl", CLOUD_RELAY_URL)
        val userId = data.optJSONObject("user")?.optString("id").orEmpty()
        val previousCredentials = RelayCredentialStore.read(this@MainActivity)
        val previousStoreId = relayPrefs.getString(RelaySyncWorker.KEY_STORE_ID, "").orEmpty()
        val previousUserId = relayPrefs.getString(RelaySyncWorker.KEY_USER_ID, "").orEmpty().ifBlank {
            previousCredentials?.optString("userId").orEmpty()
        }
        val identityChanged = (previousStoreId.isNotBlank() && previousStoreId != storeId) ||
            (previousUserId.isNotBlank() && previousUserId != userId)
        if (successToken.isBlank() || refreshToken.isBlank() || expiresAt.isBlank() || storeId.isBlank() || userId.isBlank() ||
            !RelayCredentialStore.save(this@MainActivity, successToken, relayUrl, expiresAt, refreshToken, storeId, deviceId, userId)) {
            return "تم التحقق من الحساب لكن تعذر حفظ جلسة الهاتف الآمنة."
        } else {
            val editor = relayPrefs.edit()
                .putString(RelaySyncWorker.KEY_STORE_ID, storeId)
                .putString(RelaySyncWorker.KEY_DEVICE_ID, deviceId)
                .putString(RelaySyncWorker.KEY_USER_ID, userId)
                .remove(RelaySyncWorker.KEY_DEVICE_REAUTH_REQUIRED)
                .remove(RelaySyncWorker.KEY_APP_LOCKED)
                .remove(RelaySyncWorker.KEY_LOCAL_LOGGED_OUT)
            if (identityChanged) {
                // Keep the durable outbox: each event retains its original store/user
                // and the worker will quarantine mismatched events instead of sending them.
                editor.putLong(RelaySyncWorker.KEY_CURSOR, 0L)
                    .remove(RelaySyncWorker.KEY_INBOX)
                    .putBoolean(RelaySyncWorker.KEY_BOOTSTRAP_READY, false)
            }
            if (!editor.commit()) {
                RelayCredentialStore.logoutLocally(this@MainActivity)
                return "تعذر تثبيت هوية المحل الجديدة بأمان؛ لم يتم فتح التطبيق."
            } else {
                getSharedPreferences("cloud_store_identity", MODE_PRIVATE).edit().putString("store_name", storeKey).apply()
                getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                    .putString(CONNECTION_MODE_KEY, "cloud")
                    .remove(API_URL_KEY)
                    .remove(CLOUD_API_URL_KEY)
                    .commit()
                apiUrl = CLOUD_RELAY_URL
            }
        }
        return ""
    }

    private var pairCodeHandler: ((String) -> Unit)? = null
    private var pendingPairScan = false

    private fun startPairScan() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            pendingPairScan = true
            ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.CAMERA), CAMERA_PERMISSION_REQUEST)
            return
        }
        nativeBarcodeScanner?.close()
        nativeBarcodeScanner = NativeBarcodeScanner(this, this, true) { value ->
            val code = Regex("^bazaarpair:(\\d{8})$").find(value.trim())?.groupValues?.get(1)
            if (code != null) pairCodeHandler?.invoke(code)
            else Toast.makeText(this, "هذا ليس رمز ربط من برنامج بازار.", Toast.LENGTH_LONG).show()
        }.also { it.show() }
    }

    private fun askPairCodeManually() {
        val input = EditText(this).apply {
            inputType = android.text.InputType.TYPE_CLASS_NUMBER
            filters = arrayOf(android.text.InputFilter.LengthFilter(9))
            hint = "00000000"
            textSize = 22f
            gravity = android.view.Gravity.CENTER
            layoutDirection = View.LAYOUT_DIRECTION_LTR
        }
        androidx.appcompat.app.AlertDialog.Builder(this)
            .setTitle("رمز الربط")
            .setMessage("أدخل الرمز المكوّن من 8 أرقام الظاهر في برنامج الكمبيوتر.")
            .setView(input)
            .setPositiveButton("ربط") { _, _ ->
                val digits = input.text.toString().filter { it.isDigit() }
                if (digits.length == 8) pairCodeHandler?.invoke(digits)
                else Toast.makeText(this, "الرمز يتكوّن من 8 أرقام.", Toast.LENGTH_LONG).show()
            }
            .setNegativeButton("إلغاء", null)
            .show()
    }

    private fun showLogin() {
        // Retire the previous WebView without touching its IndexedDB cache.
        if (::webView.isInitialized && !webViewRetired) {
            webViewRetired = true
            val retired = webView
            retired.evaluateJavascript("localStorage.removeItem('bazaar_api_token');localStorage.removeItem('bazaar_current_user');") {
                (retired.parent as? android.view.ViewGroup)?.removeView(retired)
                retired.destroy()
            }
        }
        setContentView(R.layout.login_screen)
        val status = findViewById<TextView>(R.id.login_status)
        val pairScan = findViewById<com.google.android.material.button.MaterialButton>(R.id.pair_scan_button)
        val pairManual = findViewById<TextView>(R.id.pair_manual_link)
        val resumeButton = findViewById<com.google.android.material.button.MaterialButton>(R.id.resume_device_button)
        val relayPrefs = getSharedPreferences(RelaySyncWorker.PREFS, MODE_PRIVATE)
        val requiresDeviceReauth = relayPrefs.getBoolean(RelaySyncWorker.KEY_DEVICE_REAUTH_REQUIRED, false)
        val appLocked = relayPrefs.getBoolean(RelaySyncWorker.KEY_APP_LOCKED, false)
        val locallyLoggedOut = relayPrefs.getBoolean(RelaySyncWorker.KEY_LOCAL_LOGGED_OUT, false)
        val canResume = (appLocked || locallyLoggedOut) && !requiresDeviceReauth && RelayCredentialStore.read(this) != null
        resumeButton.visibility = if (canResume) View.VISIBLE else View.GONE

        fun showStatus(message: String, isError: Boolean = true) {
            status.text = message
            status.visibility = if (message.isBlank()) View.GONE else View.VISIBLE
            status.setTextColor(ContextCompat.getColor(this, if (isError) android.R.color.holo_red_dark else android.R.color.holo_green_dark))
        }

        resumeButton.setOnClickListener {
            val keyguard = getSystemService(KEYGUARD_SERVICE) as KeyguardManager
            if (!keyguard.isDeviceSecure) {
                showStatus("فعّل قفل شاشة الهاتف برقم سري أو نمط أو كلمة مرور أولاً، ثم أعد المحاولة.")
                return@setOnClickListener
            }
            val confirmation = keyguard.createConfirmDeviceCredentialIntent(
                "فتح PayZina",
                "أكّد هوية صاحب الهاتف للعودة إلى الجلسة المحفوظة."
            )
            if (confirmation == null) {
                showStatus("تعذر فتح شاشة التحقق المحلية. يمكنك المحاولة لاحقاً أو استعمال رمز ربط جديد.")
            } else {
                startActivityForResult(confirmation, LOCAL_UNLOCK_REQUEST)
            }
        }

        pairCodeHandler = { code ->
            pairScan.isEnabled = false
            pairManual.isEnabled = false
            // Mark QR redemption before starting background work so overlapping
            // sync workers cannot treat identity enrollment as revocation.
            RelaySyncWorker.beginPairing(this@MainActivity)
            showStatus("جارٍ ربط الهاتف بالمحل...", false)
            Thread {
                var connection: HttpURLConnection? = null
                var successToken = ""
                var errorMessage = ""
                try {
                    val installationIdentity = RelayCredentialStore.ensureSigningIdentity(this@MainActivity)
                    val deviceId = installationIdentity.first
                    val body = JSONObject()
                        .put("action", "redeem_pairing")
                        .put("code", code)
                        .put("deviceId", deviceId)
                        .put("signingPublicKey", installationIdentity.second)
                        .put("appVersion", BuildConfig.VERSION_NAME)
                        .put("deviceInfo", deviceAuditInfo())
                        .toString()
                    connection = (URL(CLOUD_RELAY_URL).openConnection() as HttpURLConnection).apply {
                        requestMethod = "POST"
                        connectTimeout = 12000
                        readTimeout = 20000
                        doOutput = true
                        setRequestProperty("Content-Type", "application/json")
                        setRequestProperty("Accept", "application/json")
                    }
                    connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
                    val statusCode = connection.responseCode
                    val stream = if (statusCode in 200..299) connection.inputStream else connection.errorStream
                    val responseText = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
                    val response = JSONObject(if (responseText.isBlank()) "{}" else responseText)
                    val data = response.optJSONObject("data") ?: JSONObject()
                    if (statusCode !in 200..299 || !response.optBoolean("ok", false)) {
                        errorMessage = response.optString("error", "تعذر ربط الهاتف. أنشئ رمزاً جديداً وحاول مجدداً.")
                    } else {
                        successToken = data.optString("token", data.optString("accessToken"))
                        val persistError = persistLoginSession(data, successToken, deviceId, relayPrefs, data.optString("storeName"))
                        if (persistError.isNotBlank()) {
                            successToken = ""
                            errorMessage = persistError
                        }
                    }
                } catch (error: Exception) {
                    errorMessage = "تعذر الاتصال بخدمة الربط: " + (error.message ?: "خطأ اتصال")
                } finally {
                    connection?.disconnect()
                    RelaySyncWorker.endPairing(this@MainActivity)
                }
                runOnUiThread {
                    pairScan.isEnabled = true
                    pairManual.isEnabled = true
                    if (successToken.isNotBlank()) {
                        relayPrefs.edit().remove(RelaySyncWorker.KEY_APP_LOCKED).remove(RelaySyncWorker.KEY_LOCAL_LOGGED_OUT).commit()
                        getSharedPreferences("auth", MODE_PRIVATE).edit().remove("token").apply()
                        scheduleRelaySync()
                        scheduleRelaySync(true)
                        openWebView()
                    } else {
                        showStatus(errorMessage.ifBlank { "فشل ربط الهاتف." })
                    }
                }
            }.start()
        }
        pairScan.setOnClickListener { startPairScan() }
        pairManual.setOnClickListener { askPairCodeManually() }
    }

    private fun resumeLockedSession() {
        val status = findViewById<TextView>(R.id.login_status)
        val resume = findViewById<com.google.android.material.button.MaterialButton>(R.id.resume_device_button)
        val prefs = getSharedPreferences(RelaySyncWorker.PREFS, MODE_PRIVATE)
        resume.isEnabled = false
        val locallyLoggedOut = prefs.getBoolean(RelaySyncWorker.KEY_LOCAL_LOGGED_OUT, false)
        if (!locallyLoggedOut) {
            val saved = prefs.edit().remove(RelaySyncWorker.KEY_APP_LOCKED).commit()
            resume.isEnabled = true
            if (saved) openWebView() else {
                status.text = "تعذر حفظ حالة فتح الهاتف. أعد المحاولة."
                status.visibility = View.VISIBLE
            }
            return
        }
        status.text = "جارٍ تجديد جلسة هذا الهاتف..."
        status.visibility = View.VISIBLE
        status.setTextColor(ContextCompat.getColor(this, android.R.color.holo_green_dark))
        Thread {
            val refreshed = RelayCredentialStore.refresh(this)
            runOnUiThread {
                resume.isEnabled = true
                if (refreshed != null) {
                    val saved = prefs.edit()
                        .remove(RelaySyncWorker.KEY_LOCAL_LOGGED_OUT)
                        .remove(RelaySyncWorker.KEY_APP_LOCKED)
                        .remove(RelaySyncWorker.KEY_DEVICE_REAUTH_REQUIRED)
                        .commit()
                    if (saved) {
                        scheduleRelaySync()
                        scheduleRelaySync(true)
                        openWebView()
                    } else {
                        status.text = "تعذر حفظ حالة فتح الهاتف. أعد المحاولة."
                        status.setTextColor(ContextCompat.getColor(this, android.R.color.holo_red_dark))
                    }
                } else {
                    status.text = "تعذر تجديد الجلسة. تحقق من الإنترنت. إذا ألغى صاحب المحل اعتماد الهاتف أو انتهت صلاحية الجلسة، اطلب منه إنشاء رمز ربط جديد وإرساله إليك."
                    status.setTextColor(ContextCompat.getColor(this, android.R.color.holo_red_dark))
                }
            }
        }.start()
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
            .setContentTitle(title.ifBlank { "PayZina" })
            .setContentText(message)
            .setStyle(NotificationCompat.BigTextStyle().bigText(message))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)
            .build()
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        manager.notify((System.currentTimeMillis() and 0x7fffffff).toInt(), notification)
    }

    private fun isTrustedOfflineCryptoCall(): Boolean = trustedOfflineCryptoOrigin.get()

    private inner class AndroidAuthBridge {
        @JavascriptInterface
        fun showNativeLogin() {
            runOnUiThread { showLogin() }
        }

        @JavascriptInterface
        fun getToken(): String {
            if (!isTrustedOfflineCryptoCall()) return ""
            val prefs = getSharedPreferences(RelaySyncWorker.PREFS, MODE_PRIVATE)
            if (prefs.getBoolean(RelaySyncWorker.KEY_APP_LOCKED, false) ||
                prefs.getBoolean(RelaySyncWorker.KEY_LOCAL_LOGGED_OUT, false)) return ""
            return RelayCredentialStore.accessToken(this@MainActivity)
        }

        @JavascriptInterface
        fun signRequest(method: String, path: String, body: String): String {
            if (!isTrustedOfflineCryptoCall() || method.length > 12 || path.length > 65_536 || body.length > 1_000_000 ||
                !path.startsWith("/") || path.startsWith("//")) return ""
            val prefs = getSharedPreferences(RelaySyncWorker.PREFS, MODE_PRIVATE)
            if (prefs.getBoolean(RelaySyncWorker.KEY_APP_LOCKED, false) ||
                prefs.getBoolean(RelaySyncWorker.KEY_LOCAL_LOGGED_OUT, false)) return ""
            return RelayCredentialStore.signedRequestHeaders(this@MainActivity, method, path, body)?.toString().orEmpty()
        }

        @JavascriptInterface
        fun recordDiagnosticError(type: String, message: String, section: String, operation: String) {
            try {
                val safeType = type.take(60).replace(Regex("[\\r\\n]"), " ")
                val safeMessage = message.take(500)
                    .replace(Regex("(?i)(password|authorization|access[_-]?token|refresh[_-]?token|api[_-]?key|secret)\\s*[:=]\\s*[^\\s,;]+"), "\\$1=[REDACTED]")
                    .replace(Regex("(?i)Bearer\\s+[A-Za-z0-9._~+/=-]+"), "Bearer [REDACTED]")
                    .replace(Regex("[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}", RegexOption.IGNORE_CASE), "[REDACTED_EMAIL]")
                    .replace(Regex("\\b\\d{8,}\\b"), "[REDACTED_NUMBER]")
                val crashlytics = FirebaseCrashlytics.getInstance()
                crashlytics.setCustomKey("diagnostic_type", safeType)
                crashlytics.setCustomKey("diagnostic_section", section.take(80))
                crashlytics.setCustomKey("diagnostic_operation", operation.take(40))
                crashlytics.recordException(IllegalStateException("[$safeType] $safeMessage"))
            } catch (_: Exception) {
                // Diagnostics must never interrupt POS workflows.
            }
        }

        @JavascriptInterface
        fun getDeviceInfo(): String {
            val memory = try {
                val manager = getSystemService(ACTIVITY_SERVICE) as ActivityManager
                ActivityManager.MemoryInfo().also { manager.getMemoryInfo(it) }.availMem / (1024L * 1024L)
            } catch (_: Exception) { -1L }
            val storage = try {
                StatFs(filesDir.absolutePath).availableBytes / (1024L * 1024L)
            } catch (_: Exception) { -1L }
            val network = try {
                val manager = getSystemService(CONNECTIVITY_SERVICE) as ConnectivityManager
                val active = manager.activeNetwork
                val caps = active?.let { manager.getNetworkCapabilities(it) }
                when {
                    caps == null -> "offline"
                    caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
                    caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
                    caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
                    else -> "online"
                }
            } catch (_: Exception) { "unknown" }
            val packageInfo = try { packageManager.getPackageInfo(packageName, 0) } catch (_: Exception) { null }
            val appVersion = packageInfo?.versionName.orEmpty()
            @Suppress("DEPRECATION")
            val appBuild = packageInfo?.versionCode?.toLong() ?: -1L
            return JSONObject()
                .put("manufacturer", Build.MANUFACTURER)
                .put("model", Build.MODEL)
                .put("androidVersion", Build.VERSION.RELEASE)
                .put("androidSdk", Build.VERSION.SDK_INT)
                .put("architecture", Build.SUPPORTED_ABIS.firstOrNull().orEmpty())
                .put("availableRamMB", memory)
                .put("availableStorageMB", storage)
                .put("network", network)
                .put("nativeAppVersion", appVersion)
                .put("buildCode", appBuild)
                .toString()
        }

        @JavascriptInterface
        fun encryptOfflineRecord(storeName: String, recordId: String, plaintext: String): String {
            if (!isTrustedOfflineCryptoCall() || plaintext.length > 2_000_000) return ""
            return OfflineDataCipher.encrypt(this@MainActivity, storeName, recordId, plaintext).orEmpty()
        }

        @JavascriptInterface
        fun decryptOfflineRecord(storeName: String, recordId: String, ciphertext: String): String {
            if (!isTrustedOfflineCryptoCall() || ciphertext.length > 3_000_000) return ""
            return OfflineDataCipher.decrypt(this@MainActivity, storeName, recordId, ciphertext).orEmpty()
        }

        @JavascriptInterface
        fun clearOfflineDataKey(): Boolean {
            if (!isTrustedOfflineCryptoCall()) return false
            return OfflineDataCipher.deleteKey(this@MainActivity)
        }

        @JavascriptInterface
        fun saveRelayCredentials(token: String, relayUrl: String, expiresAt: String, refreshToken: String, storeId: String, deviceId: String, userId: String) {
            if (!isTrustedOfflineCryptoCall()) return
            if (token.isBlank() || token.length > 8192 || expiresAt.isBlank() || refreshToken.isBlank() || refreshToken.length > 128) return
            if (!RelayCredentialStore.isAllowedRelayUrl(relayUrl)) return
            val credentialSaved = RelayCredentialStore.save(this@MainActivity, token, relayUrl, expiresAt, refreshToken, storeId, deviceId, userId)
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
            if (!isTrustedOfflineCryptoCall()) return ""
            val credentials = RelayCredentialStore.read(this@MainActivity) ?: return ""
            credentials.remove("refreshToken")
            return credentials.toString()
        }

        @JavascriptInterface
        fun runRelaySyncNow() {
            scheduleRelaySync(true)
        }

        @JavascriptInterface
        fun getRelaySyncStatus(): String {
            val prefs = getSharedPreferences(RelaySyncWorker.PREFS, MODE_PRIVATE)
            val queued = try {
                RelaySyncWorker.readProtectedArray(this@MainActivity, prefs, RelaySyncWorker.KEY_QUEUE)?.length() ?: -1
            } catch (_: Exception) { -1 }
            return org.json.JSONObject()
                .put("stage", prefs.getString(RelaySyncWorker.KEY_LAST_STAGE, "not_run"))
                .put("httpStatus", prefs.getInt(RelaySyncWorker.KEY_LAST_HTTP_STATUS, 0))
                .put("detail", prefs.getString(RelaySyncWorker.KEY_LAST_DETAIL, ""))
                .put("at", prefs.getLong(RelaySyncWorker.KEY_LAST_AT, 0L))
                .put("queuedEvents", queued)
                .toString()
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
                    val queue = RelaySyncWorker.readProtectedArray(this@MainActivity, prefs, RelaySyncWorker.KEY_QUEUE) ?: return false
                    for (index in 0 until queue.length()) {
                        val existing = queue.optJSONObject(index) ?: continue
                        if (existing.optString("operation_id") == operationId) {
                            return existing.toString() == event.toString()
                        }
                    }
                    if (queue.length() >= 1000) return false
                    queue.put(event)
                    val encryptedQueue = RelaySyncWorker.protectedArrayValue(this@MainActivity, RelaySyncWorker.KEY_QUEUE, queue) ?: return false
                    val saved = prefs.edit().putString(RelaySyncWorker.KEY_QUEUE, encryptedQueue).commit()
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
        fun saveRelayCursorScope(storeId: String, sequence: Long, scope: String) {
            if (storeId.isBlank() || sequence < 0 || !scope.matches(Regex("^[0-9a-f]{64}$"))) return
            val prefs = getSharedPreferences(RelaySyncWorker.PREFS, MODE_PRIVATE)
            val existingStore = prefs.getString(RelaySyncWorker.KEY_STORE_ID, "").orEmpty()
            if (existingStore.isNotBlank() && existingStore != storeId) return
            synchronized(RelaySyncWorker.QUEUE_LOCK) {
                val previousScope = prefs.getString(RelaySyncWorker.KEY_CURSOR_SCOPE, "").orEmpty()
                val scopeChanged = previousScope != scope
                val current = prefs.getLong(RelaySyncWorker.KEY_CURSOR, 0L)
                val nextCursor = if (scopeChanged) sequence else maxOf(current, sequence)
                val editor = prefs.edit().putLong(RelaySyncWorker.KEY_CURSOR, nextCursor)
                    .putString(RelaySyncWorker.KEY_CURSOR_SCOPE, scope)
                    .putBoolean(RelaySyncWorker.KEY_BOOTSTRAP_READY, true)
                if (scopeChanged) {
                    val emptyInbox = RelaySyncWorker.protectedArrayValue(this@MainActivity, RelaySyncWorker.KEY_INBOX, org.json.JSONArray()) ?: return
                    editor.putString(RelaySyncWorker.KEY_INBOX, emptyInbox)
                }
                editor.commit()
            }
        }

        @JavascriptInterface
        fun takeRelayInbox(): String {
            val prefs = getSharedPreferences(RelaySyncWorker.PREFS, MODE_PRIVATE)
            synchronized(RelaySyncWorker.QUEUE_LOCK) {
                val events = RelaySyncWorker.readProtectedArray(this@MainActivity, prefs, RelaySyncWorker.KEY_INBOX)
                    ?: return JSONObject().put("error", "QUEUE_DECRYPT_FAILED").toString()
                val cursor = prefs.getLong(RelaySyncWorker.KEY_CURSOR, 0L)
                val storeId = prefs.getString(RelaySyncWorker.KEY_STORE_ID, "").orEmpty()
                val cursorScope = prefs.getString(RelaySyncWorker.KEY_CURSOR_SCOPE, "").orEmpty()
                return JSONObject().put("events", events)
                    .put("sequence", cursor).put("storeId", storeId).put("cursorScope", cursorScope)
                    .put("ready", prefs.getBoolean(RelaySyncWorker.KEY_BOOTSTRAP_READY, false)).toString()
            }
        }

        @JavascriptInterface
        fun acknowledgeRelayInbox(sequence: Long) {
            if (sequence < 0) return
            synchronized(RelaySyncWorker.QUEUE_LOCK) {
                val prefs = getSharedPreferences(RelaySyncWorker.PREFS, MODE_PRIVATE)
                val current = RelaySyncWorker.readProtectedArray(this@MainActivity, prefs, RelaySyncWorker.KEY_INBOX) ?: return
                val remaining = org.json.JSONArray()
                for (index in 0 until current.length()) {
                    val event = current.optJSONObject(index) ?: continue
                    if (event.optLong("sequence", Long.MAX_VALUE) > sequence) remaining.put(event)
                }
                val encryptedInbox = RelaySyncWorker.protectedArrayValue(this@MainActivity, RelaySyncWorker.KEY_INBOX, remaining) ?: return
                prefs.edit().putString(RelaySyncWorker.KEY_INBOX, encryptedInbox).commit()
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
                val queue = RelaySyncWorker.readProtectedArray(this@MainActivity, prefs, RelaySyncWorker.KEY_QUEUE) ?: return
                val remaining = org.json.JSONArray()
                for (index in 0 until queue.length()) {
                    val event = queue.optJSONObject(index) ?: continue
                    if (event.optString("operation_id") != operationId) remaining.put(event)
                }
                val encryptedQueue = RelaySyncWorker.protectedArrayValue(this@MainActivity, RelaySyncWorker.KEY_QUEUE, remaining) ?: return
                prefs.edit().putString(RelaySyncWorker.KEY_QUEUE, encryptedQueue).commit()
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
            // Cloud routing is pinned to the Supabase Edge Function. Ignore and
            // clear legacy user-entered Cloudflare/Tunnel URLs from older builds.
            getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                .remove(CLOUD_API_URL_KEY)
                .apply()
        }

        @JavascriptInterface
        fun getConnectionMode(): String {
            return getSharedPreferences(PREFS, MODE_PRIVATE)
                .getString(CONNECTION_MODE_KEY, "") ?: ""
        }

        @JavascriptInterface
        fun setConnectionMode(mode: String) {
            if (mode != "cloud") return
            getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                .putString(CONNECTION_MODE_KEY, mode)
                .apply()
        }

        @JavascriptInterface
        fun getLocalConnectionLabel(): String = localConnectionLabel()

        @JavascriptInterface
        fun getCloudApi(): String {
            return "$CLOUD_RELAY_URL/api"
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
        fun printCurrentPage(jobName: String): Boolean {
            if (!isTrustedOfflineCryptoCall() || !::webView.isInitialized || webViewRetired) return false
            val safeName = jobName.replace(Regex("[^\\p{L}\\p{N} ._-]"), "_").take(80).ifBlank { "PayZina" }
            runOnUiThread {
                try {
                    val manager = getSystemService(Context.PRINT_SERVICE) as PrintManager
                    manager.print(safeName, webView.createPrintDocumentAdapter(safeName), PrintAttributes.Builder().build())
                } catch (error: Exception) {
                    notifyWebFileAction("__nativePrintFinished", false, error.message ?: "تعذرت تهيئة الطباعة")
                }
            }
            return true
        }

        @JavascriptInterface
        fun barcodeSvg(value: String): String {
            if (!isTrustedOfflineCryptoCall() || value.isBlank() || value.length > 80) return ""
            return try {
                val matrix = MultiFormatWriter().encode(value, BarcodeFormat.CODE_128, 520, 120,
                    mapOf(EncodeHintType.MARGIN to 8))
                val path = StringBuilder()
                for (y in 0 until matrix.height) {
                    var x = 0
                    while (x < matrix.width) {
                        if (!matrix[x, y]) { x++; continue }
                        val start = x
                        while (x < matrix.width && matrix[x, y]) x++
                        path.append("M").append(start).append(" ").append(y).append("h").append(x - start).append("v1h-").append(x - start).append("z")
                    }
                }
                "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 " + matrix.width + " " + matrix.height + "\" role=\"img\" aria-label=\"barcode\"><path d=\"" + path + "\" fill=\"#000\"/></svg>"
            } catch (_: Exception) { "" }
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
        fun lockApp(): Boolean {
            val prefs = getSharedPreferences(RelaySyncWorker.PREFS, MODE_PRIVATE)
            if (!prefs.edit().putBoolean(RelaySyncWorker.KEY_APP_LOCKED, true).commit()) return false
            runOnUiThread { showLogin() }
            return true
        }

        @JavascriptInterface
        fun logout(): Boolean {
            val manager = WorkManager.getInstance(applicationContext)
            try {
                manager.cancelUniqueWork("bazaar-relay-sync-now").result.get(5, TimeUnit.SECONDS)
                manager.cancelUniqueWork("bazaar-relay-sync-periodic").result.get(5, TimeUnit.SECONDS)
            } catch (_: Exception) {
                scheduleRelaySync()
                scheduleRelaySync(true)
                return false
            }

            val workerPrefs = getSharedPreferences(RelaySyncWorker.PREFS, MODE_PRIVATE)
            val hasPendingEvents = synchronized(RelaySyncWorker.QUEUE_LOCK) {
                val queued = RelaySyncWorker.readProtectedArray(this@MainActivity, workerPrefs, RelaySyncWorker.KEY_QUEUE)
                    ?: return@synchronized true
                queued.length() > 0
            }
            if (hasPendingEvents) {
                // Never discard an unsent sale or attribute it to another user.
                scheduleRelaySync()
                scheduleRelaySync(true)
                return false
            }

            // End the current access token, but preserve the encrypted refresh credential
            // and approved device identity so a screen-PIN check can renew without QR.
            val credentialsToExpire = RelayCredentialStore.read(this@MainActivity)
            if (!workerPrefs.edit().putBoolean(RelaySyncWorker.KEY_LOCAL_LOGGED_OUT, true).remove(RelaySyncWorker.KEY_APP_LOCKED).commit()) {
                scheduleRelaySync()
                return false
            }
            Thread { RelayCredentialStore.revoke(this@MainActivity, credentialsToExpire) }.start()
            runOnUiThread {
                if (::webView.isInitialized) {
                    webView.clearCache(true)
                    webView.clearHistory()
                    webView.clearFormData()
                }
                showLogin()
            }
            return true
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
        if (pendingPairScan) {
            pendingPairScan = false
            if (grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED) startPairScan()
            else Toast.makeText(this, "اسمح بالكاميرا لمسح الرمز، أو أدخل الرمز يدوياً.", Toast.LENGTH_LONG).show()
            return
        }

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
        webViewRetired = false
        webView.settings.javaScriptEnabled = true
        webView.settings.domStorageEnabled = true
        // The Android client is cloud-only; all remote API traffic must use HTTPS.
        // Do not allow active or passive mixed content inside the trusted app origin.
        webView.settings.mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW
        // The UI is served through WebViewAssetLoader; direct file:// access is
        // unnecessary and is disabled to reduce the impact of content injection.
        webView.settings.allowFileAccess = false
        webView.settings.allowContentAccess = true
        webView.addJavascriptInterface(AndroidAuthBridge(), "AndroidAuth")
        webView.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(message: android.webkit.ConsoleMessage): Boolean {
                Log.e("BAZAAR-WEBVIEW", "console ${message.messageLevel()}: ${message.message()} (${message.sourceId()}:${message.lineNumber()})")
                return true
            }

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
                if (isTrustedAppAsset(uri)) {
                    if (request.isForMainFrame) trustedOfflineCryptoOrigin.set(true)
                    return false
                }
                if (request.isForMainFrame) {
                    trustedOfflineCryptoOrigin.set(false)
                    openExternalHttpUrl(uri.toString())
                }
                // Block all untrusted subframes and keep external top-level links
                // outside the WebView, where AndroidAuth is not exposed.
                return true
            }

            @Suppress("DEPRECATION")
            override fun shouldOverrideUrlLoading(view: WebView?, url: String?): Boolean {
                val uri = try { Uri.parse(url ?: return true) } catch (_: Exception) { return true }
                if (isTrustedAppAsset(uri)) {
                    trustedOfflineCryptoOrigin.set(true)
                    return false
                }
                trustedOfflineCryptoOrigin.set(false)
                openExternalHttpUrl(uri.toString())
                return true
            }

            override fun shouldInterceptRequest(view: WebView?, url: String?): android.webkit.WebResourceResponse? {
                return url?.let { assetLoader.shouldInterceptRequest(Uri.parse(it)) }
            }

            override fun onReceivedSslError(
                view: WebView?,
                handler: android.webkit.SslErrorHandler?,
                error: android.net.http.SslError?
            ) {
                // Never allow a certificate error to be bypassed by the embedded browser.
                trustedOfflineCryptoOrigin.set(false)
                handler?.cancel()
                Log.e("BAZAAR-WEBVIEW", "SSL certificate error")
            }

            override fun onReceivedError(
                view: WebView?,
                request: android.webkit.WebResourceRequest?,
                error: android.webkit.WebResourceError?
            ) {
                super.onReceivedError(view, request, error)
                if (request?.isForMainFrame == true) {
                    trustedOfflineCryptoOrigin.set(false)
                    Log.e("BAZAAR-WEBVIEW", "main-frame load failed: ${error?.errorCode} ${error?.description} url=${request.url}")
                }
            }

            // Page scripts read the encrypted cache before onPageFinished, so the
            // trust decision must already be made when the page starts.
            override fun onPageStarted(view: WebView?, url: String?, favicon: android.graphics.Bitmap?) {
                super.onPageStarted(view, url, favicon)
                trustedOfflineCryptoOrigin.set(url != null && isTrustedAppAsset(Uri.parse(url)))
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                trustedOfflineCryptoOrigin.set(try {
                    val uri = Uri.parse(url ?: "")
                    uri.scheme == "https" && uri.host.equals("appassets.androidplatform.net", true) &&
                        (uri.path ?: "").startsWith("/assets/")
                } catch (_: Exception) { false })
                Log.i("BAZAAR-WEBVIEW", "page finished: ${url ?: "(null)"}")

                // The bearer token is read on demand through the native bridge and is
                // never copied into WebView localStorage.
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
                } else if (mode == "cloud") {
                    view?.evaluateJavascript("localStorage.setItem('bazaar_connection_mode','cloud');", null)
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
            // Keep the status/navigation-bar areas on the page background.
            // The WebView is inset below the status bar instead of drawing its
            // blue header behind the clock and battery indicators.
            setBackgroundColor(android.graphics.Color.rgb(247, 243, 235))
            ViewCompat.setOnApplyWindowInsetsListener(this) { view, insets ->
                val systemBars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
                view.setPadding(0, systemBars.top, 0, systemBars.bottom)
                insets
            }
            addView(
                webView,
                FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT,
                    FrameLayout.LayoutParams.MATCH_PARENT
                )
            )
        }

        // The root listener above applies the system-bar insets exactly once.
        setContentView(content)
        webView.loadUrl("https://appassets.androidplatform.net/assets/mobile/index.html")
    }


    override fun onDestroy() {
        try { unregisterReceiver(deviceReauthReceiver) } catch (_: Exception) { }
        nativeBarcodeScanner?.close()
        nativeBarcodeScanner = null
        pendingCameraRequest?.deny()
        pendingCameraRequest = null
        if (::webView.isInitialized && !webViewRetired) {
            webView.webChromeClient = null
            webView.stopLoading()
            webView.destroy()
        }
        super.onDestroy()
    }
}
