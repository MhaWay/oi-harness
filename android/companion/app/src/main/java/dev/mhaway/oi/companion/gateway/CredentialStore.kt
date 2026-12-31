package dev.mhaway.oi.companion.gateway

/** The credential lifecycle surface (BC05/RELEASE-PKG-BC03: the
 *  credential lifecycle is unit-testable through an in-memory
 *  implementation; the production implementation is the encrypted
 *  SecureStore). */
interface CredentialStore {
    fun savePairing(baseUrl: String, deviceId: String, secret: String)
    fun loadBaseUrl(): String?
    fun loadDeviceId(): String?
    fun loadSecret(): String?
    fun clear()
    fun savePickedUris(uris: List<String>)
    fun loadPickedUris(): List<String>
}
