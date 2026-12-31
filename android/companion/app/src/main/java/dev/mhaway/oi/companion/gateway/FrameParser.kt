package dev.mhaway.oi.companion.gateway

import org.json.JSONObject

/** The parsed shape of one Gateway frame. Malformed input is a first-class
 *  result (RELEASE-PKG-BC03: malformed Gateway responses are handled,
 *  never crashed on). */
sealed class GatewayFrame {
    data class Welcome(val ok: Boolean, val nodeId: String) : GatewayFrame()
    data class RpcRes(val id: String, val hasError: Boolean, val error: String, val result: Any?) : GatewayFrame()
    data class RpcReq(val id: String, val method: String, val params: JSONObject) : GatewayFrame()
    data class Event(val topic: String, val data: JSONObject) : GatewayFrame()
    data object Unknown : GatewayFrame()
    data object Malformed : GatewayFrame()
}

/** Pure frame parsing (BC05/RELEASE-PKG-BC03: unit-testable). */
object FrameParser {
    fun parse(raw: String): GatewayFrame {
        val msg = try {
            JSONObject(raw)
        } catch (t: Throwable) {
            return GatewayFrame.Malformed
        }
        return when (msg.optString("type")) {
            "welcome" -> GatewayFrame.Welcome(msg.optBoolean("ok", false), msg.optString("nodeId", ""))
            "rpc:res" -> GatewayFrame.RpcRes(
                id = msg.optString("id", ""),
                hasError = msg.has("error") && !msg.isNull("error"),
                error = msg.optString("error", ""),
                result = msg.opt("result"),
            )
            "rpc:req" -> GatewayFrame.RpcReq(
                id = msg.optString("id", ""),
                method = msg.optString("method", ""),
                params = msg.optJSONObject("params") ?: JSONObject(),
            )
            "event" -> GatewayFrame.Event(
                topic = msg.optString("topic", ""),
                data = msg.optJSONObject("data") ?: JSONObject(),
            )
            else -> GatewayFrame.Unknown
        }
    }
}
