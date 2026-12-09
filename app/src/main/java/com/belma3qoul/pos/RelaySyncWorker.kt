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
        val token = prefs.getString(KEY_TOKEN, "").orEmpty()
        val relayUrl = prefs.getString(KEY_URL, "").orEmpty()
        val expiresAt = prefs.getString(KEY_EXPIRES, "").orEmpty()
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
            val queue = try { JSONArray(prefs.getString(KEY_QUEUE, "[]")) } catch (_: Exception) { JSONArray() }
            for (index in 0 until queue.length()) {
                val event = queue.optJSONObject(index) ?: continue
                val operationId = event.optString("operation_id")
                if (operationId.isBlank()) continue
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
                        return@withContext if (status == 409 || status == 400) Result.failure() else Result.retry()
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
                    prefs.edit().putString(KEY_QUEUE, remaining.toString())
                        .putString(KEY_ACKS, acknowledgements.toString()).commit()
                } catch (_: Exception) {
                    return@withContext Result.retry()
                } finally {
                    connection?.disconnect()
                }
            }
        }
        Result.success()
    }

    companion object {
        const val PREFS = "bazaar_relay_worker"
        const val KEY_TOKEN = "relay_token"
        const val KEY_URL = "relay_url"
        const val KEY_EXPIRES = "relay_expires_at"
        const val KEY_QUEUE = "relay_outbox"
        const val KEY_ACKS = "relay_acks"
        val QUEUE_LOCK = Any()
    }
}
