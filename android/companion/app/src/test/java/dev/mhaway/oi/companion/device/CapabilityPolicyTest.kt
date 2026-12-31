package dev.mhaway.oi.companion.device

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** RELEASE-PKG-BC03: capability permission denial — the three distinct
 *  outcomes of the notify capability decision. */
class CapabilityPolicyTest {

    @Test
    fun grantedPermissionAndEnabledNotificationsAllow() {
        val decision = CapabilityPolicy.notifyDecision(permissionGranted = true, notificationsEnabled = true)
        assertTrue(decision is NotifyDecision.Allowed)
    }

    @Test
    fun missingPermissionRefusesExplicitly() {
        val decision = CapabilityPolicy.notifyDecision(permissionGranted = false, notificationsEnabled = true)
        assertTrue(decision is NotifyDecision.Refused)
        val reason = (decision as NotifyDecision.Refused).reason
        assertTrue(reason.contains("POST_NOTIFICATIONS"))
        assertTrue(reason.contains("no silent permission acquisition"))
    }

    @Test
    fun disabledAppNotificationsRefuseAsUnavailable() {
        val decision = CapabilityPolicy.notifyDecision(permissionGranted = true, notificationsEnabled = false)
        assertTrue(decision is NotifyDecision.Refused)
        val reason = (decision as NotifyDecision.Refused).reason
        assertTrue(reason.contains("disabled by the user"))
    }

    @Test
    fun permissionRefusalTakesPrecedenceOverDisabledNotifications() {
        val decision = CapabilityPolicy.notifyDecision(permissionGranted = false, notificationsEnabled = false)
        assertTrue(decision is NotifyDecision.Refused)
        assertTrue((decision as NotifyDecision.Refused).reason.contains("POST_NOTIFICATIONS"))
    }
}
