package dev.mhaway.oi.companion.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import dev.mhaway.oi.companion.CompanionGraph
import dev.mhaway.oi.companion.device.NotificationHelper
import dev.mhaway.oi.companion.gateway.GatewayNotification
import dev.mhaway.oi.companion.gateway.SessionState
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** The notifications surface.
 *
 *  - POST_NOTIFICATIONS state + an explicit request action;
 *  - the notifications the Gateway delivered through the notify tool
 *    (the first working vertical slice of the capability path) are
 *    listed here with their reception time;
 *  - a test notification exercises the local notification path WITHOUT
 *    any Gateway involvement. */
@Composable
fun NotificationsScreen() {
    val context = androidx.compose.ui.platform.LocalContext.current
    val snapshot by CompanionGraph.session.snapshot.collectAsState()
    var received by remember { mutableStateOf<List<GatewayNotification>>(emptyList()) }
    var posted by remember { mutableStateOf(false) }

    // The helper keeps the bounded log of every notification posted
    // through the notify capability; the screen mirrors it while alive.
    val helper = CompanionGraph.notifications
    var mirrored by remember { mutableStateOf<List<GatewayNotification>>(emptyList()) }
    LaunchedEffect(Unit) {
        while (true) {
            kotlinx.coroutines.delay(1_000)
            mirrored = helper.recentNotifications()
        }
    }

    Column(
        modifier = Modifier.fillMaxWidth().padding(12.dp).verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text("Notification permission", style = MaterialTheme.typography.titleMedium)
        val granted = helper.hasPermission()
        Text(if (granted) "POST_NOTIFICATIONS: granted" else "POST_NOTIFICATIONS: NOT granted")
        if (!granted) {
            Text(
                "Without this permission the notify capability refuses (fail closed). Grant it explicitly in the permissions screen.",
                style = MaterialTheme.typography.bodySmall,
            )
        }
        Button(onClick = {
            posted = helper.showGatewayNotification("OI Companion", "Test notification from the companion")
        }) { Text(if (posted) "Test posted" else "Send test notification") }

        Text("Delivered by the Gateway (notify tool)", style = MaterialTheme.typography.titleMedium)
        val all = mirrored + received
        if (all.isEmpty()) {
            Text("none yet", style = MaterialTheme.typography.bodySmall)
        }
        val fmt = remember { SimpleDateFormat("HH:mm:ss", Locale.US) }
        all.forEach { n ->
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(n.title)
                    Text(n.body, style = MaterialTheme.typography.bodySmall)
                }
                Text(fmt.format(Date(n.receivedAtEpochMs)), style = MaterialTheme.typography.bodySmall)
            }
        }
        if (snapshot.state == SessionState.REVOKED) {
            Text(
                "The pairing was revoked: the Gateway can no longer deliver notifications to this device.",
                color = MaterialTheme.colorScheme.error,
            )
        }
    }
}
