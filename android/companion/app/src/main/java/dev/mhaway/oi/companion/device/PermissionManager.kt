package dev.mhaway.oi.companion.device

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import androidx.core.content.ContextCompat

/** One runtime permission the companion may need, with the user-facing
 *  rationale. The companion NEVER requests a permission silently: every
 *  request originates from an explicit user action in the permission
 *  screen (release security boundaries: no silent permission
 *  acquisition). */
data class PermissionItem(
    val permission: String,
    val title: String,
    val rationale: String,
    val requiredFor: String,
)

object PermissionManager {

    val runtimePermissions: List<PermissionItem> = listOf(
        PermissionItem(
            permission = Manifest.permission.POST_NOTIFICATIONS,
            title = "Notifications",
            rationale = "Shows the notifications the Gateway delivers through the notify capability.",
            requiredFor = "notify tool",
        ),
        PermissionItem(
            permission = Manifest.permission.CAMERA,
            title = "Camera",
            rationale = "Enables the camera capture capability. The camera stays off until you grant this; a capture happens only when the Gateway invokes the tool.",
            requiredFor = "camera.capture tool",
        ),
        PermissionItem(
            permission = Manifest.permission.READ_MEDIA_IMAGES,
            title = "Photos",
            rationale = "Lets you pick an image for the file.read capability. Only documents YOU pick are ever readable; the companion never enumerates the filesystem.",
            requiredFor = "file.read tool",
        ),
    )

    fun isGranted(context: Context, permission: String): Boolean {
        return ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED
    }
}
