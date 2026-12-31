package dev.mhaway.oi.companion.gateway

/** How a connection termination is classified.
 *
 *  ANDROID-BC03: the published Gateway uses WebSocket close code 1008 for
 *  MORE than one situation — the durable device revocation closes the
 *  connection with 1008 + the reason "device revoked", BUT the SAME close
 *  code 1008 is also used for identity-registration refusals on the /node
 *  surface (the governed identity resolution) and for refused upgrades.
 *  Therefore the close CODE alone is NOT evidence of revocation: the
 *  reason text is the distinguishing evidence, and every classification
 *  below is derived from code + reason together. */
enum class CloseClassification {
    /** Confirmed durable device revocation (close 1008 + "device revoked",
     *  the reason the Gateway's revocation invalidation writes). The ONLY
     *  classification that may be represented as a definitive revoked
     *  pairing. Terminal: no automatic reconnection. */
    CONFIRMED_REVOCATION,

    /** Authentication or identity rejection (HTTP 401 on the upgrade, a
     *  refused hello/welcome, an identity substitution, or a 1008 close
     *  whose reason is NOT the revocation reason). Terminal: no automatic
     *  reconnection loop; protected functionality is suspended until the
     *  user re-pairs. */
    IDENTITY_OR_AUTH_REFUSAL,

    /** Policy refusal for a SINGLE operation (an rpc error frame, e.g. a
     *  governed access refusal). The session stays alive; only that
     *  operation is refused. */
    POLICY_REFUSAL,

    /** Temporary connectivity failure (network drop, transport error,
     *  non-terminal close code). Reconnection with bounded backoff. */
    TRANSIENT_FAILURE,
}

/** Pure classification logic (no Android dependencies — unit-testable on
 *  the JVM). */
object CloseClassifier {

    /** The EXACT reason string the Gateway's revocation invalidation
     *  writes when it closes a revoked device's connection. */
    const val REVOCATION_CLOSE_REASON = "device revoked"

    fun classifyClose(code: Int, reason: String): CloseClassification {
        if (code == 1008) {
            return if (reason.contains(REVOCATION_CLOSE_REASON, ignoreCase = true)) {
                CloseClassification.CONFIRMED_REVOCATION
            } else {
                // 1008 with ANY other reason: identity-registration
                // refusal or another policy close — NEVER represented as
                // a durable revocation (BC03).
                CloseClassification.IDENTITY_OR_AUTH_REFUSAL
            }
        }
        return CloseClassification.TRANSIENT_FAILURE
    }

    fun classifyUpgradeFailure(httpCode: Int): CloseClassification {
        if (httpCode == 401) return CloseClassification.IDENTITY_OR_AUTH_REFUSAL
        return CloseClassification.TRANSIENT_FAILURE
    }

    /** Terminal classifications suspend protected functionality AND stop
     *  automatic reconnection (BC03: no reconnection loops after terminal
     *  authorization failures). */
    fun isTerminal(classification: CloseClassification): Boolean {
        return classification == CloseClassification.CONFIRMED_REVOCATION ||
            classification == CloseClassification.IDENTITY_OR_AUTH_REFUSAL
    }

    /** Bounded exponential backoff for TRANSIENT failures only. */
    fun backoffMillis(attempt: Int): Long {
        return minOf(15_000L, 1_000L * (1L shl minOf(attempt, 5)))
    }
}
