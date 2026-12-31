package dev.mhaway.oi.companion.gateway

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

/** BC02: the SECOND authenticated connection — the /api client surface —
 *  used exclusively for the Gateway's EVENT stream.
 *
 *  Why a second connection: the /node device surface carries the
 *  capability protocol (hello/welcome + tool.invoke) and companion-
 *  initiated RPC, but the Gateway's legacy broadcast loop delivers
 *  events ONLY to /api sockets, and the pairing-revoke invalidation
 *  closes the /api connection bound to the device (the use-time gate is
 *  the /node backstop). The conversational companion therefore needs
 *  the event stream for: current activity (sessions.changed,
 *  agents.changed, device.up/device.down) and the revocation signal.
 *
 *  Authority: this connection authenticates with the SAME device secret
 *  as the /node connection (the Gateway's #checkAuth accepts the device
 *  secret on /api and resolves the SAME pairing record) — BOTH
 *  connections remain subject to the SAME current device authority.
 *  Revocation classification is identical (BC03): close 1008 + the
 *  revocation reason => confirmed revocation; any other 1008 => identity
 *  refusal; 401 => auth refusal. */
class ApiEventConnection(
    private val scope: CoroutineScope,
    private val session: CompanionSession,
    private val store: CredentialStore,
) {

    private val http: OkHttpClient = OkHttpClient.Builder()
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    @Volatile
    private var socket: WebSocket? = null

    private var reconnectJob: Job? = null
    private var attempt = 0

    private val _events = MutableSharedFlow<Pair<String, JSONObject>>(extraBufferCapacity = 128)
    val events: SharedFlow<Pair<String, JSONObject>> = _events.asSharedFlow()

    /** Start the event connection. Refused when the session is suspended
     *  (BC03) or when no pairing material exists. */
    fun connect(): Boolean {
        if (session.isSuspended() && session.snapshot.value.state != SessionState.UNPAIRED) {
            return false
        }
        val baseUrl = store.loadBaseUrl()
        val secret = store.loadSecret()
        if (baseUrl.isNullOrEmpty() || secret.isNullOrEmpty()) {
            return false
        }
        openSocket(baseUrl, secret)
        return true
    }

    fun disconnect() {
        reconnectJob?.cancel()
        reconnectJob = null
        val ws = socket
        socket = null
        if (ws != null) {
            try { ws.close(1000, "companion disconnect") } catch (t: Throwable) { /* best-effort */ }
        }
    }

    private fun openSocket(baseUrl: String, secret: String) {
        val httpBase = toHttpBase(baseUrl)
        val encodedSecret = URLEncoder.encode(secret, "UTF-8")
        val request = Request.Builder()
            .url(httpBase + "/api?token=" + encodedSecret)
            .build()
        val ws = http.newWebSocket(request, object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) {
                when (val frame = FrameParser.parse(text)) {
                    is GatewayFrame.Event -> _events.tryEmit(frame.topic to frame.data)
                    // rpc:res frames on this surface are ignored: the
                    // companion issues NO rpc over the event connection
                    // (the /node connection is the only RPC channel).
                    // Malformed/Unknown frames are ignored (RELEASE-PKG-BC03).
                    else -> { /* ignored */ }
                }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                applyCloseClassification(code, reason)
                try { webSocket.close(code, reason) } catch (t: Throwable) { /* best-effort */ }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                val classification = CloseClassifier.classifyClose(code, reason)
                when (classification) {
                    CloseClassification.CONFIRMED_REVOCATION -> {
                        session.markRevoked("the Gateway revoked this pairing (" + reason + ")")
                    }
                    CloseClassification.IDENTITY_OR_AUTH_REFUSAL -> {
                        session.markIdentityRefused("the event connection was refused (" + reason + ") — re-pairing is required")
                    }
                    CloseClassification.TRANSIENT_FAILURE -> {
                        if (!session.isSuspended()) {
                            scheduleReconnect()
                        }
                    }
                    CloseClassification.POLICY_REFUSAL -> { /* defensive no-op */ }
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (response != null && response.code == 401) {
                    session.markIdentityRefused("the event connection was rejected (HTTP 401) — re-pairing is required")
                    return
                }
                if (session.isSuspended()) {
                    return
                }
                scheduleReconnect()
            }
        })
        socket = ws
    }

    private fun applyCloseClassification(code: Int, reason: String) {
        val classification = CloseClassifier.classifyClose(code, reason)
        if (classification == CloseClassification.CONFIRMED_REVOCATION) {
            session.markRevoked("the Gateway revoked this pairing (" + reason + ")")
        } else if (classification == CloseClassification.IDENTITY_OR_AUTH_REFUSAL) {
            session.markIdentityRefused("the event connection was refused (" + reason + ") — re-pairing is required")
        }
    }

    private fun scheduleReconnect() {
        if (reconnectJob?.isActive == true) return
        reconnectJob = scope.launch {
            attempt += 1
            delay(CloseClassifier.backoffMillis(attempt))
            connect()
        }
    }

    private fun toHttpBase(baseUrl: String): String {
        var b = baseUrl.trim().trimEnd('/')
        if (b.startsWith("ws://")) b = "http://" + b.removePrefix("ws://")
        else if (b.startsWith("wss://")) b = "https://" + b.removePrefix("wss://")
        else if (!b.startsWith("http://") && !b.startsWith("https://")) b = "http://" + b
        return b
    }
}
