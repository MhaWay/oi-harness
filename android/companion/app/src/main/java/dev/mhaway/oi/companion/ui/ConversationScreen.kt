package dev.mhaway.oi.companion.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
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
import java.util.concurrent.atomic.AtomicLong

/** The conversation surface (ANDROID-BC08: responsive composer).
 *
 *  - history: chat.history over the authenticated device connection
 *    (read scope) — the ONLY continuity source;
 *  - sending: chat.send (write scope) — the Gateway resolves the
 *    principal from the AUTHENTICATED connection identity, never from a
 *    caller-supplied string;
 *  - cancellation: chat.abort (the governed RPC contract) during an
 *    active generation;
 *  - continuity: the history is re-read after every reconnection; the
 *    draft survives transient drops; the server-side session history is
 *    the continuity source (no local shadow store).
 *
 *  BC08 interaction contract (REV-RELEASE-001-19 §3):
 *
 *   - the submitted message appears IMMEDIATELY as a pending user bubble
 *     (optimistic acceptance — [ConversationComposer.onSubmit] runs
 *     BEFORE the RPC is issued);
 *   - the composer CLEARS after local submission acceptance and the user
 *     CAN KEEP COMPOSING the next message while the turn is active
 *     (the draft field is never gated by the turn state);
 *   - generation progress is visible INDEPENDENT of the composer (the
 *     progress row above the composer: spinner + "Generating..." +
 *     Cancel);
 *   - failed submissions RETAIN recoverable text + an explicit Retry
 *     control (no automatic resend anywhere — not even after a
 *     reconnection);
 *   - reconnection CANNOT duplicate a submitted message: the optimistic
 *     bubbles are reconciled one-to-one against the authoritative
 *     history ([ConversationComposer.reconcile]);
 *   - the ONE-ACTIVE-TURN constraint is PRESERVED: while a turn is
 *     active the send control is disabled (the companion NEVER issues a
 *     second concurrent chat.send; it NEVER silently queues or replays —
 *     the Gateway 'steer'/'queue' modes are NOT used).
 *
 *  Capability invocation after effective revocation is impossible: the
 *  client refuses every call outside the CONNECTED state and the
 *  revocation epoch fence voids any in-flight result. */
