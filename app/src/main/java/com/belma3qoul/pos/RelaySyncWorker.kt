package com.belma3qoul.pos

import android.content.Context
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
        // Credentials are isolated from the durable event queue so Android backup
        // and device-transfer rules can exclude bearer tokens without losing events.
        val credentialPrefs = applicationContext.getSharedPreferences(CREDENTIALS_PREFS, Context.MODE_PRIVATE)
        val token = credentialPrefs.getString(KEY_TOKEN, "").orEmpty()
        val relayUrl = credentialPrefs.getString(KEY_URL, "").orEmpty()
        val expiresAt = credentialPrefs.getString(KEY_EXPIRES, "").orEmpty()
        if (token.isBlank() || relayUrl.isBlank()) return@withContext Result.success()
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
        if (expiryMillis <= System.currentTimeMillis()) return@withContext Result.retry()

        synchronized(QUEUE_LOCK) {
            var queue = try { JSONArray(prefs.getString(KEY_QUEUE, "[]")) } catch (_: Exception) { JSONArray() }
            while (queue.length() > 0) {
                val event = queue.optJSONObject(0) ?: return@withContext Result.retry()
                val operationId = event.optString("operation_id")
                if (operationId.isBlank()) return@withContext Result.retry()
                var connection: HttpURLConnection? = null
                try {
                    connection = (URL(relayUrl).openConnection() as HttpURLConnection).apply {
                        requestMethod = "POST"
                        connectTimeout = 12000
                        readTimeout = 20000
                        doOutput = true
                        setRequestProperty("Content-Type", "application/json")
                        setRequestProperty("Authorization", "Bearer $token")
                    }
                    val body = JSONObject().put("action", "append").put("event", event).toString()
                    connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
                    val status = connection.responseCode
                    val stream = if (status in 200..299) connection.inputStream else connection.errorStream
                    val responseText = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
                    if (status !in 200..299) {
                        return@withContext Result.retry()
                    }
                    val confirmed = JSONObject(responseText).optJSONObject("event")
                    if (confirmed == null || confirmed.optString("operation_id") != operationId ||
                        confirmed.optString("store_id") != event.optString("store_id") ||
                        confirmed.optString("event_type") != event.optString("event_type")) {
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
                    prefs.edit().putString(KEY_QUEUE, queue.toString())
                        .putString(KEY_ACKS, acknowledgements.toString()).commit()
                } catch (_: Exception) {
                    return@withContext Result.retry()
                } finally {
                    connection?.disconnect()
                }
            }
        }
        val storeId = prefs.getString(KEY_STORE_ID, "").orEmpty()
        if (storeId.isNotBlank() && prefs.getBoolean(KEY_BOOTSTRAP_READY, false)) {
            var pullConnection: HttpURLConnection? = null
            try {
                val cursor = prefs.getLong(KEY_CURSOR, 0L)
                pullConnection = (URL(relayUrl).openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 12000
                    readTimeout = 20000
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json")
                    setRequestProperty("Authorization", "Bearer $token")
                }
                val body = JSONObject().put("action", "pull").put("after", cursor).put("limit", 100).toString()
                pullConnection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
                val status = pullConnection.responseCode
                val stream = if (status in 200..299) pullConnection.inputStream else pullConnection.errorStream
                val responseText = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
                if (status in 200..299) {
                    val response = JSONObject(responseText)
                    val events = response.optJSONArray("events") ?: JSONArray()
                    val nextCursor = response.optLong("nextCursor", cursor)
                    if (nextCursor < cursor) return@withContext Result.retry()
                    synchronized(QUEUE_LOCK) {
                        val existing = try { JSONArray(prefs.getString(KEY_INBOX, "[]")) } catch (_: Exception) { JSONArray() }
                        val known = HashSet<String>()
                        for (index in 0 until existing.length()) known.add(existing.optJSONObject(index)?.optString("operation_id").orEmpty())
                        for (index in 0 until events.length()) {
                            val event = events.optJSONObject(index) ?: continue
                            val operationId = event.optString("operation_id")
                            val sequence = event.optLong("sequence", -1L)
                            if (operationId.isBlank() || event.optString("store_id") != storeId ||
                                sequence <= cursor || sequence > nextCursor || !event.has("payload")) return@withContext Result.retry()
                            if (known.add(operationId)) existing.put(event)
                        }
                        prefs.edit().putString(KEY_INBOX, existing.toString()).putLong(KEY_CURSOR, maxOf(prefs.getLong(KEY_CURSOR, 0L), nextCursor)).commit()
                    }
                } else if (status != 403 && status != 400) {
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
        const val PREFS = "bazaar_relay_worker"
        const val CREDENTIALS_PREFS = "bazaar_relay_credentials"
        const val KEY_TOKEN = "relay_token"
        const val KEY_URL = "relay_url"
        const val KEY_EXPIRES = "relay_expires_at"
        const val KEY_QUEUE = "relay_outbox"
        const val KEY_ACKS = "relay_acks"
        const val KEY_STORE_ID = "relay_store_id"
        const val KEY_DEVICE_ID = "relay_device_id"
        const val KEY_CURSOR = "relay_cursor"
        const val KEY_INBOX = "relay_inbox"
        const val KEY_BOOTSTRAP_READY = "relay_bootstrap_ready"
        val QUEUE_LOCK = Any()
    }
}
