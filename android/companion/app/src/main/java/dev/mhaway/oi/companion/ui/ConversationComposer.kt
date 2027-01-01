package dev.mhaway.oi.companion.ui

import dev.mhaway.oi.companion.gateway.ChatEntry

/** ANDROID-BC08 — the conversation composer state machine.
 *
 *  PURE Kotlin (no Android / Compose / Gateway dependencies): the whole
 *  submission lifecycle is expressed as pure state transitions so it is
 *  unit-testable on the JVM (ConversationComposerTest) and so the
 *  Compose layer stays a thin renderer of [ComposerState].
 *
 *  The model enforces the reviewer contract (REV-RELEASE-001-19 §3):
 *
 *   - the submitted message appears IMMEDIATELY as a pending user bubble
 *     (optimistic acceptance: [onSubmit] clears the draft and appends the
 *     bubble BEFORE the RPC is issued);
 *   - the composer CLEARS after local submission acceptance;
 *   - the user CAN BEGIN COMPOSING the next message while a turn is
 *     active ([ComposerState.draft] is independent of [turnActive]; only
 *     the send CONTROL is gated by [canSubmit]);
 *   - the runtime's ONE-ACTIVE-TURN constraint is PRESERVED: [canSubmit]
 *     is false while a turn is active — the companion NEVER silently
 *     queues or replays a second message (the Gateway's default 'steer'
 *     mode is NOT used by the companion; a second concurrent send is
 *     refused locally, explicitly, by the disabled control);
 *   - failed submissions RETAIN recoverable text ([OutboxMessage.text]
 *     survives every failure) + an explicit retry control
 *     ([onRetry] is user-initiated ONLY — no automatic resend anywhere);
 *   - reconnection CANNOT duplicate a submitted message: [reconcile]
 *     treats the server history as the ONLY continuity source and
 *     consumes an optimistic bubble only when the authoritative history
 *     carries the SAME user entry (one-to-one, by text). */

/** The lifecycle state of an optimistically submitted message. */
enum class OutboxState {
    /** The send RPC is in flight (the turn is active server-side). */
    PENDING,

    /** The send failed BEFORE the Gateway accepted it — the message was
     *  NOT sent. The text is retained; an explicit retry is offered. */
    FAILED_NOT_SENT,

    /** The send outcome is UNKNOWN (e.g. the Gateway deadline expired):
     *  the message MAY have been processed. Never auto-retried; the
     *  retry stays an explicit user decision. */
    FAILED_UNCERTAIN,
}

/** An optimistically submitted message held by the composer. */
data class OutboxMessage(
    val id: Long,
    val text: String,
    val state: OutboxState,
)

/** One visible transcript item: either an authoritative server entry or
 *  an optimistic outbox bubble. */
sealed interface DisplayEntry {
    data class Server(val entry: ChatEntry) : DisplayEntry
    data class Pending(val message: OutboxMessage) : DisplayEntry
}

/** The complete composer state (pure data; the Compose layer renders it).
 *
 *  [draft] is ALWAYS editable — an active turn never blocks composing
 *  the next message. [turnActive] gates ONLY the send control. */
data class ComposerState(
    val draft: String = "",
    val turnActive: Boolean = false,
    val outbox: List<OutboxMessage> = emptyList(),
    val error: String? = null,
    val info: String? = null,
)

/** The pure transition functions of the composer state machine. */
object ConversationComposer {

    /** The send control is enabled ONLY when NO turn is active and the
     *  draft is non-blank. Drafting is never gated by [turnActive]. */
    fun canSubmit(state: ComposerState): Boolean =
        !state.turnActive && state.draft.isNotBlank()

    /** Drafting: always allowed, independent of the turn state. */
    fun onDraftChanged(state: ComposerState, draft: String): ComposerState =
        state.copy(draft = draft)

    /** LOCAL SUBMISSION ACCEPTANCE: the draft clears, the optimistic
     *  pending bubble appears, the turn becomes active. The RPC is
     *  issued by the caller AFTER this transition (the bubble is on
     *  screen before the first frame leaves). */
    fun onSubmit(state: ComposerState, messageText: String, id: Long): ComposerState {
        val text = messageText.trim()
        return state.copy(
            draft = "",
            turnActive = true,
            error = null,
            info = null,
            outbox = state.outbox + OutboxMessage(id, text, OutboxState.PENDING),
        )
    }