@Composable
fun ConversationScreen() {
    val scope = rememberCoroutineScope()
    var composer by remember { mutableStateOf(ComposerState()) }
    var serverEntries by remember { mutableStateOf<List<ChatEntry>>(emptyList()) }
    val listState = rememberLazyListState()
    val snapshot by CompanionGraph.session.snapshot.collectAsState()
    val nextId = remember { AtomicLong(0L) }

    // The authoritative reconciliation: the server history renders
    // verbatim; an optimistic bubble is displayed ONLY while the server
    // history does not yet carry the same user entry (no duplicates —
    // also across a mid-turn reconnection reload).
    val display = remember(serverEntries, composer.outbox) {
        ConversationComposer.reconcile(serverEntries, composer.outbox)
    }

    suspend fun loadHistory() {
        try {
            val params = JSONObject().put("sessionId", "main").put("limit", 100)
            val result = CompanionGraph.client.rpc("chat.history", params, timeoutMs = 15_000)
            val items = result.optJSONArray("items")
            if (items != null) {
                serverEntries = dev.mhaway.oi.companion.gateway.GatewayJson.parseChatHistory(items)
            }
        } catch (t: Throwable) {
            // A transient drop must never wipe the visible history.
            composer = composer.copy(error = t.message)
        }
    }

    /** A chat.message event (the /api event surface AND the /node
     *  scoped-streaming surface): the Gateway broadcasts the user entry
     *  at turn start and the assistant terminal entry at turn
     *  finalization. The event stream is NON-AUTHORITATIVE: entries are
     *  merged incrementally (seq-deduplicated); loadHistory() remains
     *  the final reconciler. There is NO token-level delta on the event
     *  surface — incremental rendering is entry-granular. */
    fun handleChatMessageEvent(data: JSONObject) {
        val entryJson = data.optJSONObject("entry") ?: return
        val dataJson = entryJson.optJSONObject("data") ?: return
        val role = dataJson.optString("role", "")
        val text = dataJson.optString("text", "")
        if (role.isEmpty() || text.isEmpty()) return
        val entry = ChatEntry(
            seq = entryJson.optLong("seq", 0L),
            ts = entryJson.optLong("ts", 0L),
            role = role,
            text = text,
        )
        serverEntries = ConversationComposer.mergeLiveEntry(serverEntries, entry)
    }

    // Load on entry + reload after every reconnection (continuity).
    // The optimistic bubbles survive the reload iff the server history
    // does not carry them yet (reconcile) — NEVER a resend.
    LaunchedEffect(snapshot.state) {
        if (snapshot.state == SessionState.CONNECTED) {
            loadHistory()
        }
    }

    // BC02: live activity over the /api event connection — a session
    // change (e.g. a reply generated on another surface) refreshes the
    // visible history; BC08: chat.message events render incrementally.
    // The event stream is NON-AUTHORITATIVE: it only triggers a re-read
    // through the authorized RPC channel.
    LaunchedEffect(snapshot.state) {
        if (snapshot.state != SessionState.CONNECTED) return@LaunchedEffect
        CompanionGraph.apiEvents.events.collect { (topic, data) ->
            when (topic) {
                "sessions.changed" -> loadHistory()
                "chat.message" -> handleChatMessageEvent(data)
            }
        }
    }

    // BC08: the SAME chat.message handling on the /node connection —
    // under the governed personal composition the calling connection is
    // registered as the scoped streaming recipient, so the turn events
    // may ride the device connection itself.
    LaunchedEffect(snapshot.state) {
        if (snapshot.state != SessionState.CONNECTED) return@LaunchedEffect
        CompanionGraph.client.events.collect { (topic, data) ->
            if (topic == "chat.message") {
                handleChatMessageEvent(data)
            }
        }
    }

    // Keep the newest item visible when the transcript grows.
    LaunchedEffect(display.size) {
        if (display.isNotEmpty()) {
            listState.scrollToItem(display.size - 1)
        }
    }

    fun launchSend(id: Long, text: String) {
        scope.launch {
            try {
                val params = JSONObject()
                    .put("sessionId", "main")
                    .put("message", text.trim())
                CompanionGraph.client.rpc("chat.send", params, timeoutMs = 120_000)
                composer = ConversationComposer.onSendSucceeded(composer, id)
                loadHistory()
            } catch (t: Throwable) {
                val uncertain = t is GatewayTimeout
                composer = ConversationComposer.onSendFailed(composer, id, uncertain)
                composer = composer.copy(error = when (t) {
                    is RevokedException -> "the pairing was revoked — re-pairing required"
                    is ClientNotConnected -> "not connected — the message was NOT sent; it is kept in the conversation with a Retry control"
                    is GatewayTimeout -> "the Gateway did not answer in time — the message MAY have been processed; check the history before retrying"
                    else -> t.message ?: "send failed"
                })
                if (uncertain) {
                    // The user entry may already be in the authoritative
                    // history: reconcile (never auto-resend).
                    loadHistory()
                }
            }
        }
    }

    fun submit(text: String) {
        val id = nextId.incrementAndGet()
        // LOCAL SUBMISSION ACCEPTANCE first: the pending bubble is on
        // screen and the composer cleared BEFORE the RPC is issued.
        composer = ConversationComposer.onSubmit(composer, text, id)
        launchSend(id, text)
    }

    /** EXPLICIT retry of a failed bubble (the ONLY resend path — the
     *  user taps Retry; no automatic resend exists anywhere): the failed
     *  bubble is retired and its RETAINED text is re-submitted as a
     *  fresh submission under the same bubble id. */
    fun retry(id: Long) {
        val message = composer.outbox.find { it.id == id } ?: return
        composer = ConversationComposer.onRetry(composer, id)
        launchSend(id, message.text)
    }

    fun cancelTurn() {
        scope.launch {
            try {
                val params = JSONObject().put("sessionId", "main")
                val result = CompanionGraph.client.rpc("chat.abort", params, timeoutMs = 15_000)
                if (result.optBoolean("ok", false)) {
                    composer = composer.copy(info = "cancellation requested")
                } else {
                    composer = composer.copy(info = "no active turn to cancel")
                }
                // The aborted turn settles the in-flight chat.send: the
                // normal completion path retires the bubble + reloads.
            } catch (t: Throwable) {
                composer = composer.copy(error = t.message ?: "cancellation failed")
            }
        }
    }

    Column(modifier = Modifier.fillMaxSize().padding(8.dp)) {
        LazyColumn(
            state = listState,
            modifier = Modifier.weight(1f).fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            items(display) { item ->
                when (item) {
                    is DisplayEntry.Server -> ConversationBubble(
                        text = item.entry.text,
                        fromUser = item.entry.role == "user",
                        state = null,
                        onRetry = null,
                    )
                    is DisplayEntry.Pending -> {
                        val message = item.message
                        val bubbleState = when (message.state) {
                            OutboxState.PENDING -> null
                            OutboxState.FAILED_NOT_SENT -> "not sent — tap Retry to send it again"
                            OutboxState.FAILED_UNCERTAIN -> "outcome unknown — the message MAY have been processed; check the history before retrying"
                        }
                        ConversationBubble(
                            text = message.text,
                            fromUser = true,
                            state = bubbleState,
                            onRetry = if (message.state == OutboxState.PENDING) null else ({
                                retry(message.id)
                            }),
                        )
                    }
                }
            }
        }
        if (composer.error != null) {
            Text(composer.error!!, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
        }
        if (composer.info != null) {
            Text(composer.info!!, color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.bodySmall)
        }
        // BC08: generation progress is visible INDEPENDENT of the
        // composer — the composer below stays fully usable for drafting
        // the next message while the turn is active.
        if (composer.turnActive) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(top = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                Spacer(Modifier.width(8.dp))
                Text(
                    "Generating...",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.weight(1f),
                )
                OutlinedButton(onClick = { cancelTurn() }) {
                    Text("Cancel")
                }
            }
        }
        Row(
            modifier = Modifier.fillMaxWidth().padding(top = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            OutlinedTextField(
                value = composer.draft,
                onValueChange = { draft ->
                    composer = ConversationComposer.onDraftChanged(composer, draft)
                },
                modifier = Modifier.weight(1f),
                placeholder = { Text("Message...") },
                maxLines = 4,
            )
            Button(
                onClick = {
                    if (!ConversationComposer.canSubmit(composer)) return@Button
                    submit(composer.draft)
                },
                enabled = ConversationComposer.canSubmit(composer),
                modifier = Modifier.padding(start = 8.dp),
            ) {
                Text("Send")
            }
        }
    }
}

/** One transcript bubble: a user or assistant message, with an optional
 *  state line (the optimistic / failed submission states) and an
 *  explicit Retry control (failed submissions ONLY — never automatic). */
@Composable
private fun ConversationBubble(
    text: String,
    fromUser: Boolean,
    state: String?,
    onRetry: (() -> Unit)?,
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = if (fromUser) Arrangement.End else Arrangement.Start,
    ) {
        Surface(
            shape = RoundedCornerShape(12.dp),
            color = if (state != null) {
                MaterialTheme.colorScheme.errorContainer
            } else if (fromUser) {
                MaterialTheme.colorScheme.primaryContainer
            } else {
                MaterialTheme.colorScheme.surfaceVariant
            },
            modifier = Modifier.widthIn(max = 320.dp),
        ) {
            Column(modifier = Modifier.padding(10.dp)) {
                Text(
                    text = text,
                    style = MaterialTheme.typography.bodyMedium,
                )
                if (state != null) {
                    Text(
                        text = state,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onErrorContainer,
                        modifier = Modifier.padding(top = 4.dp),
                    )
                }
                if (onRetry != null) {
                    TextButton(onClick = onRetry) {
                        Text("Retry")
                    }
                }
            }
        }
    }
}
