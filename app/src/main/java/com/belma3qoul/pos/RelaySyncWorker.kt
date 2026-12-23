package com.belma3qoul.pos

import android.content.Context
import android.content.Intent
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone

class RelaySyncWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        val prefs = applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        fun record(stage: String, httpStatus: Int = 0, detail: String = "") {
            prefs.edit().putString(KEY_LAST_STAGE, stage).putInt(KEY_LAST_HTTP_STATUS, httpStatus)
                .putString(KEY_LAST_DETAIL, detail.take(80))
                .putLong(KEY_LAST_AT, System.currentTimeMillis()).commit()
        }
        fun lockForDeviceReapproval(status: Int, attemptedCredentials: JSONObject) {
            // WorkManager jobs can overlap. A stale 401 from an old refresh
            // token must not erase credentials saved by a concurrent refresh/login.
            val revoked = RelayCredentialStore.invalidateIfMatches(applicationContext, attemptedCredentials)
            if (revoked == null) {
                record("stale_reauth_response_ignored", status)
                return
            }
            record("device_access_revoked", status)
            RelayCredentialStore.revoke(applicationContext, revoked)
            prefs.edit().putBoolean(KEY_DEVICE_REAUTH_REQUIRED, true).commit()
            applicationContext.sendBroadcast(Intent(ACTION_DEVICE_REAUTH_REQUIRED).setPackage(applicationContext.packageName))
        }
        record("started")
        if (prefs.getBoolean(KEY_LOCAL_LOGGED_OUT, false)) {
            record("locally_logged_out")
            return@withContext Result.success()
        }
        if (prefs.getBoolean(KEY_DEVICE_REAUTH_REQUIRED, false)) {
            record("device_reauth_required")
            return@withContext Result.success()
        }
        // Remove tokens written by pre-encryption versions before any backup or retry.
        prefs.edit().remove("relay_token").remove("relay_url").remove("relay_expires_at").commit()
        // Credentials are isolated from the durable event queue so Android backup
        // and device-transfer rules can exclude bearer tokens without losing events.
        var credentials = RelayCredentialStore.read(applicationContext)
            ?: run { record("credentials_missing"); return@withContext Result.success() }
        var token = credentials.optString("token")
        val relayUrl = credentials.optString("relayUrl")
        var expiresAt = credentials.optString("expiresAt")
        val storeId = prefs.getString(KEY_STORE_ID, "").orEmpty()
        val deviceId = prefs.getString(KEY_DEVICE_ID, "").orEmpty()
        val credentialUserId = credentials.optString("userId")
        val storedUserId = prefs.getString(KEY_USER_ID, "").orEmpty()
        if (storedUserId.isBlank() && credentialUserId.isNotBlank()) {
            if (!prefs.edit().putString(KEY_USER_ID, credentialUserId).commit()) {
                record("credential_account_persist_failed")
                return@withContext Result.retry()
            }
        } else if (storedUserId != credentialUserId) {
            record("credential_account_mismatch")
            return@withContext Result.retry()
        }
        if (token.isBlank() || relayUrl.isBlank()) {
            record("credentials_incomplete")
            return@withContext Result.success()
        }
        if (storeId.isBlank() || deviceId.isBlank() ||
            credentials.optString("storeId") != storeId || credentials.optString("deviceId") != deviceId) {
            record("credential_identity_mismatch")
            return@withContext Result.retry()
        }
        val expiryMillis = try {
            val formats = listOf("yyyy-MM-dd'T'HH:mm:ss.SSSX", "yyyy-MM-dd'T'HH:mm:ssX")
            var parsed: Long? = null
            for (pattern in formats) {
                val formatter = SimpleDateFormat(pattern, Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }
                parsed = try { formatter.parse(expiresAt)?.time } catch (_: Exception) { null }
                if (parsed != null) break
            }
            parsed ?: 0L
        } catch (_: Exception) { 0L }
        if (expiryMillis <= System.currentTimeMillis() + 120_000L) {
            val refreshToken = credentials.optString("refreshToken")
            if (refreshToken.isBlank()) return@withContext Result.retry()
            var refreshConnection: HttpURLConnection? = null
            try {
                val body = JSONObject()
                    .put("action", "refresh")
                    .put("storeId", storeId)
                    .put("deviceId", deviceId)
                    .put("refreshToken", refreshToken)
                    .toString()
                val signed = RelayCredentialStore.signedRequestHeaders(applicationContext, "POST", URL(relayUrl).file, body)
                    ?: return@withContext Result.retry()
                refreshConnection = (URL(relayUrl).openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 12000
                    readTimeout = 20000
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json")
                    for (key in signed.keys()) setRequestProperty(key, signed.getString(key))
                }
                refreshConnection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
                val status = refreshConnection.responseCode
                val stream = if (status in 200..299) refreshConnection.inputStream else refreshConnection.errorStream
                val responseText = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
                if (status == 401 || status == 403) {
                    lockForDeviceReapproval(status, credentials)
                    return@withContext Result.success()
                }
                if (status !in 200..299) {
                    record("refresh_http_error", status)
                    return@withContext Result.retry()
                }
                val envelope = JSONObject(responseText)
                val refreshed = envelope.optJSONObject("data") ?: envelope
                if (refreshed.optString("token").isBlank() || refreshed.optString("refreshToken").isBlank() ||
                    refreshed.optString("storeId") != storeId || refreshed.optString("deviceId") != deviceId) {
                    return@withContext Result.retry()
                }
                refreshed.put("relayUrl", relayUrl)
                val userId = refreshed.optJSONObject("user")?.optString("id")
                    ?.takeIf { it.isNotBlank() } ?: credentials.optString("userId")
                if (userId.isBlank()) return@withContext Result.retry()
                refreshed.put("userId", userId)
                if (!RelayCredentialStore.save(applicationContext, refreshed.optString("token"), relayUrl,
                        refreshed.optString("expiresAt"), refreshed.optString("refreshToken"),
                        refreshed.optString("storeId"), refreshed.optString("deviceId"), userId)) {
                    return@withContext Result.retry()
                }
                credentials = refreshed
                token = credentials.optString("token")
                expiresAt = credentials.optString("expiresAt")
            } catch (_: Exception) {
                record("refresh_exception")
                return@withContext Result.retry()
            } finally {
                refreshConnection?.disconnect()
            }
        }

        synchronized(QUEUE_LOCK) {
            var queue = readProtectedArray(applicationContext, prefs, KEY_QUEUE) ?: run { record("queue_decrypt_failed"); return@withContext Result.retry() }
            record("queue_loaded", 0, "count=" + queue.length())
            // Events the relay refuses stay queued (nothing is dropped) and are
            // skipped for this run, so later sales are still delivered.
            var deferred = 0
            while (queue.length() > deferred) {
                val event = queue.optJSONObject(deferred) ?: return@withContext Result.retry()
                val operationId = event.optString("operation_id")
                if (operationId.isBlank()) return@withContext Result.retry()
                // Outbox entries survive account/store switches. Never submit an
                // old operation with the newly authenticated store's credentials.
                // Keep mismatched rows in place, but continue with later matching rows.
                if (event.optString("store_id") != storeId ||
                    event.optString("actor_user_id") != credentials.optString("userId")) {
                    record("queue_scope_mismatch")
                    deferred++
                    continue
                }
                var connection: HttpURLConnection? = null
                try {
                    val body = JSONObject().put("action", "append").put("event", event).toString()
                    val signed = RelayCredentialStore.signedRequestHeaders(applicationContext, "POST", URL(relayUrl).file, body)
                        ?: return@withContext Result.retry()
                    connection = (URL(relayUrl).openConnection() as HttpURLConnection).apply {
                        requestMethod = "POST"
                        connectTimeout = 12000
                        readTimeout = 20000
                        doOutput = true
                        setRequestProperty("Content-Type", "application/json")
                        setRequestProperty("Authorization", "Bearer $token")
                        for (key in signed.keys()) setRequestProperty(key, signed.getString(key))
                    }
                    connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
                    val status = connection.responseCode
                    val stream = if (status in 200..299) connection.inputStream else connection.errorStream
                    val responseText = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
                    if (status == 401) {
                        lockForDeviceReapproval(status, credentials)
                        return@withContext Result.success()
                    }
                    if (status !in 200..299) {
                        record("append_http_error", status)
                        val refused = status == 400 || status == 403 ||
                            (status == 409 && !responseText.contains("BOOTSTRAP_BARRIER_ACTIVE"))
                        if (!refused) return@withContext Result.retry()
                        deferred++
                        continue
                    }
                    val confirmed = JSONObject(responseText).optJSONObject("event")
                    if (confirmed == null || confirmed.optString("operation_id") != operationId ||
                        confirmed.optString("store_id") != event.optString("store_id") ||
                        confirmed.optString("event_type") != event.optString("event_type")) {
                        record("append_ack_mismatch", status)
                        return@withContext Result.retry()
                    }
                    val remaining = JSONArray()
                    for (queueIndex in 0 until queue.length()) {
                        val queued = queue.optJSONObject(queueIndex) ?: continue
                        if (queued.optString("operation_id") != operationId) remaining.put(queued)
                    }
                    val acknowledgements = try { JSONArray(prefs.getString(KEY_ACKS, "[]")) } catch (_: Exception) { JSONArray() }
                    if ((0 until acknowledgements.length()).none { acknowledgements.optString(it) == operationId }) {
                        acknowledgements.put(operationId)
                    }
                    queue = remaining
                    val encryptedQueue = protectedArrayValue(applicationContext, KEY_QUEUE, queue)
                        ?: return@withContext Result.retry()
                    if (!prefs.edit().putString(KEY_QUEUE, encryptedQueue)
                        .putString(KEY_ACKS, acknowledgements.toString()).commit()) return@withContext Result.retry()
                    record("append_acknowledged", status, "event=" + event.optString("event_type"))
                } catch (_: Exception) {
                    record("append_exception")
                    return@withContext Result.retry()
                } finally {
                    connection?.disconnect()
                }
            }
        }
        if (storeId.isNotBlank() && prefs.getBoolean(KEY_BOOTSTRAP_READY, false)) {
            var pullConnection: HttpURLConnection? = null
            try {
                val cursor = prefs.getLong(KEY_CURSOR, 0L)
                val cursorScope = prefs.getString(KEY_CURSOR_SCOPE, "").orEmpty()
                val body = JSONObject().put("action", "pull").put("after", cursor).put("limit", 100).put("cursorScope", cursorScope).toString()
                val signed = RelayCredentialStore.signedRequestHeaders(applicationContext, "POST", URL(relayUrl).file, body)
                    ?: return@withContext Result.retry()
                pullConnection = (URL(relayUrl).openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 12000
                    readTimeout = 20000
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json")
                    setRequestProperty("Authorization", "Bearer $token")
                    for (key in signed.keys()) setRequestProperty(key, signed.getString(key))
                }
                pullConnection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
                val status = pullConnection.responseCode
                val stream = if (status in 200..299) pullConnection.inputStream else pullConnection.errorStream
                val responseText = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
                if (status in 200..299) {
                    val response = JSONObject(responseText)
                    val events = response.optJSONArray("events") ?: JSONArray()
                    val nextCursor = response.optLong("nextCursor", cursor)
                    val responseScope = response.optString("cursorScope")
                    val scopeChanged = response.optBoolean("scopeChanged", false)
                    val cursorBase = response.optLong("cursorBaseSequence", -1L)
                    if (!responseScope.matches(Regex("^[0-9a-f]{64}$")) || cursorBase < 0) return@withContext Result.retry()
                    val effectiveCursor = if (scopeChanged) cursorBase else cursor
                    if (nextCursor < effectiveCursor) return@withContext Result.retry()
                    synchronized(QUEUE_LOCK) {
                        val currentScope = prefs.getString(KEY_CURSOR_SCOPE, "").orEmpty()
                        val currentCursor = prefs.getLong(KEY_CURSOR, 0L)
                        if (currentScope != cursorScope && currentScope != responseScope) return@withContext Result.retry()
                        if (currentScope.isNotBlank() && currentScope != responseScope && !scopeChanged) return@withContext Result.retry()
                        val resetLocalScope = currentScope != responseScope && scopeChanged
                        val existing = if (resetLocalScope) JSONArray() else readProtectedArray(applicationContext, prefs, KEY_INBOX)
                            ?: return@withContext Result.retry()
                        val known = HashSet<String>()
                        for (index in 0 until existing.length()) known.add(existing.optJSONObject(index)?.optString("operation_id").orEmpty())
                        for (index in 0 until events.length()) {
                            val event = events.optJSONObject(index) ?: continue
                            val operationId = event.optString("operation_id")
                            val sequence = event.optLong("sequence", -1L)
                            if (operationId.isBlank() || event.optString("store_id") != storeId ||
                                sequence <= effectiveCursor || sequence > nextCursor || !event.has("payload")) return@withContext Result.retry()
                            if (known.add(operationId)) existing.put(event)
                        }
                        val encryptedInbox = protectedArrayValue(applicationContext, KEY_INBOX, existing)
                            ?: return@withContext Result.retry()
                        val storedCursor = if (resetLocalScope) nextCursor else maxOf(currentCursor, nextCursor)
                        if (!prefs.edit().putString(KEY_INBOX, encryptedInbox).putLong(KEY_CURSOR, storedCursor)
                            .putString(KEY_CURSOR_SCOPE, responseScope).commit()) return@withContext Result.retry()
                    }
                } else if (status == 401) {
                    lockForDeviceReapproval(status, credentials)
                    return@withContext Result.success()
                } else if (status != 400) {
                    return@withContext Result.retry()
                }
            } catch (_: Exception) {
                return@withContext Result.retry()
            } finally {
                pullConnection?.disconnect()
            }
        }
        Result.success()
    }

    companion object {
        /**
         * Queue values are sealed with the same device-bound data key as offline records.
         * Legacy plain JSON is accepted for migration; encrypted data that cannot be
         * authenticated is treated as an error and is never replaced with an empty queue.
         */
        fun readProtectedArray(
            context: Context,
            prefs: android.content.SharedPreferences,
            key: String
        ): JSONArray? {
            val stored = prefs.getString(key, null) ?: return JSONArray()
            val plaintext = if (stored.startsWith("v2.")) {
                OfflineDataCipher.decrypt(context, "queue", key, stored) ?: return null
            } else {
                // One-time compatibility path for queues written by older app versions.
                if (!stored.trimStart().startsWith("[")) return null
                stored
            }
            return try { JSONArray(plaintext) } catch (_: Exception) { null }
        }

        fun protectedArrayValue(context: Context, key: String, value: JSONArray): String? =
            OfflineDataCipher.encrypt(context, "queue", key, value.toString())

        const val PREFS = "bazaar_relay_worker"
        const val KEY_QUEUE = "relay_outbox"
        const val KEY_ACKS = "relay_acks"
        const val KEY_STORE_ID = "relay_store_id"
        const val KEY_DEVICE_ID = "relay_device_id"
        const val KEY_USER_ID = "relay_user_id"
        const val KEY_CURSOR = "relay_cursor"
        const val KEY_CURSOR_SCOPE = "relay_cursor_scope"
        const val KEY_INBOX = "relay_inbox"
        const val KEY_BOOTSTRAP_READY = "relay_bootstrap_ready"
        const val KEY_LAST_STAGE = "relay_last_stage"
        const val KEY_DEVICE_REAUTH_REQUIRED = "relay_device_reauth_required"
        const val KEY_PAIRING_IN_PROGRESS = "relay_pairing_in_progress"
        const val KEY_PAIRING_STARTED_AT = "relay_pairing_started_at"
        const val PAIRING_TIMEOUT_MS = 2 * 60 * 1000L
        private val PAIRING_STATE_LOCK = Any()

        /** Persist a bounded pairing window so process death cannot leave suppression enabled forever. */
        fun beginPairing(context: Context) = synchronized(PAIRING_STATE_LOCK) {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putBoolean(KEY_PAIRING_IN_PROGRESS, true)
                .putLong(KEY_PAIRING_STARTED_AT, System.currentTimeMillis())
                .commit()
        }

        fun endPairing(context: Context) = synchronized(PAIRING_STATE_LOCK) {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .remove(KEY_PAIRING_IN_PROGRESS)
                .remove(KEY_PAIRING_STARTED_AT)
                .commit()
        }

        /** Returns true only while the persisted pairing window is recent and valid. */
        fun isPairingInProgress(context: Context): Boolean = synchronized(PAIRING_STATE_LOCK) {
            val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            if (!prefs.getBoolean(KEY_PAIRING_IN_PROGRESS, false)) return@synchronized false
            val startedAt = prefs.getLong(KEY_PAIRING_STARTED_AT, 0L)
            val now = System.currentTimeMillis()
            if (startedAt > 0L && now >= startedAt && now - startedAt <= PAIRING_TIMEOUT_MS) {
                return@synchronized true
            }
            // Missing, future-dated, or expired timestamps are stale (e.g. process death).
            prefs.edit().remove(KEY_PAIRING_IN_PROGRESS).remove(KEY_PAIRING_STARTED_AT).commit()
            false
        }
        const val KEY_APP_LOCKED = "relay_app_locked"
        const val KEY_LOCAL_LOGGED_OUT = "relay_local_logged_out"
        const val ACTION_DEVICE_REAUTH_REQUIRED = "com.belma3qoul.pos.DEVICE_REAUTH_REQUIRED"
        const val KEY_LAST_HTTP_STATUS = "relay_last_http_status"
        const val KEY_LAST_DETAIL = "relay_last_detail"
        const val KEY_LAST_AT = "relay_last_at"
        val QUEUE_LOCK = Any()
    }
}
