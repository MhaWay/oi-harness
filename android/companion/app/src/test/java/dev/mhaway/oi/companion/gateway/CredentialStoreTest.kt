package dev.mhaway.oi.companion.gateway

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** RELEASE-PKG-BC03: credential lifecycle — save / load / clear.
 *  The production implementation (SecureStore) is the encrypted
 *  EncryptedSharedPreferences; this test exercises the SAME interface
 *  contract through an in-memory implementation. */
class CredentialStoreTest {

    /** In-memory implementation of the credential lifecycle contract. */
    private class InMemoryCredentialStore : CredentialStore {
        private var baseUrl: String? = null
        private var deviceId: String? = null
        private var secret: String? = null
        private var pickedUris: List<String> = emptyList()

        override fun savePairing(baseUrl: String, deviceId: String, secret: String) {
            this.baseUrl = baseUrl
            this.deviceId = deviceId
            this.secret = secret
        }

        override fun loadBaseUrl(): String? = baseUrl
        override fun loadDeviceId(): String? = deviceId
        override fun loadSecret(): String? = secret
        override fun clear() {
            baseUrl = null
            deviceId = null
            secret = null
            pickedUris = emptyList()
        }

        override fun savePickedUris(uris: List<String>) {
            pickedUris = uris.toList()
        }

        override fun loadPickedUris(): List<String> = pickedUris
    }

    @Test
    fun saveThenLoadRoundTrips() {
        val store = InMemoryCredentialStore()
        store.savePairing("ws://192.168.1.10:8710", "ab12cd34", "deadbeef")
        assertEquals("ws://192.168.1.10:8710", store.loadBaseUrl())
        assertEquals("ab12cd34", store.loadDeviceId())
        assertEquals("deadbeef", store.loadSecret())
    }

    @Test
    fun freshStoreHasNoCredentials() {
        val store = InMemoryCredentialStore()
        assertNull(store.loadBaseUrl())
        assertNull(store.loadDeviceId())
        assertNull(store.loadSecret())
    }

    @Test
    fun clearErasesEverythingIncludingPickedDocuments() {
        val store = InMemoryCredentialStore()
        store.savePairing("ws://h:8710", "d1", "s1")
        store.savePickedUris(listOf("content://media/1", "content://media/2"))
        assertEquals(2, store.loadPickedUris().size)
        store.clear()
        assertNull(store.loadSecret())
        assertNull(store.loadDeviceId())
        assertEquals(0, store.loadPickedUris().size)
    }

    @Test
    fun rePairingOverwritesThePreviousCredential() {
        val store = InMemoryCredentialStore()
        store.savePairing("ws://old:8710", "old-dev", "old-secret")
        store.savePairing("ws://new:8710", "new-dev", "new-secret")
        assertEquals("new-dev", store.loadDeviceId())
        assertEquals("new-secret", store.loadSecret())
        assertEquals("ws://new:8710", store.loadBaseUrl())
    }
}
