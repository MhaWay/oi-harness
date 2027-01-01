package dev.mhaway.oi.companion.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.ui.Alignment
import androidx.compose.ui.unit.dp
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Chat
import androidx.compose.material.icons.filled.Devices
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import dev.mhaway.oi.companion.CompanionGraph
import dev.mhaway.oi.companion.R
import dev.mhaway.oi.companion.gateway.SessionState

/** The six companion surfaces: conversation, devices, permissions,
 *  notifications, files, about. Pairing replaces the whole app when no
 *  pairing material exists or the session is terminal (revoked /
 *  unauthorized). */
private enum class Tab(val label: String) {
    CONVERSATION("Chat"),
    DEVICES("Devices"),
    PERMISSIONS("Permissions"),
    NOTIFICATIONS("Alerts"),
    FILES("Files"),
    ABOUT("About"),
}

/** The bottom-navigation icon per tab (Material icons). */
private fun Tab.icon() = when (this) {
    Tab.CONVERSATION -> Icons.AutoMirrored.Filled.Chat
    Tab.DEVICES -> Icons.Filled.Devices
    Tab.PERMISSIONS -> Icons.Filled.Lock
    Tab.NOTIFICATIONS -> Icons.Filled.Notifications
    Tab.FILES -> Icons.Filled.Folder
    Tab.ABOUT -> Icons.Filled.Info
}

/** The six companion surfaces: conversation, devices, permissions,
 *  notifications, files, about. Pairing replaces the whole app when no
 *  pairing material exists or the session is terminal (revoked /
 *  unauthorized). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AppRoot() {
    val snapshot by CompanionGraph.session.snapshot.collectAsState()
    var tab by remember { mutableStateOf(Tab.CONVERSATION) }

    val state = snapshot.state
    if (state == SessionState.UNPAIRED || state == SessionState.REVOKED ||
        state == SessionState.UNAUTHORIZED || state == SessionState.IDENTITY_REFUSED
    ) {
        PairingScreen(
            state = state,
            onPaired = { tab = Tab.CONVERSATION },
        )
        return
    }

    val productName = LocalContext.current.getString(R.string.product_name)

    Scaffold(
        topBar = {
            // The in-app header: the bundled ⦾ vector identity (never a
            // font glyph) + the readable product name.
            TopAppBar(
                title = {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        BrandMark(markSize = 28.dp)
                        Spacer(Modifier.width(8.dp))
                        Text(productName)
                    }
                },
            )
        },
        bottomBar = {
            NavigationBar {
                Tab.entries.forEach { entry ->
                    NavigationBarItem(
                        selected = tab == entry,
                        onClick = { tab = entry },
                        icon = { Icon(imageVector = entry.icon(), contentDescription = entry.label) },
                        label = { Text(entry.label) },
                    )
                }
            }
        },
    ) { padding ->
        Column(modifier = Modifier.padding(padding)) {
            ConnectionStateBar(snapshot)
            when (tab) {
                Tab.CONVERSATION -> ConversationScreen()
                Tab.DEVICES -> DevicesScreen()
                Tab.PERMISSIONS -> PermissionsScreen()
                Tab.NOTIFICATIONS -> NotificationsScreen()
                Tab.FILES -> FilesScreen()
                Tab.ABOUT -> AboutScreen()
            }
        }
    }
}

@Composable
private fun ConnectionStateBar(snapshot: dev.mhaway.oi.companion.gateway.SessionSnapshot) {
    val color = when (snapshot.state) {
        SessionState.CONNECTED -> MaterialTheme.colorScheme.primary
        SessionState.CONNECTING -> MaterialTheme.colorScheme.tertiary
        else -> MaterialTheme.colorScheme.error
    }
    val label = when (snapshot.state) {
        SessionState.CONNECTED -> "connected"
        SessionState.CONNECTING -> "connecting..."
        SessionState.DISCONNECTED -> "disconnected — reconnecting"
        SessionState.UNAUTHORIZED -> "credential rejected — re-pairing required"
        SessionState.IDENTITY_REFUSED -> "connection refused (identity/policy) — re-pairing required"
        SessionState.REVOKED -> "pairing revoked"
        SessionState.UNPAIRED -> "not paired"
    }
    Text(
        text = label + (snapshot.lastError?.let { " (" + it + ")" } ?: ""),
        color = color,
        style = MaterialTheme.typography.bodySmall,
        modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp),
    )
}
