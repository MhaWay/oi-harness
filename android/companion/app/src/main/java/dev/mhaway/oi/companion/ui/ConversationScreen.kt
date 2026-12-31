package dev.mhaway.oi.companion.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import dev.mhaway.oi.companion.CompanionGraph
import dev.mhaway.oi.companion.gateway.ChatEntry
import dev.mhaway.oi.companion.gateway.ClientNotConnected
import dev.mhaway.oi.companion.gateway.GatewayTimeout
import dev.mhaway.oi.companion.gateway.RevokedException
import dev.mhaway.oi.companion.gateway.SessionState
import kotlinx.coroutines.launch
import org.json.JSONObject

/** The conversation surface.
 *
 *  - history: chat.history over the authenticated device connection
 *    (read scope);
 *  - sending: chat.send (write scope) — the Gateway resolves the
 *    principal from the AUTHENTICATED connection identity, never from a
 *    caller-supplied string;
 *  - continuity: the history is re-read after every reconnection and the
 *    draft survives transient drops; the server-side session history is
 *    the continuity source (no local shadow store).
 *
 *  Capability invocation after effective revocation is impossible: the
 *  client refuses every call outside the CONNECTED state and the
 *  revocation epoch fence voids any in-flight result. */
@Composable
fun ConversationScreen() {
    val scope = rememberCoroutineScope()
    val entries = remember { mutableStateListOf<ChatEntry>() }
    var draft by remember { mutableStateOf("") }
    var sending by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var info by remember { mutableStateOf<String?>(null) }
    val listState = rememberLazyListState()
    val snapshot by CompanionGraph.session.snapshot.collectAsState()

    suspend fun loadHistory() {
        try {
            val params = JSONObject().put("sessionId", "main").put("limit", 100)
            val result = CompanionGraph.client.rpc("chat.history", params, timeoutMs = 15_000)
            val items = result.optJSONArray("items")
            if (items != null) {
                val parsed = dev.mhaway.oi.companion.gateway.GatewayJson.parseChatHistory(items)
                entries.clear()
                entries.addAll(parsed)
            }
        } catch (t: Throwable) {
            // A transient drop must never wipe the visible history.
            error = t.message
        }
    }

    // Load on entry + reload after every reconnection (continuity).
    LaunchedEffect(snapshot.state) {
        if (snapshot.state == SessionState.CONNECTED) {
            loadHistory()
        }
    }

    // BC02: live activity over the /api event connection — a session
    // change (e.g. a reply generated on another surface) refreshes the
    // visible history. The event stream is NON-AUTHORITATIVE: it only
    // triggers a re-read through the authorized RPC channel.
    LaunchedEffect(snapshot.state) {
        if (snapshot.state != SessionState.CONNECTED) return@LaunchedEffect
        CompanionGraph.apiEvents.events.collect { (topic, _) ->
            if (topic == "sessions.changed") {
                loadHistory()
            }
        }
    }

    Column(modifier = Modifier.fillMaxSize().padding(8.dp)) {
        LazyColumn(
            state = listState,
            modifier = Modifier.weight(1f).fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            items(entries.toList()) { entry ->
                val fromUser = entry.role == "user"
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = if (fromUser) Arrangement.End else Arrangement.Start,
                ) {
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = if (fromUser) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceVariant,
                        modifier = Modifier.widthIn(max = 320.dp),
                    ) {
                        Text(
                            text = entry.text,
                            style = MaterialTheme.typography.bodyMedium,
                            modifier = Modifier.padding(10.dp),
                        )
                    }
                }
            }
        }
        if (error != null) {
            Text(error!!, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
        }
        if (info != null) {
            Text(info!!, color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.bodySmall)
        }
        Row(
            modifier = Modifier.fillMaxWidth().padding(top = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            OutlinedTextField(
                value = draft,
                onValueChange = { draft = it },
                modifier = Modifier.weight(1f),
                placeholder = { Text("Message...") },
                maxLines = 4,
            )
            Button(
                onClick = {
                    if (sending || draft.isBlank()) return@Button
                    val text = draft.trim()
                    sending = true
                    error = null
                    info = null
                    scope.launch {
                        try {
                            val params = JSONObject()
                                .put("sessionId", "main")
                                .put("message", text)
                            val result = CompanionGraph.client.rpc("chat.send", params, timeoutMs = 120_000)
                            draft = ""
                            info = "sent"
                            loadHistory()
                        } catch (t: Throwable) {
                            error = when (t) {
                                is RevokedException -> "the pairing was revoked — re-pairing required"
                                is ClientNotConnected -> "not connected — the message was NOT sent"
                                is GatewayTimeout -> "the Gateway did not answer in time — the message MAY have been processed; check the history before retrying"
                                else -> t.message ?: "send failed"
                            }
                        } finally {
                            sending = false
                        }
                    }
                },
                enabled = !sending && draft.isNotBlank(),
                modifier = Modifier.padding(start = 8.dp),
            ) {
                Text(if (sending) "..." else "Send")
            }
        }
    }
}
