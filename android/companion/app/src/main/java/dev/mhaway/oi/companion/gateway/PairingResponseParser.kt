package dev.mhaway.oi.companion.gateway

import org.json.JSONObject

/** Pure parsing of the pairing redemption response (BC05/RELEASE-PKG-BC03:
 *  pairing response handling is unit-testable without Android). */
object PairingResponseParser {
    fun parse(httpCode: Int, body: String): PairingResult {
        val json = try {
            JSONObject(body)
        } catch (t: Throwable) {
            throw IllegalStateException("pairing response was not valid JSON")
        }
        if (httpCode < 200 || httpCode >= 300 || !json.optBoolean("ok", false)) {
            val err = json.optString("error", "pairing rejected (HTTP " + httpCode + ")")
            throw IllegalStateException(err)
        }
        val deviceId = json.optString("deviceId", "")
        val secret = json.optString("secret", "")
        if (deviceId.isEmpty() || secret.isEmpty()) {
            throw IllegalStateException("pairing response missed the device identity or the secret")
        }
        return PairingResult(deviceId, secret)
    }
}
