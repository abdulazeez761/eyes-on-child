package com.familyguard.security

import android.content.Context
import android.content.SharedPreferences
import com.familyguard.domain.model.PairedDeviceCredentials
import com.familyguard.domain.repository.ITokenStore
import kotlinx.serialization.json.Json

/**
 * Persists device authentication credentials encrypted with Android Keystore AES-256-GCM.
 */
class EncryptedTokenStore(
    context: Context,
    private val crypto: KeystoreCryptoManager = KeystoreCryptoManager(),
) : ITokenStore {
    private val prefs: SharedPreferences =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true }

    @Synchronized
    override fun getCredentials(): PairedDeviceCredentials? {
        val encoded = prefs.getString(KEY_CREDENTIALS, null) ?: return null
        val decrypted = crypto.decrypt(encoded) ?: return null
        return runCatching {
            json.decodeFromString(PairedDeviceCredentials.serializer(), decrypted)
        }.getOrNull()
    }

    @Synchronized
    override fun saveCredentials(credentials: PairedDeviceCredentials) {
        val serialized = json.encodeToString(PairedDeviceCredentials.serializer(), credentials)
        val encrypted = crypto.encrypt(serialized)
        prefs.edit().putString(KEY_CREDENTIALS, encrypted).apply()
    }

    @Synchronized
    override fun updateTokens(accessToken: String, refreshToken: String) {
        val current = getCredentials() ?: return
        saveCredentials(current.copy(accessToken = accessToken, refreshToken = refreshToken))
    }

    override fun getLastSyncAtIso(): String? = prefs.getString(KEY_LAST_SYNC_AT, null)

    override fun setLastSyncAtIso(iso: String) {
        prefs.edit().putString(KEY_LAST_SYNC_AT, iso).apply()
    }

    override fun hasAcknowledgedDisclosure(): Boolean =
        prefs.getBoolean(KEY_DISCLOSURE_ACK, false)

    override fun setDisclosureAcknowledged(acknowledged: Boolean) {
        prefs.edit().putBoolean(KEY_DISCLOSURE_ACK, acknowledged).apply()
    }

    override fun getLastUsageStatsPermissionState(): Boolean? {
        return if (prefs.contains(KEY_LAST_USAGE_PERM)) {
            prefs.getBoolean(KEY_LAST_USAGE_PERM, false)
        } else {
            null
        }
    }

    override fun setLastUsageStatsPermissionState(granted: Boolean) {
        prefs.edit().putBoolean(KEY_LAST_USAGE_PERM, granted).apply()
    }

    override fun getLastAccessibilityPermissionState(): Boolean? {
        return if (prefs.contains(KEY_LAST_ACCESSIBILITY_PERM)) {
            prefs.getBoolean(KEY_LAST_ACCESSIBILITY_PERM, false)
        } else {
            null
        }
    }

    override fun setLastAccessibilityPermissionState(granted: Boolean) {
        prefs.edit().putBoolean(KEY_LAST_ACCESSIBILITY_PERM, granted).apply()
    }

    @Synchronized
    override fun clearAll() {
        prefs.edit().clear().apply()
    }

    companion object {
        private const val PREFS_NAME = "familyguard_secure_prefs"
        private const val KEY_CREDENTIALS = "enc_credentials"
        private const val KEY_LAST_SYNC_AT = "last_sync_at_iso"
        private const val KEY_DISCLOSURE_ACK = "disclosure_acknowledged"
        private const val KEY_LAST_USAGE_PERM = "last_usage_perm_granted"
        private const val KEY_LAST_ACCESSIBILITY_PERM = "last_accessibility_perm_granted"
    }
}
