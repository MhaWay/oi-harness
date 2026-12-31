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
import dev.mhaway.oi.companion.gateway.DeviceRecord
import dev.mhaway.oi.companion.gateway.SessionState
import kotlinx.coroutines.launch
import org.json.JSONObject

/** The device-status + pairing-management surface.
 *
 *  - devices.list (read scope) shows the devices the Gateway knows;
 *  - the companion's own pairing identity is displayed (device id +
 *    secret fingerprint only — the secret itself is never shown);
 *  - DISCONNECT is a local, explicit act (close the connection; optional
 *    local credential erasure). Gateway-side pairing REVOKE is an
 *    administrative act (pairing.revoke is admin-scoped) performed by
 *    the desktop owner: the companion never claims an administrative
 *    authority it does not hold. When the owner revokes, the Gateway
 *    closes this device's connection and the session becomes terminal. */
@Composable
fun DevicesScreen() {
    val scope = rememberCoroutineScope()
    val snapshot by CompanionGraph.session.snapshot.collectAsState()
    var devices by remember { mutableStateOf<List<DeviceRecord>>(emptyList()) }
    var status by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var confirmForget by remember { mutableStateOf(false) }

    suspend fun refresh() {
        try {
            val result = CompanionGraph.client.rpc("devices.list", JSONObject(), timeoutMs = 15_000)
            val items = result.optJSONArray("items")
            devices = if (items != null) {
                dev.mhaway.oi.companion.gateway.GatewayJson.parseDeviceList(items)
            } else {
                emptyList()
            }
            error = null
        } catch (t: Throwable) {
            error = t.message
        }
    }

    LaunchedEffect(snapshot.state) {
        if (snapshot.state == SessionState.CONNECTED) refresh()
    }

    Column(
        modifier = Modifier.fillMaxWidth().padding(12.dp).verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text("This device", style = MaterialTheme.typography.titleMedium)
        Text("Device id: " + (snapshot.deviceId ?: "-"))
        Text("Node id: " + (snapshot.nodeId ?: "-"))
        Text("Secret fingerprint: " + (CompanionGraph.store.secretFingerprint() ?: "-"))
        Text(
            "State: " + snapshot.state.name,
            color = if (snapshot.state == SessionState.CONNECTED) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error,
        )

        Text("Gateway devices", style = MaterialTheme.typography.titleMedium)
        if (devices.isEmpty()) {
            Text("no devices listed yet", style = MaterialTheme.typography.bodySmall)
        }
        devices.forEach { d ->
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text(d.name.ifEmpty { d.id } + " (" + d.kind + ")")
                Text(d.status, style = MaterialTheme.typography.bodySmall)
            }
        }
        OutlinedButton(onClick = { scope.launch { refresh() } }) { Text("Refresh") }

        Text("Disconnection", style = MaterialTheme.typography.titleMedium)
        Text(
            "Disconnect closes this device's connection to the Gateway. Forgetting erases the local pairing material. " +
                "Revoking the pairing record on the Gateway side is an administrative act of the desktop owner (pairing.revoke); " +
                "this app does not hold that authority.",
            style = MaterialTheme.typography.bodySmall,
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = {
                CompanionGraph.client.disconnect(forgetLocal = false)
            }) { Text("Disconnect") }
            if (!confirmForget) {
                OutlinedButton(onClick = { confirmForget = true }) { Text("Forget this device...") }
            } else {
                Button(onClick = {
                    confirmForget = false
                    CompanionGraph.client.disconnect(forgetLocal = true)
                }) { Text("Confirm forget") }
                OutlinedButton(onClick = { confirmForget = false }) { Text("Cancel") }
            }
        }
        if (error != null) {
            Text(error!!, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
        }
        if (status != null) {
            Text(status!!, style = MaterialTheme.typography.bodySmall)
        }
    }
}
