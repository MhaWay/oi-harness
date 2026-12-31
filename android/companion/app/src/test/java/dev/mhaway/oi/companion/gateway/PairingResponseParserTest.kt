package dev.mhaway.oi.companion.gateway

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

/** RELEASE-PKG-BC03: pairing response handling (against the real
 *  Gateway response shape {ok, deviceId, secret}). */
class PairingResponseParserTest {

    @Test
    fun happyPathYieldsDeviceIdAndSecret() {
        val result = PairingResponseParser.parse(
            200,
            """{"ok":true,"deviceId":"ab12cd34","secret":"deadbeef"}""",
        )
        assertEquals("ab12cd34", result.deviceId)
        assertEquals("deadbeef", result.secret)
    }

    @Test
    fun explicitFailureIsPropagated() {
        val error = assertThrows(IllegalStateException::class.java) {
            PairingResponseParser.parse(400, """{"ok":false,"error":"invalid pairing code"}""")
        }
        assertEquals("invalid pairing code", error.message)
    }

    @Test
    fun nonJsonBodyIsRejected() {
        assertThrows(IllegalStateException::class.java) {
            PairingResponseParser.parse(200, "not json at all")
        }
    }

    @Test
    fun missingSecretIsRejected() {
        assertThrows(IllegalStateException::class.java) {
            PairingResponseParser.parse(200, """{"ok":true,"deviceId":"ab12cd34"}""")
        }
    }

    @Test
    fun missingDeviceIdIsRejected() {
        assertThrows(IllegalStateException::class.java) {
            PairingResponseParser.parse(200, """{"ok":true,"secret":"deadbeef"}""")
        }
    }

    @Test
    fun nonOkHttpStatusIsRejectedEvenWithOkTrueBody() {
        assertThrows(IllegalStateException::class.java) {
            PairingResponseParser.parse(500, """{"ok":true,"deviceId":"x","secret":"y"}""")
        }
    }
}
