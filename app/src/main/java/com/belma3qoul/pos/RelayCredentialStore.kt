package com.belma3qoul.pos

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.nio.ByteBuffer
import java.security.KeyStore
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
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val TAG_BITS = 128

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

    fun save(context: Context, token: String, relayUrl: String, expiresAt: String, refreshToken: String, storeId: String, deviceId: String): Boolean {
        if (token.isBlank() || relayUrl.isBlank() || expiresAt.isBlank() || refreshToken.isBlank() || storeId.isBlank() || deviceId.isBlank()) return false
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
                .toString()
                .toByteArray(Charsets.UTF_8)
            val encrypted = cipher.doFinal(cleartext)
            val iv = cipher.iv
            val packed = ByteBuffer.allocate(4 + iv.size + encrypted.size)
                .putInt(iv.size)
                .put(iv)
                .put(encrypted)
                .array()
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_BLOB, Base64.encodeToString(packed, Base64.NO_WRAP))
                .commit()
        } catch (_: Exception) {
            false
        }
    }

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
                credentials.optString("relayUrl").isBlank() ||
                credentials.optString("expiresAt").isBlank() ||
                credentials.optString("refreshToken").isBlank() ||
                credentials.optString("storeId").isBlank() ||
                credentials.optString("deviceId").isBlank()) {
                throw IllegalStateException("Incomplete relay credential")
            }
            credentials
        } catch (_: Exception) {
            // A restored or invalidated Keystore key must never fall back to
            // plaintext. Remove the unusable ciphertext and require re-auth.
            prefs.edit().remove(KEY_BLOB).commit()
            null
        }
    }
}
