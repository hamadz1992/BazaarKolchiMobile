package com.belma3qoul.pos

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Encrypts each IndexedDB record with a device-bound Android Keystore key.
 * The key never leaves Android Keystore; AES-GCM authenticates both ciphertext
 * and the record's store/key identity.
 */
object OfflineDataCipher {
    private const val KEY_ALIAS = "bazaar.mobile.offline-data.v1"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val TAG_BITS = 128
    private const val IV_BYTES = 12
    private const val MAX_STORE_NAME = 64
    private const val MAX_RECORD_ID = 512
    private val allowedStores = setOf(
        "queue", "products", "customers", "sales", "debtors", "expenses",
        "favorites", "meta", "catalog", "settings", "inventoryMovements",
        "inventoryHistory", "relayInbox", "customerPayments", "returns"
    )

    private fun validIdentity(storeName: String, recordId: String): Boolean =
        storeName.length in 1..MAX_STORE_NAME && allowedStores.contains(storeName) &&
            recordId.isNotBlank() && recordId.length <= MAX_RECORD_ID

    private fun secretKey(): SecretKey {
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val existing = keyStore.getKey(KEY_ALIAS, null) as? SecretKey
        if (existing != null) return existing
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            )
                .setKeySize(256)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .build()
        )
        return generator.generateKey()
    }

    private fun aad(storeName: String, recordId: String): ByteArray =
        "bazaar-offline-v1:$storeName:$recordId".toByteArray(StandardCharsets.UTF_8)

    fun encrypt(context: android.content.Context, storeName: String, recordId: String, plaintext: String): String? {
        if (!validIdentity(storeName, recordId) || plaintext.isEmpty() ||
            plaintext.toByteArray(StandardCharsets.UTF_8).size > 2_000_000) return null
        return try {
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.ENCRYPT_MODE, secretKey())
            cipher.updateAAD(aad(storeName, recordId))
            val encrypted = cipher.doFinal(plaintext.toByteArray(StandardCharsets.UTF_8))
            val iv = cipher.iv
            if (iv.size != IV_BYTES) return null
            "v1." + Base64.encodeToString(iv, Base64.NO_WRAP) + "." +
                Base64.encodeToString(encrypted, Base64.NO_WRAP)
        } catch (_: Exception) { null }
    }

    fun decrypt(context: android.content.Context, storeName: String, recordId: String, packed: String): String? {
        if (!validIdentity(storeName, recordId) || packed.length !in 30..3_000_000) return null
        return try {
            val parts = packed.split('.')
            if (parts.size != 3 || parts[0] != "v1") return null
            val iv = Base64.decode(parts[1], Base64.NO_WRAP)
            val ciphertext = Base64.decode(parts[2], Base64.NO_WRAP)
            if (iv.size != IV_BYTES || ciphertext.size < 16) return null
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(TAG_BITS, iv))
            cipher.updateAAD(aad(storeName, recordId))
            String(cipher.doFinal(ciphertext), StandardCharsets.UTF_8)
        } catch (_: Exception) { null }
    }

    fun deleteKey(): Boolean = try {
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (keyStore.containsAlias(KEY_ALIAS)) keyStore.deleteEntry(KEY_ALIAS)
        true
    } catch (_: Exception) { false }
}
