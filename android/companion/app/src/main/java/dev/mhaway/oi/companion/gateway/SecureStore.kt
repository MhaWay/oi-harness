package dev.mhaway.oi.companion.gateway

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKeys

/** Encrypted-at-rest storage of the pairing material.
 *
 *  Credential protection rules (release security boundaries):
 *   - the device secret is written ONCE at pairing redemption and is
 *     never logged, never shown in the UI (only a masked fingerprint),
 *     and never sent to any surface other than the Gateway device
 *     connection itself;
 *   - storage FAILS CLOSED: if the encrypted store cannot be created the
 *     companion refuses to run rather than fall back to plaintext;
 *   - the administrative bootstrap credential is NEVER stored: the
 *     companion pairs exclusively through the device pairing flow
 *     (POST /pair, pair.redeem) and never touches the desktop-only
 *     local bootstrap surface. */
class SecureStore(context: Context) : CredentialStore {

    private val prefs: SharedPreferences = run {
        // security-crypto 1.0.0: create(fileName, masterKeyAlias, context, ...).
        // MasterKeys.getOrCreate returns the KEY ALIAS (a String), not a key object.
        val masterKeyAlias = MasterKeys.getOrCreate(MasterKeys.AES256_GCM_SPEC)
        EncryptedSharedPreferences.create(
            FILE_NAME,
            masterKeyAlias,
            context,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
        )
    }

    override fun savePairing(baseUrl: String, deviceId: String, secret: String) {
        prefs.edit()
            .putString(KEY_BASE_URL, baseUrl)
            .putString(KEY_DEVICE_ID, deviceId)
            .putString(KEY_SECRET, secret)
            .apply()
    }

    override fun loadBaseUrl(): String? = prefs.getString(KEY_BASE_URL, null)

    override fun loadDeviceId(): String? = prefs.getString(KEY_DEVICE_ID, null)

    override fun loadSecret(): String? = prefs.getString(KEY_SECRET, null)

    /** Forget the pairing material on this device (the local half of
     *  disconnection). The Gateway-side pairing record is an administrative
     *  act performed by the host; see README.md. */
    override fun clear() {
        prefs.edit().clear().apply()
    }

    /** A short non-secret fingerprint of the secret, safe to display. */
    fun secretFingerprint(): String? {
        val secret = loadSecret() ?: return null
        val digest = java.security.MessageDigest.getInstance("SHA-256")
            .digest(secret.toByteArray(Charsets.UTF_8))
        return digest.take(4).joinToString("") { "%02x".format(it) }
    }

    /** The user-picked document URIs (file interaction capability).
     *  Only URIs the user explicitly selected through the system picker
     *  are ever stored; the companion performs NO filesystem enumeration. */
    override fun savePickedUris(uris: List<String>) {
        prefs.edit().putString(KEY_PICKED_URIS, org.json.JSONArray(uris).toString()).apply()
    }

    override fun loadPickedUris(): List<String> {
        val raw = prefs.getString(KEY_PICKED_URIS, null) ?: return emptyList()
        return try {
            val arr = org.json.JSONArray(raw)
            (0 until arr.length()).map { arr.getString(it) }
        } catch (t: Throwable) {
            emptyList()
        }
    }

    private companion object {
        const val FILE_NAME = "oi-companion-secure"
        const val KEY_BASE_URL = "base_url"
        const val KEY_DEVICE_ID = "device_id"
        const val KEY_SECRET = "device_secret"
        const val KEY_PICKED_URIS = "picked_uris"
    }
}
