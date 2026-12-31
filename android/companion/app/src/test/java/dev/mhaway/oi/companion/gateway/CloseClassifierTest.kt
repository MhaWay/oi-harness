package dev.mhaway.oi.companion.gateway

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** BC03: revocation classification. The close code 1008 alone is NOT
 *  evidence of revocation — only close 1008 + the revocation reason is. */
class CloseClassifierTest {

    @Test
    fun confirmedRevocationRequiresTheRevocationReason() {
        assertEquals(
            CloseClassification.CONFIRMED_REVOCATION,
            CloseClassifier.classifyClose(1008, "device revoked"),
        )
    }

    @Test
    fun otherClose1008ReasonsAreIdentityRefusalsNotRevocations() {
        // The governed identity resolution refusal on /node uses 1008
        // with a DIFFERENT reason: it must NOT become a revocation.
        assertEquals(
            CloseClassification.IDENTITY_OR_AUTH_REFUSAL,
            CloseClassifier.classifyClose(1008, "F-S01: the /node registration claims the identity 'x' but the authenticated pairing identity is 'y'"),
        )
        assertEquals(
            CloseClassification.IDENTITY_OR_AUTH_REFUSAL,
            CloseClassifier.classifyClose(1008, "identity mismatch"),
        )
        assertEquals(
            CloseClassification.IDENTITY_OR_AUTH_REFUSAL,
            CloseClassifier.classifyClose(1008, "hello refused"),
        )
    }

    @Test
    fun upgradeFailure401IsAnAuthRefusal() {
        assertEquals(
            CloseClassification.IDENTITY_OR_AUTH_REFUSAL,
            CloseClassifier.classifyUpgradeFailure(401),
        )
    }

    @Test
    fun otherUpgradeFailuresAreTransient() {
        assertEquals(
            CloseClassification.TRANSIENT_FAILURE,
            CloseClassifier.classifyUpgradeFailure(500),
        )
    }

    @Test
    fun otherCloseCodesAreTransient() {
        assertEquals(CloseClassification.TRANSIENT_FAILURE, CloseClassifier.classifyClose(1006, ""))
        assertEquals(CloseClassification.TRANSIENT_FAILURE, CloseClassifier.classifyClose(1001, "going away"))
        assertEquals(CloseClassification.TRANSIENT_FAILURE, CloseClassifier.classifyClose(1011, "internal error"))
    }

    @Test
    fun onlyRevocationAndIdentityRefusalAreTerminal() {
        assertTrue(CloseClassifier.isTerminal(CloseClassification.CONFIRMED_REVOCATION))
        assertTrue(CloseClassifier.isTerminal(CloseClassification.IDENTITY_OR_AUTH_REFUSAL))
        assertFalse(CloseClassifier.isTerminal(CloseClassification.TRANSIENT_FAILURE))
        assertFalse(CloseClassifier.isTerminal(CloseClassification.POLICY_REFUSAL))
    }

    @Test
    fun backoffIsBoundedAndMonotonic() {
        var previous = 0L
        for (attempt in 1..10) {
            val value = CloseClassifier.backoffMillis(attempt)
            assertTrue("backoff must be positive", value > 0)
            assertTrue("backoff must be bounded at 15s", value <= 15_000L)
            assertTrue("backoff must be monotonic", value >= previous)
            previous = value
        }
        assertEquals(15_000L, CloseClassifier.backoffMillis(100))
    }
}
