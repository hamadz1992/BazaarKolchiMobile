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
 * Envelope encryption for IndexedDB records. A random data key encrypts the
 * records in process ("v2"); only its wrapped form is stored, encrypted by a
 * device-bound Android Keystore key that never leaves the Keystore. Calling the
 * Keystore once per record made a full cache write take many seconds.
 * "v1" records (encrypted directly by the Keystore key) remain readable.
 * AES-GCM authenticates both ciphertext and the record's store/key identity.
 */
object OfflineDataCipher {
    private const val KEY_ALIAS = "bazaar.mobile.offline-data.v1"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val TAG_BITS = 128
    private const val IV_BYTES = 12
    private const val MAX_STORE_NAME = 64
    private const val MAX_RECORD_ID = 512
    private const val KEY_PREFS = "bazaar_offline_data_key"
    private const val WRAPPED_KEY = "wrapped"
    private const val DATA_KEY_BYTES = 32
    private val allowedStores = setOf(
        "queue", "products", "customers", "sales", "debtors", "expenses",
        "favorites", "meta", "catalog", "settings", "inventoryMovements",
        "inventoryHistory", "relayInbox", "customerPayments", "returns",
        "payments", "cashSessions", "cashMovements", "suppliers", "supplierDebts",
        "supplierPayments", "saleRevisions", "productBarcodes", "snapshotBase", "relayPendingOps"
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

    @Volatile private var cachedDataKey: SecretKey? = null

    private fun wrapAad(): ByteArray = "bazaar-offline-data-key-v2".toByteArray(StandardCharsets.UTF_8)

    /**
     * Unwraps the data key once per process. A new key is created only when none
     * is stored: an existing key that cannot be unwrapped is never overwritten.
     */
    @Synchronized
    private fun dataKey(context: android.content.Context): SecretKey {
        cachedDataKey?.let { return it }
        val prefs = context.getSharedPreferences(KEY_PREFS, android.content.Context.MODE_PRIVATE)
        val wrapped = prefs.getString(WRAPPED_KEY, null)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        val raw: ByteArray
        if (wrapped == null) {
            raw = ByteArray(DATA_KEY_BYTES).also { java.security.SecureRandom().nextBytes(it) }
            cipher.init(Cipher.ENCRYPT_MODE, secretKey())
            cipher.updateAAD(wrapAad())
            val sealed = cipher.doFinal(raw)
            val packed = Base64.encodeToString(cipher.iv, Base64.NO_WRAP) + "." +
                Base64.encodeToString(sealed, Base64.NO_WRAP)
            // Persist before any record depends on this key.
            check(prefs.edit().putString(WRAPPED_KEY, packed).commit()) { "Could not store the data key" }
        } else {
            val parts = wrapped.split('.')
            require(parts.size == 2) { "Malformed wrapped data key" }
            cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(TAG_BITS, Base64.decode(parts[0], Base64.NO_WRAP)))
            cipher.updateAAD(wrapAad())
            raw = cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP))
        }
        require(raw.size == DATA_KEY_BYTES) { "Unexpected data key length" }
        return javax.crypto.spec.SecretKeySpec(raw, KeyProperties.KEY_ALGORITHM_AES).also {
            raw.fill(0)
            cachedDataKey = it
        }
    }

    private fun aad(storeName: String, recordId: String): ByteArray =
        "bazaar-offline-v1:$storeName:$recordId".toByteArray(StandardCharsets.UTF_8)

    fun encrypt(context: android.content.Context, storeName: String, recordId: String, plaintext: String): String? {
        if (!validIdentity(storeName, recordId) || plaintext.isEmpty() ||
            plaintext.toByteArray(StandardCharsets.UTF_8).size > 2_000_000) return null
        return try {
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.ENCRYPT_MODE, dataKey(context))
            cipher.updateAAD(aad(storeName, recordId))
            val encrypted = cipher.doFinal(plaintext.toByteArray(StandardCharsets.UTF_8))
            val iv = cipher.iv
            if (iv.size != IV_BYTES) return null
            "v2." + Base64.encodeToString(iv, Base64.NO_WRAP) + "." +
                Base64.encodeToString(encrypted, Base64.NO_WRAP)
        } catch (_: Exception) { null }
    }

    fun decrypt(context: android.content.Context, storeName: String, recordId: String, packed: String): String? {
        if (!validIdentity(storeName, recordId) || packed.length !in 30..3_000_000) return null
        return try {
            val parts = packed.split('.')
            if (parts.size != 3 || (parts[0] != "v1" && parts[0] != "v2")) return null
            val iv = Base64.decode(parts[1], Base64.NO_WRAP)
            val ciphertext = Base64.decode(parts[2], Base64.NO_WRAP)
            if (iv.size != IV_BYTES || ciphertext.size < 16) return null
            val cipher = Cipher.getInstance(TRANSFORMATION)
            val key = if (parts[0] == "v2") dataKey(context) else secretKey()
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, iv))
            cipher.updateAAD(aad(storeName, recordId))
            String(cipher.doFinal(ciphertext), StandardCharsets.UTF_8)
        } catch (_: Exception) { null }
    }

    @Synchronized
    fun deleteKey(context: android.content.Context): Boolean = try {
        cachedDataKey = null
        check(context.getSharedPreferences(KEY_PREFS, android.content.Context.MODE_PRIVATE).edit().clear().commit())
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (keyStore.containsAlias(KEY_ALIAS)) keyStore.deleteEntry(KEY_ALIAS)
        true
    } catch (_: Exception) { false }
}