    /** The send RPC succeeded: the turn is over. The optimistic bubble is
     *  removed; the authoritative history (re-read by the caller) carries
     *  the entry — [reconcile] guarantees no duplicate either way. */
    fun onSendSucceeded(state: ComposerState, id: Long): ComposerState =
        state.copy(
            turnActive = false,
            outbox = state.outbox.filterNot { it.id == id },
        )

    /** The send failed. [uncertain] marks an UNKNOWN outcome (the
     *  Gateway deadline expired): the text is RETAINED for recovery and
     *  the retry stays an explicit user decision. */
    fun onSendFailed(state: ComposerState, id: Long, uncertain: Boolean): ComposerState =
        state.copy(
            turnActive = false,
            outbox = state.outbox.map {
                if (it.id == id) {
                    it.copy(state = if (uncertain) OutboxState.FAILED_UNCERTAIN else OutboxState.FAILED_NOT_SENT)
                } else {
                    it
                }
            },
        )

    /** The bubble's turn was cancelled: the aborted turn settles the
     *  send RPC (the Gateway resolves it with the terminal stop reason);
     *  the bubble is retired like a successful send — the authoritative
     *  history carries the aborted terminal entry. */
    fun onTurnCancelled(state: ComposerState, id: Long): ComposerState =
        onSendSucceeded(state, id)

    /** EXPLICIT retry of a failed bubble: the bubble is removed and its
     *  retained text is re-submitted as a fresh submission. This is the
     *  ONLY path that ever resends a message — user-initiated ONLY. */
    fun onRetry(state: ComposerState, id: Long): ComposerState {
        val message = state.outbox.find { it.id == id } ?: return state
        val withoutBubble = state.copy(outbox = state.outbox.filterNot { it.id == id })
        return onSubmit(withoutBubble, message.text, id)
    }

    /** The AUTHORITATIVE reconciliation: the server history is the ONLY
     *  continuity source. An optimistic bubble is displayed ONLY while
     *  the server history does NOT yet carry the same user entry. One
     *  server entry consumes AT MOST ONE optimistic bubble (same text,
     *  matched one-to-one) — a submitted message can NEVER appear
     *  twice, even across a reconnection that reloads mid-turn. */
    fun reconcile(server: List<ChatEntry>, outbox: List<OutboxMessage>): List<DisplayEntry> {
        val userTextCounts = HashMap<String, Int>()
        for (entry in server) {
            if (entry.role == "user") {
                userTextCounts[entry.text] = (userTextCounts[entry.text] ?: 0) + 1
            }
        }
        val out = ArrayList<DisplayEntry>(server.size + outbox.size)
        for (entry in server) {
            out.add(DisplayEntry.Server(entry))
        }
        for (message in outbox) {
            val remaining = userTextCounts[message.text] ?: 0
            if (remaining > 0) {
                userTextCounts[message.text] = remaining - 1
            } else {
                out.add(DisplayEntry.Pending(message))
            }
        }
        return out
    }

    /** INCREMENTAL rendering: a live entry (a chat.message event — the
     *  Gateway broadcasts the user entry at turn start and the assistant
     *  terminal entry at turn finalization; there is NO token-level
     *  delta on the event surface) is appended when it advances the
     *  transcript. An entry that is already present (same seq) or stale
     *  (seq below the transcript tail) is NEVER appended twice; the
     *  authoritative loadHistory() remains the final reconciler. */
    fun mergeLiveEntry(entries: List<ChatEntry>, incoming: ChatEntry): List<ChatEntry> {
        for (existing in entries) {
            if (existing.seq == incoming.seq && existing.role == incoming.role && existing.text == incoming.text) {
                return entries
            }
        }
        val tailSeq = entries.lastOrNull()?.seq ?: Long.MIN_VALUE
        if (incoming.seq != 0L && incoming.seq <= tailSeq) {
            return entries
        }
        return entries + incoming
    }
}
