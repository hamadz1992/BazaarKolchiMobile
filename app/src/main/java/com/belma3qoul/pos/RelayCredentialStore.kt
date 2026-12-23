package com.belma3qoul.pos

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.nio.ByteBuffer
import java.net.HttpURLConnection
import java.net.URL
import java.security.KeyStore
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.SecureRandom
import java.security.PrivateKey
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Encrypts the short-lived relay bearer credential with a device-bound
 * Android Keystore AES-GCM key. The ciphertext file is excluded from backup.
 */
object RelayCredentialStore {
    private const val PREFS = "bazaar_relay_credentials"
    private const val KEY_BLOB = "encrypted_credential_v1"
    private const val KEY_ALIAS = "bazaar.mobile.relay.credentials.v1"
    private const val SIGNING_KEY_ALIAS = "payzina.mobile.installation.signing.v1"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val TAG_BITS = 128
    private const val EXPECTED_RELAY_HOST = "sfkexloenuyjkofkrktl.supabase.co"
    private val EXPECTED_RELAY_PATHS = setOf("/functions/v1/payzina-sync-relay", "/functions/v1/mobile-sync-relay")


    /** Per-installation RSA keypair. Reinstall/restore without the Keystore key rotates deviceId. */
    @Synchronized
    fun ensureSigningIdentity(context: Context): Pair<String, String> {
        val prefs = context.getSharedPreferences(RelaySyncWorker.PREFS, Context.MODE_PRIVATE)
        val existingDeviceId = prefs.getString(RelaySyncWorker.KEY_DEVICE_ID, "").orEmpty()
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        var publicKey = keyStore.getCertificate(SIGNING_KEY_ALIAS)?.publicKey
        val hasPrivateKey = keyStore.getKey(SIGNING_KEY_ALIAS, null) is PrivateKey
        if (existingDeviceId.isBlank() || publicKey == null || !hasPrivateKey) {
            if (keyStore.containsAlias(SIGNING_KEY_ALIAS)) keyStore.deleteEntry(SIGNING_KEY_ALIAS)
            val generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_RSA, "AndroidKeyStore")
            generator.initialize(
                KeyGenParameterSpec.Builder(SIGNING_KEY_ALIAS, KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY)
                    .setDigests(KeyProperties.DIGEST_SHA256)
                    .setSignaturePaddings(KeyProperties.SIGNATURE_PADDING_RSA_PKCS1)
                    .setKeySize(2048)
                    .build()
            )
            publicKey = generator.generateKeyPair().public
            val newDeviceId = java.util.UUID.randomUUID().toString()
            check(prefs.edit().putString(RelaySyncWorker.KEY_DEVICE_ID, newDeviceId).commit()) {
                "Could not persist the new phone installation identity"
            }
        }
        val deviceId = prefs.getString(RelaySyncWorker.KEY_DEVICE_ID, "").orEmpty()
        val installedPublicKey = publicKey ?: throw IllegalStateException("Android Keystore did not return the installation public key")
        val encoded = Base64.encodeToString(installedPublicKey.encoded, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        return deviceId to encoded
    }

    private fun sha256Hex(value: String): String {
        val bytes = MessageDigest.getInstance("SHA-256").digest(value.toByteArray(Charsets.UTF_8))
        val hex = "0123456789abcdef"
        val output = StringBuilder(bytes.size * 2)
        for (byte in bytes) {
            val unsigned = byte.toInt() and 0xff
            output.append(hex[unsigned ushr 4]).append(hex[unsigned and 0x0f])
        }
        return output.toString()
    }

    /** Private signing key is used only inside Android Keystore. */
    fun signedRequestHeaders(context: Context, method: String, path: String, body: String = ""): JSONObject? {
        val credentials = read(context) ?: return null
        val (deviceId, _) = ensureSigningIdentity(context)
        if (deviceId != credentials.optString("deviceId")) {
            val prefs = context.getSharedPreferences(RelaySyncWorker.PREFS, Context.MODE_PRIVATE)
            // QR redemption rotates/enrols the installation identity before its new
            // relay credentials are persisted. Do not treat that transient window as revocation.
            if (prefs.getBoolean(RelaySyncWorker.KEY_PAIRING_IN_PROGRESS, false)) return null

            // The credential snapshot may have been replaced while this request prepared
            // its signature. Re-check it before raising a durable re-pair requirement.
            val current = read(context) ?: return null
            val sameSession = current.optString("token") == credentials.optString("token") &&
                current.optString("refreshToken") == credentials.optString("refreshToken") &&
                current.optString("storeId") == credentials.optString("storeId") &&
                current.optString("deviceId") == credentials.optString("deviceId") &&
                current.optString("userId") == credentials.optString("userId")
            if (!sameSession || prefs.getBoolean(RelaySyncWorker.KEY_PAIRING_IN_PROGRESS, false)) return null

            prefs.edit().putBoolean(RelaySyncWorker.KEY_DEVICE_REAUTH_REQUIRED, true).commit()
            context.sendBroadcast(android.content.Intent(RelaySyncWorker.ACTION_DEVICE_REAUTH_REQUIRED)
                .setPackage(context.packageName))
            return null
        }
        return signHeadersForIdentity(context, method, path, body, deviceId, credentials.optString("storeId"))
    }

