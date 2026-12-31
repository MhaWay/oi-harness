package dev.mhaway.oi.companion.device

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.util.Base64
import androidx.core.content.ContextCompat
import dev.mhaway.oi.companion.gateway.CapabilityRefused
import dev.mhaway.oi.companion.gateway.NativeCapabilityHost
import dev.mhaway.oi.companion.gateway.ToolDescriptor
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject

/** The native capability surface offered to the Gateway.
 *
 *  First working vertical slice: "notify" — an authorized, reversible
 *  native action (a notification the user can dismiss). The camera and
 *  file capabilities exist but are gated: each one requires BOTH the
 *  Android runtime permission AND the Gateway-side authorization (the
 *  Gateway checks the grant before it dispatches tool.invoke; the
 *  companion checks its own permissions here — every native action must
 *  satisfy both).
 *
 *  The companion serves NO shell and NO filesystem write: those methods
 *  are refused explicitly at the protocol boundary. */
class NativeCapabilities(
    private val context: Context,
    private val notifications: NotificationHelper,
) : NativeCapabilityHost {

    override fun offeredTools(): List<ToolDescriptor> = listOf(
        ToolDescriptor(
            name = "notify",
            description = "Show a notification on the phone. Args: {title?: string, body?: string}. Reversible: the user can dismiss it.",
            parameters = JSONObject("""{"type":"object","properties":{"title":{"type":"string"},"body":{"type":"string"}}}"""),
        ),
        ToolDescriptor(
            name = "camera.capture",
            description = "Capture ONE photo with the phone camera and return it as base64 JPEG. Requires the CAMERA permission granted by the user. Args: {}",
            parameters = JSONObject("""{"type":"object","properties":{}}"""),
        ),
        ToolDescriptor(
            name = "battery.get",
            description = "Return the battery level percent. Args: {}",
            parameters = JSONObject("""{"type":"object","properties":{}}"""),
        ),
        ToolDescriptor(
            name = "device.info",
            description = "Return model, manufacturer, Android release and battery state. Args: {}",
            parameters = JSONObject("""{"type":"object","properties":{}}"""),
        ),
        ToolDescriptor(
            name = "file.read",
            description = "Read ONE image or text document the user explicitly picked in the companion. Requires the user pick (no filesystem enumeration). Args: {uri: string}",
            parameters = JSONObject("""{"type":"object","properties":{"uri":{"type":"string"}},"required":["uri"]}"""),
        ),
    )

    override suspend fun invoke(tool: String, args: JSONObject): JSONObject {
        return when (tool) {
            "notify" -> invokeNotify(args)
            "camera.capture" -> invokeCamera()
            "battery.get" -> DeviceActions.batteryStatus(context)
            "device.info" -> DeviceActions.deviceStatus(context)
            "file.read" -> invokeFileRead(args)
            else -> throw CapabilityRefused("the companion does not serve the tool '" + tool + "'")
        }
    }

    override suspend fun deviceStatus(): JSONObject {
        return DeviceActions.deviceStatus(context)
    }

    private fun invokeNotify(args: JSONObject): JSONObject {
        // BC04: the notification outcome is reported as a VALIDATED
        // POSITIVE native result. Three failure classes are distinguished
        // (each an explicit refusal, never a silent success):
        //  1. permission refusal (POST_NOTIFICATIONS not granted);
        //  2. capability unavailable (the user turned app notifications
        //     off);
        //  3. submission failure (the Android submit threw).
        when (val decision = CapabilityPolicy.notifyDecision(
            permissionGranted = notifications.hasPermission(),
            notificationsEnabled = notifications.areNotificationsEnabled(),
        )) {
            is NotifyDecision.Allowed -> { /* proceed */ }
            is NotifyDecision.Refused -> throw CapabilityRefused(decision.reason)
        }
        val title = args.optString("title", "OI")
        val body = args.optString("body", "")
        val posted = notifications.showGatewayNotification(title, body)
        if (!posted) {
            throw CapabilityRefused("the notification could not be submitted to Android")
        }
        // "submitted" is the verified fact about the Android submission.
        // "userSeen" is EXPLICITLY not claimed: a notification submitted
        // to Android is NOT a notification the user saw (BC04). The
        // companion NEVER auto-repeats a potentially completed operation:
        // there is no retry path here — a lost response stays uncertain
        // on the Gateway side (the use-time effect state), and the
        // revocation epoch fence prevents any replay across sessions.
        return JSONObject()
            .put("ok", true)
            .put("delivered", true)
            .put("submitted", true)
            .put("userSeen", "unknown")
    }

    private suspend fun invokeCamera(): JSONObject {
        val granted = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.CAMERA,
        ) == PackageManager.PERMISSION_GRANTED
        if (!granted) {
            throw CapabilityRefused(
                "the CAMERA permission is not granted — the camera stays off until the user grants it (no silent permission acquisition)"
            )
        }
        val owner = CameraCaptureOwner.current()
            ?: throw CapabilityRefused("the camera requires the companion service to be running")
        val bytes = CameraCapture.capture(owner, context)
        val encoded = Base64.encodeToString(bytes, Base64.NO_WRAP)
        return JSONObject()
            .put("image", encoded)
            .put("format", "jpeg")
            .put("bytes", bytes.size)
    }

    private suspend fun invokeFileRead(args: JSONObject): JSONObject {
        val rawUri = args.optString("uri", "")
        if (rawUri.isEmpty()) throw CapabilityRefused("file.read: no uri given")
        val uri = android.net.Uri.parse(rawUri)
        val (name, bytes) = withContext(Dispatchers.IO) {
            DeviceActions.readPickedDocument(context, uri)
        }
        val encoded = Base64.encodeToString(bytes, Base64.NO_WRAP)
        return JSONObject()
            .put("name", name)
            .put("bytes", bytes.size)
            .put("content", encoded)
            .put("format", "base64")
    }

    /** The tool names advertised in the hello frame. */
    fun toolNames(): List<String> = offeredTools().map { it.name }
}

/** CameraCaptureOwner: the LifecycleService that owns the CameraX binding.
 *  The service registers itself here at creation so capability invocations
 *  can bind the camera use case to a real lifecycle. */
object CameraCaptureOwner {
    @Volatile
    var owner: androidx.lifecycle.LifecycleOwner? = null
        private set

    fun current(): androidx.lifecycle.LifecycleOwner? = owner

    fun register(o: androidx.lifecycle.LifecycleOwner) { owner = o }

    fun clear() { owner = null }
}