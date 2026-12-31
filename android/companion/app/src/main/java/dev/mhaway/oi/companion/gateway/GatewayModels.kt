package dev.mhaway.oi.companion.gateway

import org.json.JSONArray
import org.json.JSONObject

/** A tool descriptor offered to the Gateway in the hello frame.
 *  Shape: { name, description, parameters } (the existing OfferedTool
 *  shape consumed by the Gateway tool registry). */
data class ToolDescriptor(
    val name: String,
    val description: String,
    val parameters: JSONObject?,
) {
    fun toJson(): JSONObject {
        val o = JSONObject()
        o.put("name", name)
        o.put("description", description)
        if (parameters != null) o.put("parameters", parameters)
        return o
    }
}

/** A device record as returned by the Gateway devices.list method. */
data class DeviceRecord(
    val id: String,
    val name: String,
    val kind: String,
    val status: String,
    val paired: Boolean,
)

/** A chat entry as returned by the Gateway chat.history method. */
data class ChatEntry(
    val seq: Long,
    val ts: Long,
    val role: String,
    val text: String,
)

/** A permission grant as returned by the Gateway grants.list method. */
data class GrantRecord(
    val tool: String,
    val deviceId: String?,
)

/** A notification received from the Gateway (chat.notify / alert topics). */
data class GatewayNotification(
    val title: String,
    val body: String,
    val receivedAtEpochMs: Long,
)

object GatewayJson {
    fun parseDeviceList(array: JSONArray): List<DeviceRecord> {
        val out = ArrayList<DeviceRecord>(array.length())
        for (i in 0 until array.length()) {
            val o = array.optJSONObject(i) ?: continue
            out.add(
                DeviceRecord(
                    id = o.optString("id", ""),
                    name = o.optString("name", ""),
                    kind = o.optString("kind", ""),
                    status = o.optString("status", ""),
                    paired = o.optBoolean("paired", false),
                )
            )
        }
        return out
    }

    fun parseChatHistory(array: JSONArray): List<ChatEntry> {
        val out = ArrayList<ChatEntry>(array.length())
        for (i in 0 until array.length()) {
            val o = array.optJSONObject(i) ?: continue
            out.add(
                ChatEntry(
                    seq = o.optLong("seq", 0L),
                    ts = o.optLong("ts", 0L),
                    role = o.optString("role", ""),
                    text = o.optString("text", ""),
                )
            )
        }
        return out
    }

    fun parseGrants(array: JSONArray): List<GrantRecord> {
        val out = ArrayList<GrantRecord>(array.length())
        for (i in 0 until array.length()) {
            val o = array.optJSONObject(i) ?: continue
            out.add(
                GrantRecord(
                    tool = o.optString("tool", o.optString("capability", "")),
                    deviceId = o.optString("deviceId").ifEmpty { null },
                )
            )
        }
        return out
    }

    fun buildToolArray(tools: List<ToolDescriptor>): JSONArray {
        val arr = JSONArray()
        for (t in tools) arr.put(t.toJson())
        return arr
    }
}