    private fun signHeadersForIdentity(context: Context, method: String, path: String, body: String, deviceId: String, storeId: String): JSONObject? {
        return try {
            if (deviceId.isBlank() || storeId.isBlank()) return null
            val timestamp = (System.currentTimeMillis() / 1000L).toString()
            val nonceBytes = ByteArray(24).also { SecureRandom().nextBytes(it) }
            val nonce = Base64.encodeToString(nonceBytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
            val canonical = "$timestamp.$nonce.${method.uppercase(java.util.Locale.ROOT)}.$path.${sha256Hex(body)}"
            val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            val privateKey = keyStore.getKey(SIGNING_KEY_ALIAS, null) as? PrivateKey ?: return null
            val signer = Signature.getInstance("SHA256withRSA")
            signer.initSign(privateKey)
            signer.update(canonical.toByteArray(Charsets.UTF_8))
            val signature = Base64.encodeToString(signer.sign(), Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
            JSONObject()
                .put("X-Bazaar-Timestamp", timestamp)
                .put("X-Bazaar-Nonce", nonce)
                .put("X-Bazaar-Signature", signature)
                .put("X-Bazaar-Device-Id", deviceId)
                .put("X-Bazaar-Store-Id", storeId)
        } catch (_: Exception) { null }
    }

    fun isAllowedRelayUrl(value: String): Boolean = try {
        val parsed = URL(value)
        parsed.protocol == "https" && parsed.host.equals(EXPECTED_RELAY_HOST, ignoreCase = true) &&
            parsed.path in EXPECTED_RELAY_PATHS && parsed.query == null && parsed.ref == null && parsed.userInfo == null &&
            (parsed.port == -1 || parsed.port == 443)
    } catch (_: Exception) { false }

    private fun secretKey(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val existing = store.getKey(KEY_ALIAS, null) as? SecretKey
        if (existing != null) return existing

        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .build()
        )
        return generator.generateKey()
    }

    @Synchronized
    fun save(context: Context, token: String, relayUrl: String, expiresAt: String, refreshToken: String, storeId: String, deviceId: String, userId: String): Boolean {
        if (token.isBlank() || !isAllowedRelayUrl(relayUrl) || expiresAt.isBlank() || refreshToken.isBlank() || storeId.isBlank() || deviceId.isBlank() || userId.isBlank()) return false
        return try {
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.ENCRYPT_MODE, secretKey())
            val cleartext = JSONObject()
                .put("token", token)
                .put("relayUrl", relayUrl)
                .put("expiresAt", expiresAt)
                .put("refreshToken", refreshToken)
                .put("storeId", storeId)
                .put("deviceId", deviceId)
                .put("userId", userId)
                .toString()
                .toByteArray(Charsets.UTF_8)
            val encrypted = cipher.doFinal(cleartext)
            val iv = cipher.iv
            val packed = ByteBuffer.allocate(4 + iv.size + encrypted.size)
                .putInt(iv.size)
                .put(iv)
                .put(encrypted)
                .array()
            val saved = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_BLOB, Base64.encodeToString(packed, Base64.NO_WRAP))
                .commit()
            if (saved) {
                // Keep bearer tokens only inside the device-bound encrypted credential blob.
                context.getSharedPreferences("auth", Context.MODE_PRIVATE)
                    .edit().remove("token").apply()
            }
            saved
        } catch (_: Exception) {
            false
        }
    }


    /**
     * Rotates credentials natively so the refresh secret never crosses the
     * JavaScript bridge. Only the short-lived access token is returned.
     */
    fun refresh(context: Context): JSONObject? {
        val credentials = read(context) ?: return null
        val relayUrl = credentials.optString("relayUrl")
        if (!isAllowedRelayUrl(relayUrl)) return null
        var connection: HttpURLConnection? = null
        return try {
            val body = JSONObject()
                .put("action", "refresh")
                .put("storeId", credentials.optString("storeId"))
                .put("deviceId", credentials.optString("deviceId"))
                .put("userId", credentials.optString("userId"))
                .put("refreshToken", credentials.optString("refreshToken"))
                .toString()
            val signed = signedRequestHeaders(context, "POST", URL(relayUrl).file, body) ?: return null
            connection = (URL(relayUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 12000
                readTimeout = 20000
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
                for (key in signed.keys()) setRequestProperty(key, signed.getString(key))
            }
            connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val response = stream?.bufferedReader()?.use { it.readText() } ?: return null
            if (status !in 200..299) return null
            val envelope = JSONObject(response)
            val refreshed = envelope.optJSONObject("data") ?: envelope
            if (refreshed.optString("token").isBlank() ||
                refreshed.optString("refreshToken").isBlank() ||
                refreshed.optString("storeId") != credentials.optString("storeId") ||
                refreshed.optString("deviceId") != credentials.optString("deviceId") ||
                refreshed.optString("expiresAt").isBlank()) return null
            if (!save(context, refreshed.optString("token"), relayUrl,
                    refreshed.optString("expiresAt"), refreshed.optString("refreshToken"),
                    credentials.optString("storeId"), credentials.optString("deviceId"), credentials.optString("userId"))) return null
            JSONObject()
                .put("token", refreshed.optString("token"))
                .put("relayUrl", relayUrl)
                .put("expiresAt", refreshed.optString("expiresAt"))
                .put("storeId", credentials.optString("storeId"))
                .put("deviceId", credentials.optString("deviceId"))
                .put("userId", credentials.optString("userId"))
        } catch (_: Exception) {
            null
        } finally {
            connection?.disconnect()
        }
    }


    fun accessToken(context: Context): String =
        read(context)?.optString("token").orEmpty()

    /**
     * Ends the local session synchronously and returns an immutable snapshot
     * used only for best-effort server-side revocation.
     */
    @Synchronized
    fun logoutLocally(context: Context): JSONObject? {
        val credentials = read(context)
        val credentialsCleared = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit().remove(KEY_BLOB).commit()
        val legacyCleared = context.getSharedPreferences("auth", Context.MODE_PRIVATE)
            .edit().remove("token").commit()
        if (!credentialsCleared || !legacyCleared) {
            // Fail closed: do not proceed as if logout completed when local
            // credential invalidation could not be persisted.
            throw IllegalStateException("Could not clear local session credentials")
        }
        return credentials
    }

    /**
     * Invalidate only the credential snapshot that received an authoritative
     * revocation response. A concurrent refresh/login may already replace it.
     */
    @Synchronized
    fun invalidateIfMatches(context: Context, expected: JSONObject): JSONObject? {
        val current = read(context) ?: return null
        val sameSession = current.optString("token") == expected.optString("token") &&
            current.optString("refreshToken") == expected.optString("refreshToken") &&
            current.optString("storeId") == expected.optString("storeId") &&
            current.optString("deviceId") == expected.optString("deviceId") &&
            current.optString("userId") == expected.optString("userId")
        return if (sameSession) logoutLocally(context) else null
    }

    /** Best-effort access-token expiry using a snapshot; the refresh session is retained. */
    fun revoke(context: Context, credentials: JSONObject?) {
        try {
            if (credentials != null) {
                val relayUrl = credentials.optString("relayUrl")
                val token = credentials.optString("token")
                if (isAllowedRelayUrl(relayUrl) && token.isNotBlank()) {
                    val body = JSONObject().put("action", "logout").toString()
                    val signed = signHeadersForIdentity(context, "POST", URL(relayUrl).file, body, credentials.optString("deviceId"), credentials.optString("storeId"))
                    val connection = (URL(relayUrl).openConnection() as HttpURLConnection).apply {
                        requestMethod = "POST"
                        connectTimeout = 5000
                        readTimeout = 7000
                        doOutput = true
                        setRequestProperty("Content-Type", "application/json")
                        setRequestProperty("Authorization", "Bearer " + token)
                        if (signed != null) for (key in signed.keys()) setRequestProperty(key, signed.getString(key))
                    }
                    try {
                        connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
                        connection.responseCode
                    } finally { connection.disconnect() }
                }
            }
        } catch (_: Exception) { }
    }

    /** Backward-compatible helper for non-UI callers. */
    fun logout(context: Context) {
        revoke(context, logoutLocally(context))
    }

    @Synchronized
    fun read(context: Context): JSONObject? {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val encoded = prefs.getString(KEY_BLOB, null) ?: return null
        return try {
            val packed = Base64.decode(encoded, Base64.NO_WRAP)
            val buffer = ByteBuffer.wrap(packed)
            if (buffer.remaining() < 4) throw IllegalStateException("Invalid credential envelope")
            val ivSize = buffer.int
            if (ivSize !in 12..16 || buffer.remaining() <= ivSize) {
                throw IllegalStateException("Invalid credential IV")
            }
            val iv = ByteArray(ivSize).also { buffer.get(it) }
            val ciphertext = ByteArray(buffer.remaining()).also { buffer.get(it) }
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(TAG_BITS, iv))
            val credentials = JSONObject(String(cipher.doFinal(ciphertext), Charsets.UTF_8))
            if (credentials.optString("token").isBlank() ||
                !isAllowedRelayUrl(credentials.optString("relayUrl")) ||
                credentials.optString("expiresAt").isBlank() ||
                credentials.optString("refreshToken").isBlank() ||
                credentials.optString("storeId").isBlank() ||
                credentials.optString("deviceId").isBlank() ||
                credentials.optString("userId").isBlank()) {
                throw IllegalStateException("Incomplete relay credential")
            }
            credentials
        } catch (_: Exception) {
            // Never fall back to plaintext. Preserve the encrypted blob so a
            // transient Keystore availability error cannot destroy the session.
            // A successful new login safely overwrites this value.
            null
        }
    }
}
