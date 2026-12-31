package dev.mhaway.oi.companion.gateway

import android.os.Build
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

/** Raised when a native capability is refused by the companion itself
 *  (missing Android permission, user-selection requirement, unknown tool).
 *  The refusal travels back to the Gateway as an rpc:res error frame. */
class CapabilityRefused(reason: String) : Exception(reason)

/** Raised when the session is not in the CONNECTED state. */
class ClientNotConnected(stateName: String) : Exception("the companion session is not connected (state: " + stateName + ")")

/** Raised when an invocation settles after a revocation fence. */
class RevokedException : Exception("the pairing was revoked; no capability invocation is allowed after effective revocation")

/** Raised when the Gateway does not answer within the deadline. */
class GatewayTimeout(method: String) : Exception("the Gateway did not answer '" + method + "' in time")

/** The native capability surface the companion offers to the Gateway.
 *  Implemented by the device layer (NativeCapabilities). */
interface NativeCapabilityHost {
    suspend fun invoke(tool: String, args: JSONObject): JSONObject
    fun offeredTools(): List<ToolDescriptor>
    suspend fun deviceStatus(): JSONObject
}

/**
 * The authenticated device connection to the OI Gateway.
 *
 * The client speaks ONLY the EXISTING Gateway device protocol (no new
 * protocol is invented):
 *
 *  1. Pairing redemption: POST <base>/pair with { code, name } — the
 *     device pairing flow (pair.redeem). The response carries the device
 *     id and the one-time device secret. The administrative bootstrap
 *     surface (the desktop-only loopback bootstrap) is NEVER contacted:
 *     the companion must never depend on it and never transmit the
 *     administrative bootstrap credential.
 *
 *  2. Device connection: WebSocket upgrade to <base>/node with the device
 *     secret in the Authorization bearer header. This is the DEVICE
 *     surface of the Gateway (the desktop WebUI surface is a different
 *     socket and is not used by the companion).
 *
 *  3. Hello frame: { type: "hello", protocol: 1, name, kind: "mobile",
 *     platform, capabilities, tools, deviceId } — the companion declares
 *     its supported native capabilities and offers its tool descriptors.
 *
 *  4. Welcome frame: { type: "welcome", ok, nodeId, protocol }. The node
 *     identity must equal the pairing device id; a mismatch is an
 *     identity anomaly and the connection is closed fail-closed.
 *
 *  5. Capability invocation (Gateway -> device): { type: "rpc:req", id,
 *     method: "tool.invoke", params: { tool, args } }; the companion
 *     answers with { type: "rpc:res", id, result } or
 *     { type: "rpc:res", id, error }. The Gateway authorizes the tool
 *     against the CURRENT grant + pairing state before dispatch; the
 *     companion additionally enforces its own Android permission gates.
 *     Every native action must satisfy BOTH Android permissions AND the
 *     current Gateway authority.
 *
 *  6. Companion-initiated RPC (device -> Gateway): the same rpc:req /
 *     rpc:res pair (chat.send, chat.history, sessions.list, devices.list,
 *     grants.list).
 *
 *  7. Revocation: the Gateway closes the connection with close code 1008
 *     and the reason "device revoked", and refuses every further
 *     invocation at use time. The client bumps the session revocation
 *     epoch, marks the session REVOKED (terminal) and NEVER reconnects
 *     with the revoked credential. Re-pairing is required.
 */
