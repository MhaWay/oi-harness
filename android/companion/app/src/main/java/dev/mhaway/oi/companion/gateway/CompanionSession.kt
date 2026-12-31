package dev.mhaway.oi.companion.gateway

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/** The lifecycle states of the companion Gateway session.
 *  - UNPAIRED: no pairing material stored; pairing required.
 *  - CONNECTING: the device connection handshake is in flight.
 *  - CONNECTED: the Gateway accepted the hello and sent the welcome.
 *  - DISCONNECTED: a transient drop; the client reconnects with backoff.
 *  - UNAUTHORIZED: the credential was rejected (401); re-pairing is
 *    required. TERMINAL: no automatic reconnection.
 *  - IDENTITY_REFUSED: the connection was refused for an identity or
 *    policy reason that is NOT a confirmed durable revocation (BC03:
 *    close 1008 alone is NOT evidence of revocation). Protected
 *    functionality is suspended; re-pairing is required; NO automatic
 *    reconnection loop.
 *  - REVOKED: CONFIRMED durable device revocation (close 1008 + the
 *    revocation reason). TERMINAL: no capability invocation and no
 *    automatic reconnection until the user pairs again. The ONLY state
 *    that may be represented as a definitive revoked pairing. */
enum class SessionState {
    UNPAIRED, CONNECTING, CONNECTED, DISCONNECTED, UNAUTHORIZED, IDENTITY_REFUSED, REVOKED
}

data class SessionSnapshot(
    val state: SessionState,
    val deviceId: String?,
    val nodeId: String?,
    val baseUrl: String?,
    val lastError: String?,
    val revocationEpoch: Long,
)

/** The single source of session truth for the UI and the connection
 *  client. The revocation epoch is incremented exactly once per revocation
 *  and is the fence every capability invocation checks: an invocation
 *  started under an older epoch can NEVER settle after revocation. */
class CompanionSession {
    private val _snapshot = MutableStateFlow(
        SessionSnapshot(SessionState.UNPAIRED, null, null, null, null, 0L)
    )
    val snapshot: StateFlow<SessionSnapshot> = _snapshot.asStateFlow()

    @Volatile
    private var revocationEpoch: Long = 0L

    fun epoch(): Long = revocationEpoch

    fun update(
        state: SessionState,
        deviceId: String? = _snapshot.value.deviceId,
        nodeId: String? = _snapshot.value.nodeId,
        baseUrl: String? = _snapshot.value.baseUrl,
        lastError: String? = _snapshot.value.lastError,
    ) {
        _snapshot.value = SessionSnapshot(state, deviceId, nodeId, baseUrl, lastError, revocationEpoch)
    }

    fun markConnected(deviceId: String?, nodeId: String?, baseUrl: String?) {
        _snapshot.value = SessionSnapshot(
            SessionState.CONNECTED, deviceId, nodeId, baseUrl, null, revocationEpoch
        )
    }

    /** Identity/auth refusal fence (BC03): suspend protected
     *  functionality WITHOUT representing a durable revocation (the
     *  epoch is NOT bumped — this is NOT a revocation). Terminal: the
     *  client must not auto-reconnect. Idempotent. */
    fun markIdentityRefused(reason: String) {
        _snapshot.value = SessionSnapshot(
            SessionState.IDENTITY_REFUSED,
            deviceId = null,
            nodeId = null,
            baseUrl = _snapshot.value.baseUrl,
            lastError = reason,
            revocationEpoch = revocationEpoch,
        )
    }

    /** Revocation fence: bump the epoch, move to REVOKED, clear the
     *  connection identity. Idempotent. Used ONLY for confirmed durable
     *  revocations (BC03). */
    fun markRevoked(reason: String) {
        revocationEpoch += 1L
        _snapshot.value = SessionSnapshot(
            SessionState.REVOKED,
            deviceId = null,
            nodeId = null,
            baseUrl = _snapshot.value.baseUrl,
            lastError = reason,
            revocationEpoch = revocationEpoch,
        )
    }

    fun isRevoked(): Boolean = _snapshot.value.state == SessionState.REVOKED

    /** True when the session suspends protected functionality (any
     *  terminal authorization failure OR a confirmed revocation). */
    fun isSuspended(): Boolean {
        val state = _snapshot.value.state
        return state == SessionState.REVOKED ||
            state == SessionState.IDENTITY_REFUSED ||
            state == SessionState.UNAUTHORIZED ||
            state == SessionState.UNPAIRED
    }
}
