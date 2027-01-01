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
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.unit.dp
import dev.mhaway.oi.companion.CompanionGraph
import dev.mhaway.oi.companion.gateway.SessionState
import kotlinx.coroutines.launch

/** The pairing surface.
 *
 *  Flow (the REQUIRED vertical integration):
 *   1. the desktop owner generates a pairing invitation on the Gateway
 *      (pairing.create / pairing.code / pairing.qr — a 6-digit code);
 *   2. the companion redeems it through the REAL pairing surface
 *      (POST /pair — pair.redeem) and receives the device id + secret;
 *   3. the secret is stored encrypted and the device connection
 *      (WS /node) is established with the authenticated hello.
 *
 *  The administrative bootstrap credential is NEVER requested and NEVER
 *  transmitted here: the companion must never depend on the desktop-only
 *  loopback bootstrap surface. */
@Composable
fun PairingScreen(
    state: SessionState,
    onPaired: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    var baseUrl by remember { mutableStateOf("") }
    var code by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var notice by remember { mutableStateOf<String?>(null) }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(16.dp)
            .verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        // The ⦾ vector identity on the pairing surface (bundled vector,
        // never a font glyph; readable fallback via contentDescription).
        BrandMark(markSize = 48.dp)
        Text("Pair with your OI Gateway", style = MaterialTheme.typography.headlineSmall)
        when (state) {
            SessionState.REVOKED -> {
                Text(
                    "This pairing was revoked by the Gateway. No capability invocation is allowed with the revoked credential. Ask the desktop owner for a NEW pairing invitation.",
                    color = MaterialTheme.colorScheme.error,
                )
            }
            SessionState.UNAUTHORIZED, SessionState.IDENTITY_REFUSED -> {
                Text(
                    if (state == SessionState.IDENTITY_REFUSED) {
                        "The Gateway refused this connection for an identity or policy reason. This is NOT a confirmed revocation — pair again with a fresh invitation."
                    } else {
                        "The Gateway rejected the stored device credential. Pair again with a fresh invitation."
                    },
                    color = MaterialTheme.colorScheme.error,
                )
            }
            else -> {
                Text(
                    "Create a pairing code on the Gateway (for example with the o-harness pair command on the desktop), then enter it here.",
                )
            }
        }
        OutlinedTextField(
            value = baseUrl,
            onValueChange = { baseUrl = it },
            label = { Text("Gateway address (e.g. http://192.168.1.10:8710)") },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true,
        )
        OutlinedTextField(
            value = code,
            onValueChange = { input ->
                code = input.filter { it.isDigit() }.take(6)
            },
            label = { Text("6-digit pairing code") },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
            modifier = Modifier.fillMaxWidth(),
            singleLine = true,
        )
        if (error != null) {
            Text(error!!, color = MaterialTheme.colorScheme.error)
        }
        if (notice != null) {
            Text(notice!!, color = MaterialTheme.colorScheme.primary)
        }
        Row {
            Button(
                onClick = {
                    if (busy) return@Button
                    busy = true
                    error = null
                    notice = null
                    scope.launch {
                        try {
                            val result = CompanionGraph.client.redeemPairingCode(
                                baseUrl = baseUrl,
                                code = code,
                                deviceName = android.os.Build.BRAND + " " + android.os.Build.MODEL,
                            )
                            notice = "paired as device " + result.deviceId
                            CompanionGraph.connectAll()
                            CompanionGraph.notifications.ensureChannel()
                            CompanionGraph.startCompanionService()
                            onPaired()
                        } catch (t: Throwable) {
                            error = t.message ?: "pairing failed"
                        } finally {
                            busy = false
                        }
                    }
                },
                enabled = !busy && code.length == 6 && baseUrl.isNotBlank(),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(if (busy) "Pairing..." else "Pair")
            }
        }
        Text(
            "Security notes: the pairing secret is stored encrypted on this device and is used only for the Gateway device connection. The companion never transmits the administrative bootstrap credential and never exposes the Gateway to the public internet.",
            style = MaterialTheme.typography.bodySmall,
        )
    }
}
