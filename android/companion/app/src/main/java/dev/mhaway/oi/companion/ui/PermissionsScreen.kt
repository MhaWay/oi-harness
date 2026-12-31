package dev.mhaway.oi.companion.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import dev.mhaway.oi.companion.CompanionGraph
import dev.mhaway.oi.companion.device.PermissionItem
import dev.mhaway.oi.companion.device.PermissionManager
import dev.mhaway.oi.companion.gateway.GrantRecord
import dev.mhaway.oi.companion.gateway.SessionState
import kotlinx.coroutines.launch
import org.json.JSONObject

/** The permission-management surface.
 *
 *  Two distinct authorities are shown side by side:
 *   1. ANDROID runtime permissions — each request is an EXPLICIT user
 *      action (no silent permission acquisition). A denied permission
 *      makes the corresponding capability refuse (fail closed);
 *   2. GATEWAY grants — the authority the Gateway holds for this device
 *      (grants.list, read scope). Grant REVOCATION is an administrative
 *      act of the desktop owner; the companion shows the current
 *      grants and never claims an authority it does not hold.
 *
 *  After an effective revocation the screen shows the terminal state and
 *  no capability invocation is possible until re-pairing. */
@Composable
fun PermissionsScreen() {
    val context = androidx.compose.ui.platform.LocalContext.current
    val scope = rememberCoroutineScope()
    val snapshot by CompanionGraph.session.snapshot.collectAsState()
    var grants by remember { mutableStateOf<List<GrantRecord>>(emptyList()) }
    var error by remember { mutableStateOf<String?>(null) }
    var permissionStates by remember { mutableStateOf<Map<String, Boolean>>(emptyMap()) }

    fun refreshPermissionStates() {
        permissionStates = PermissionManager.runtimePermissions.associate {
            it.permission to PermissionManager.isGranted(context, it.permission)
        }
    }

    val launchers = PermissionManager.runtimePermissions.associateWith { permission ->
        rememberLauncherForActivityResult(
            contract = ActivityResultContracts.RequestPermission(),
            onResult = { granted ->
                refreshPermissionStates()
                if (!granted) {
                    error = "the user denied " + permission + " — the related capability stays refused"
                }
            },
        )
    }

    suspend fun loadGrants() {
        try {
            val result = CompanionGraph.client.rpc("grants.list", JSONObject(), timeoutMs = 15_000)
            val items = result.optJSONArray("items")
            grants = if (items != null) {
                dev.mhaway.oi.companion.gateway.GatewayJson.parseGrants(items)
            } else {
                emptyList()
            }
            error = null
        } catch (t: Throwable) {
            error = t.message
        }
    }

    LaunchedEffect(snapshot.state, context) {
        refreshPermissionStates()
        if (snapshot.state == SessionState.CONNECTED) loadGrants()
    }

    Column(
        modifier = Modifier.fillMaxWidth().padding(12.dp).verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text("Android permissions", style = MaterialTheme.typography.titleMedium)
        PermissionManager.runtimePermissions.forEach { item ->
            PermissionRow(
                item = item,
                granted = permissionStates[item.permission] == true,
                onRequest = { launchers[item]?.launch(item.permission) },
            )
        }
        Text(
            "Requests are explicit user actions only. A denied permission refuses the related capability (fail closed); it is never acquired silently.",
            style = MaterialTheme.typography.bodySmall,
        )

        Text("Gateway grants (this device)", style = MaterialTheme.typography.titleMedium)
        if (snapshot.state == SessionState.REVOKED) {
            Text(
                "The pairing was revoked: no capability invocation is allowed until you pair again.",
                color = MaterialTheme.colorScheme.error,
            )
        } else if (grants.isEmpty()) {
            Text("no grants recorded yet", style = MaterialTheme.typography.bodySmall)
        } else {
            grants.forEach { g ->
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(g.tool)
                    Text(g.deviceId ?: "", style = MaterialTheme.typography.bodySmall)
                }
            }
        }
        OutlinedButton(
            onClick = { scope.launch { loadGrants() } },
            enabled = snapshot.state == SessionState.CONNECTED,
        ) { Text("Refresh grants") }
        Text(
            "Grant revocation (grants.revoke) and pairing revocation (pairing.revoke) are administrative acts of the desktop owner; this companion does not hold administrative authority.",
            style = MaterialTheme.typography.bodySmall,
        )
        if (error != null) {
            Text(error!!, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
        }
    }
}

@Composable
private fun PermissionRow(
    item: PermissionItem,
    granted: Boolean,
    onRequest: () -> Unit,
) {
    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
        Column(modifier = Modifier.weight(1f)) {
            Text(item.title + (if (granted) " — granted" else " — not granted"))
            Text(item.rationale, style = MaterialTheme.typography.bodySmall)
            Text("Used by: " + item.requiredFor, style = MaterialTheme.typography.bodySmall)
        }
        if (!granted) {
            Button(onClick = onRequest) { Text("Request") }
        }
    }
}
