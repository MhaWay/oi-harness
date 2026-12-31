package dev.mhaway.oi.companion.device

/** Pure decision logic for the notify capability (BC04/RELEASE-PKG-BC03:
 *  capability permission denial is unit-testable). Three distinct
 *  outcomes: allowed, permission refusal, capability unavailable. */
sealed class NotifyDecision {
    data object Allowed : NotifyDecision()
    data class Refused(val reason: String) : NotifyDecision()
}

object CapabilityPolicy {
    fun notifyDecision(permissionGranted: Boolean, notificationsEnabled: Boolean): NotifyDecision {
        if (!permissionGranted) {
            return NotifyDecision.Refused(
                "the POST_NOTIFICATIONS permission is not granted — the user must grant it in the companion permission screen (no silent permission acquisition)"
            )
        }
        if (!notificationsEnabled) {
            return NotifyDecision.Refused("app notifications are disabled by the user — the notify capability is unavailable")
        }
        return NotifyDecision.Allowed
    }
}