class GatewayClient(
    private val scope: CoroutineScope,
    private val session: CompanionSession,
    private val store: CredentialStore,
    private val host: NativeCapabilityHost,
) {

    private val http: OkHttpClient = OkHttpClient.Builder()
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    private val pending = ConcurrentHashMap<String, CompletableDeferred<JSONObject>>()
    private val idCounter = AtomicLong(0)

    @Volatile
    private var socket: WebSocket? = null

    private var reconnectJob: Job? = null
    private var welcomeTimeoutJob: Job? = null
    private var attempt = 0

    private val _events = MutableSharedFlow<Pair<String, JSONObject>>(extraBufferCapacity = 128)
    val events: SharedFlow<Pair<String, JSONObject>> = _events.asSharedFlow()

    // ---------------------------------------------------------------- pairing

    /** Redeem a pairing invitation through the REAL pairing surface
     *  (POST /pair — pair.redeem). Returns the device id + secret.
     *  The secret is stored encrypted and is shown nowhere else. */
    suspend fun redeemPairingCode(baseUrl: String, code: String, deviceName: String): PairingResult {
        val httpBase = toHttpBase(baseUrl)
        val body = JSONObject()
            .put("code", code.trim())
            .put("name", deviceName)
        val request = Request.Builder()
            .url(httpBase + "/pair")
            .post(body.toString().toRequestBodyJson())
            .build()
        val response = withContext(Dispatchers.IO) { http.newCall(request).execute() }
        val text = response.body?.string() ?: ""
        val result = PairingResponseParser.parse(response.code, text)
        val normalizedBase = normalizeWsBase(baseUrl)
        store.savePairing(normalizedBase, result.deviceId, result.secret)
        // Re-pairing resets the session to a NEUTRAL state: a prior
        // terminal authorization failure (identity refusal / revoked)
        // must not block the new pairing from connecting (BC03).
        session.update(SessionState.DISCONNECTED, deviceId = result.deviceId, nodeId = null, baseUrl = normalizedBase, lastError = null)
        return result
    }

    // ------------------------------------------------------------- connection

    /** Start (or restart) the device connection. Returns false when the
     *  attempt was refused by the session fence (revoked / unauthorized /
     *  unpaired) — in those cases no connection is made. */
    fun connect(): Boolean {
        val snap = session.snapshot.value
        if (session.isSuspended() && snap.state != SessionState.UNPAIRED) {
            // Terminal authorization failure: no automatic reconnection
            // (BC03). connect() is a no-op until the user re-pairs.
            return false
        }
        val baseUrl = store.loadBaseUrl()
        val secret = store.loadSecret()
        val deviceId = store.loadDeviceId()
        if (baseUrl.isNullOrEmpty() || secret.isNullOrEmpty()) {
            session.update(SessionState.UNPAIRED, deviceId = null, baseUrl = baseUrl)
            return false
        }
        session.update(SessionState.CONNECTING, deviceId = deviceId, baseUrl = baseUrl, lastError = null)
        attempt = 0
        openSocket(baseUrl, secret, deviceId)
        return true
    }

    /** Close the connection. When [forgetLocal] is true the local pairing
     *  material is erased as well (the local half of disconnection). */
    fun disconnect(forgetLocal: Boolean) {
        reconnectJob?.cancel()
        reconnectJob = null
        welcomeTimeoutJob?.cancel()
        failAllPending(ClientNotConnected("disconnected"))
        val ws = socket
        socket = null
        if (ws != null) {
            try { ws.close(1000, "companion disconnect") } catch (t: Throwable) { /* close is best-effort */ }
        }
        if (forgetLocal) {
            store.clear()
            session.update(SessionState.UNPAIRED, deviceId = null, nodeId = null, baseUrl = null, lastError = null)
        } else {
            session.update(SessionState.DISCONNECTED, nodeId = null, lastError = null)
        }
    }

    private fun openSocket(baseUrl: String, secret: String, deviceId: String?) {
        val url = normalizeWsBase(baseUrl) + "/node"
        val request = Request.Builder()
            .url(url)
            .header("Authorization", "Bearer " + secret)
            .build()
        val ws = http.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                if (response.code != 101) {
                    // The Gateway refused the upgrade. BC03 classification:
                    // 401 is an authentication refusal (terminal, no
                    // auto-reconnect); anything else is transient.
                    val classification = CloseClassifier.classifyUpgradeFailure(response.code)
                    if (classification == CloseClassification.IDENTITY_OR_AUTH_REFUSAL) {
                        session.markIdentityRefused("the Gateway refused the upgrade (HTTP " + response.code + ") — re-pairing is required")
                    } else {
                        session.update(SessionState.DISCONNECTED, nodeId = null, lastError = "upgrade refused (HTTP " + response.code + ")")
                        scheduleReconnect()
                    }
                    try { webSocket.close(1008, "upgrade refused") } catch (t: Throwable) { /* best-effort */ }
                    return
                }
                sendHello(webSocket, deviceId)
                welcomeTimeoutJob?.cancel()
                welcomeTimeoutJob = scope.launch {
                    delay(WELCOME_TIMEOUT_MS)
                    // No welcome arrived: treat as a failed handshake.
                    if (session.snapshot.value.state == SessionState.CONNECTING) {
                        try { webSocket.close(1001, "welcome timeout") } catch (t: Throwable) { /* best-effort */ }
                    }
                }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                handleMessage(text)
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                applyCloseClassification(code, reason)
                try { webSocket.close(code, reason) } catch (t: Throwable) { /* best-effort */ }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                welcomeTimeoutJob?.cancel()
                val classification = CloseClassifier.classifyClose(code, reason)
                when (classification) {
                    CloseClassification.CONFIRMED_REVOCATION -> {
                        // The ONLY path that represents a definitive
                        // revoked pairing (BC03).
                        session.markRevoked("the Gateway revoked this pairing (" + reason + ")")
                        failAllPending(RevokedException())
                    }
                    CloseClassification.IDENTITY_OR_AUTH_REFUSAL -> {
                        // 1008 with a NON-revocation reason: identity or
                        // policy refusal — suspended, terminal, NO
                        // reconnection loop (BC03).
                        session.markIdentityRefused("the Gateway refused this connection (" + reason + ") — re-pairing is required")
                        failAllPending(ClientNotConnected("identity or auth refusal"))
                    }
                    CloseClassification.TRANSIENT_FAILURE -> {
                        failAllPending(ClientNotConnected("connection closed"))
                        session.update(SessionState.DISCONNECTED, nodeId = null, lastError = reason.ifEmpty { "connection closed (code " + code + ")" })
                        scheduleReconnect()
                    }
                    CloseClassification.POLICY_REFUSAL -> {
                        // A per-operation policy refusal does not close
                        // the connection; defensive no-op here.
                    }
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                welcomeTimeoutJob?.cancel()
                failAllPending(ClientNotConnected("connection failure"))
                val message = t.message ?: "transport failure"
                if (response != null) {
                    val classification = CloseClassifier.classifyUpgradeFailure(response.code)
                    if (classification == CloseClassification.IDENTITY_OR_AUTH_REFUSAL) {
                        session.markIdentityRefused("the Gateway rejected the device credential (HTTP " + response.code + ") — re-pairing is required")
                        return
                    }
                }
                if (session.isSuspended()) {
                    // Terminal authorization failure: NO automatic
                    // reconnection loop (BC03).
                    return
                }
                session.update(SessionState.DISCONNECTED, nodeId = null, lastError = message)
                scheduleReconnect()
            }
        })
        socket = ws
    }

    private fun sendHello(ws: WebSocket, deviceId: String?) {
        val hello = JSONObject()
        hello.put("type", "hello")
        hello.put("protocol", PROTOCOL_VERSION)
        hello.put("name", Build.BRAND + " " + Build.MODEL)
        hello.put("kind", "mobile")
        hello.put("platform", "android/" + Build.VERSION.SDK_INT)
        hello.put("capabilities", JSONArray(host.offeredTools().map { it.name }))
        hello.put("tools", GatewayJson.buildToolArray(host.offeredTools()))
        if (!deviceId.isNullOrEmpty()) {
            // The claimed identity must equal the authenticated pairing
            // identity (the Gateway refuses substitution).
            hello.put("deviceId", deviceId)
        }
        hello.put("addresses", JSONArray())
        ws.send(hello.toString())
    }

    private fun handleMessage(text: String) {
        when (val frame = FrameParser.parse(text)) {
            is GatewayFrame.Welcome -> handleWelcome(frame)
            is GatewayFrame.RpcRes -> handleRpcRes(frame)
            is GatewayFrame.RpcReq -> handleRpcReq(frame)
            is GatewayFrame.Event -> _events.tryEmit(frame.topic to frame.data)
            // Malformed and Unknown frames are ignored (forward-compatible,
            // never crash — RELEASE-PKG-BC03).
            GatewayFrame.Malformed, GatewayFrame.Unknown -> { /* ignored */ }
        }
    }

    private fun handleWelcome(frame: GatewayFrame.Welcome) {
        welcomeTimeoutJob?.cancel()
        if (!frame.ok) {
            // A refused hello is an identity/auth refusal (BC03) — NOT a
            // durable revocation.
            session.markIdentityRefused("the Gateway refused the hello frame — re-pairing is required")
            socket?.close(1008, "hello refused")
            return
        }
        val nodeId = frame.nodeId
        val pairedId = store.loadDeviceId()
        if (!pairedId.isNullOrEmpty() && nodeId.isNotEmpty() && nodeId != pairedId) {
            // Identity anomaly: fail closed, never operate under a
            // substituted identity. This is an identity refusal (BC03),
            // NOT a durable revocation.
            session.markIdentityRefused("the node identity (" + nodeId + ") does not match the pairing record (" + pairedId + ")")
            socket?.close(1008, "identity mismatch")
            return
        }
        session.markConnected(pairedId, nodeId, store.loadBaseUrl())
        attempt = 0
    }

    private fun handleRpcRes(frame: GatewayFrame.RpcRes) {
        val id = frame.id
        if (id.isEmpty()) return
        val deferred = pending.remove(id) ?: return
        if (frame.hasError) {
            deferred.completeExceptionally(IllegalStateException(frame.error))
        } else {
            val result = frame.result
            val json = when (result) {
                is JSONObject -> result
                is JSONArray -> JSONObject().put("items", result)
                null -> JSONObject()
                else -> JSONObject().put("value", result.toString())
            }
            deferred.complete(json)
        }
    }

    private fun handleRpcReq(frame: GatewayFrame.RpcReq) {
        val id = frame.id
        val method = frame.method
        val params = frame.params
        if (id.isEmpty()) return
        scope.launch {
            val outcome = runCatching { dispatchDeviceMethod(method, params) }
            val resFrame = JSONObject().put("type", "rpc:res").put("id", id)
            outcome.fold(
                onSuccess = { resFrame.put("result", it) },
                onFailure = { resFrame.put("error", it.message ?: "device error") },
            )
            val ws = socket
            if (ws != null) {
                try { ws.send(resFrame.toString()) } catch (t: Throwable) { /* the connection is gone; the Gateway times the call out */ }
            }
        }
    }

    /** The methods the companion serves on the device surface. Every
     *  other method is REFUSED explicitly: the companion exposes no shell
     *  and no filesystem write (release security boundaries). */
    private suspend fun dispatchDeviceMethod(method: String, params: JSONObject): JSONObject {
        // BC03: EVERY authorization failure suspends protected
        // functionality — no capability is served outside the CONNECTED
        // state (the use-time fence; the Gateway's own use-time gate is
        // the authoritative backstop).
        if (session.isSuspended()) {
            throw CapabilityRefused("the session is suspended (" + session.snapshot.value.state.name + ") — no capability invocation is allowed")
        }
        return when (method) {
            "tool.invoke" -> {
                val tool = params.optString("tool", "")
                if (tool.isEmpty()) throw CapabilityRefused("tool.invoke: no tool name given")
                val args = params.optJSONObject("args") ?: JSONObject()
                host.invoke(tool, args)
            }
            "ping" -> JSONObject().put("ok", true).put("ts", System.currentTimeMillis())
            "device.info", "info" -> host.deviceStatus()
            "status" -> {
                val snap = session.snapshot.value
                JSONObject()
                    .put("state", snap.state.name)
                    .put("nodeId", snap.nodeId ?: "")
                    .put("revocationEpoch", snap.revocationEpoch)
            }
            "exec", "fs.read", "fs.write" -> throw CapabilityRefused(
                "method '" + method + "' is refused: the companion serves no shell and no filesystem access (release security boundaries)"
            )
            else -> throw CapabilityRefused("the companion does not serve method '" + method + "'")
        }
    }

    // --------------------------------------------------------- outgoing RPC

    /** Issue a companion-initiated RPC over the device connection and
     *  await the Gateway answer. The revocation epoch is checked before
     *  the call and again after the answer: an invocation that spans a
     *  revocation NEVER delivers its result. */
    suspend fun rpc(method: String, params: JSONObject, timeoutMs: Long = 15_000): JSONObject {
        val snap = session.snapshot.value
        if (snap.state != SessionState.CONNECTED) throw ClientNotConnected(snap.state.name)
        val epochAtCall = session.epoch()
        val id = "c" + idCounter.incrementAndGet()
        val deferred = CompletableDeferred<JSONObject>()
        pending[id] = deferred
        val frame = JSONObject()
            .put("type", "rpc:req")
            .put("id", id)
            .put("method", method)
            .put("params", params)
        val ws = socket
        if (ws == null) {
            pending.remove(id)
            throw ClientNotConnected(snap.state.name)
        }
        val sent = try { ws.send(frame.toString()) } catch (t: Throwable) { false }
        if (!sent) {
            pending.remove(id)
            throw ClientNotConnected("the connection closed before the request left")
        }
        val result = withTimeoutOrNull(timeoutMs) { deferred.await() }
        if (result == null) {
            pending.remove(id)
            throw GatewayTimeout(method)
        }
        if (session.epoch() != epochAtCall) {
            throw RevokedException()
        }
        return result
    }

    // ------------------------------------------------------------- internals

    private fun applyCloseClassification(code: Int, reason: String) {
        val classification = CloseClassifier.classifyClose(code, reason)
        if (classification == CloseClassification.CONFIRMED_REVOCATION) {
            session.markRevoked("the Gateway revoked this pairing (" + reason + ")")
            failAllPending(RevokedException())
        } else if (classification == CloseClassification.IDENTITY_OR_AUTH_REFUSAL) {
            session.markIdentityRefused("the Gateway refused this connection (" + reason + ") — re-pairing is required")
            failAllPending(ClientNotConnected("identity or auth refusal"))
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

    private fun failAllPending(cause: Exception) {
        val drain = pending.entries.toList()
        pending.clear()
        for (e in drain) {
            e.value.completeExceptionally(cause)
        }
    }

    private companion object {
        const val PROTOCOL_VERSION = 1
        const val WELCOME_TIMEOUT_MS = 6_000L

        fun normalizeWsBase(baseUrl: String): String {
            var b = baseUrl.trim().trimEnd('/')
            if (b.startsWith("http://")) b = "ws://" + b.removePrefix("http://")
            else if (b.startsWith("https://")) b = "wss://" + b.removePrefix("https://")
            else if (!b.startsWith("ws://") && !b.startsWith("wss://")) b = "ws://" + b
            return b
        }

        fun toHttpBase(baseUrl: String): String {
            var b = baseUrl.trim().trimEnd('/')
            if (b.startsWith("ws://")) b = "http://" + b.removePrefix("ws://")
            else if (b.startsWith("wss://")) b = "https://" + b.removePrefix("wss://")
            else if (!b.startsWith("http://") && !b.startsWith("https://")) b = "http://" + b
            return b
        }

        fun String.toRequestBodyJson(): okhttp3.RequestBody {
            return okhttp3.RequestBody.create(
                "application/json".toMediaTypeOrNull(),
                this,
            )
        }
    }
}

/** The outcome of a pairing redemption. */
data class PairingResult(val deviceId: String, val secret: String)
