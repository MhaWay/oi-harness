package dev.mhaway.oi.companion.ui

import dev.mhaway.oi.companion.gateway.ChatEntry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** ANDROID-BC08: the composer state machine witnesses.
 *
 *  Each test maps to one reviewer-contract item (REV-RELEASE-001-19 §3):
 *  immediate optimistic acceptance, composer clear, drafting during an
 *  active turn, retained recoverable text + explicit retry, the
 *  one-to-one reconciliation (no duplicate across a reconnection), and
 *  the seq-deduplicated incremental merge. */
class ConversationComposerTest {

    private fun entry(seq: Long, role: String, text: String) = ChatEntry(seq = seq, ts = seq, role = role, text = text)

    // -- the send control gate: one active turn, drafting never blocked

    @Test
    fun sendIsRefusedWhileATurnIsActiveButDraftingStaysAvailable() {
        val idle = ComposerState(draft = "hello")
        assertTrue(ConversationComposer.canSubmit(idle))

        val active = idle.copy(turnActive = true)
        assertFalse(ConversationComposer.canSubmit(active))

        // drafting is independent of the turn state: the user CAN begin
        // composing the next message while the turn is active.
        val drafted = ConversationComposer.onDraftChanged(active, "the next message")
        assertEquals("the next message", drafted.draft)
        assertTrue(drafted.turnActive)
        assertFalse(ConversationComposer.canSubmit(drafted))
    }

    @Test
    fun sendRequiresANonBlankDraft() {
        assertFalse(ConversationComposer.canSubmit(ComposerState(draft = "   ")))
        assertFalse(ConversationComposer.canSubmit(ComposerState(draft = "")))
    }

    // -- optimistic acceptance: the bubble appears BEFORE the RPC

    @Test
    fun submissionAcceptanceClearsTheDraftAndShowsThePendingBubble() {
        val state = ComposerState(draft = "  hello world  ")
        val accepted = ConversationComposer.onSubmit(state, "  hello world  ", id = 1L)

        // the composer CLEARS after local submission acceptance; the
        // text is trimmed into the bubble.
        assertEquals("", accepted.draft)
        assertEquals(1, accepted.outbox.size)
        assertEquals("hello world", accepted.outbox[0].text)
        assertEquals(OutboxState.PENDING, accepted.outbox[0].state)
        assertTrue(accepted.turnActive)
        // the acceptance clears a stale error/info banner.
        assertEquals(null, accepted.error)
        assertEquals(null, accepted.info)
    }

    // -- failure retention + explicit retry

    @Test
    fun failureRetainsTheRecoverableText() {
        val accepted = ConversationComposer.onSubmit(ComposerState(draft = "keep me"), "keep me", id = 7L)
        val failed = ConversationComposer.onSendFailed(accepted, id = 7L, uncertain = false)

        assertFalse(failed.turnActive)
        assertEquals(1, failed.outbox.size)
        assertEquals("keep me", failed.outbox[0].text)
        assertEquals(OutboxState.FAILED_NOT_SENT, failed.outbox[0].state)
    }

    @Test
    fun timeoutFailureIsMarkedUncertainAndNeverAutoRetried() {
        val accepted = ConversationComposer.onSubmit(ComposerState(), "maybe sent", id = 3L)
        val failed = ConversationComposer.onSendFailed(accepted, id = 3L, uncertain = true)
        assertEquals(OutboxState.FAILED_UNCERTAIN, failed.outbox[0].state)
        assertEquals("maybe sent", failed.outbox[0].text)
        // the state machine NEVER resends on its own: retry is explicit.
        assertEquals(1, failed.outbox.size)
    }

    @Test
    fun retryResubmitsTheRetainedTextAsAFreshPendingBubble() {
        var state = ConversationComposer.onSubmit(ComposerState(), "retry me", id = 5L)
        state = ConversationComposer.onSendFailed(state, id = 5L, uncertain = false)

        state = ConversationComposer.onRetry(state, id = 5L)
        assertTrue(state.turnActive)
        assertEquals(1, state.outbox.size)
        assertEquals("retry me", state.outbox[0].text)
        assertEquals(OutboxState.PENDING, state.outbox[0].state)
    }

    @Test
    fun retryOfAnUnknownIdIsANoOp() {
        val state = ComposerState()
        assertEquals(state, ConversationComposer.onRetry(state, id = 99L))
    }

    // -- authoritative reconciliation: no duplicate, ever

    @Test
    fun optimisticBubbleIsShownWhileTheServerHistoryDoesNotCarryIt() {
        val outbox = listOf(OutboxMessage(id = 1L, text = "hello", state = OutboxState.PENDING))
        val display = ConversationComposer.reconcile(server = emptyList(), outbox = outbox)
        assertEquals(1, display.size)
        assertTrue(display[0] is DisplayEntry.Pending)
    }

    @Test
    fun serverEntryReplacesTheOptimisticBubbleWithoutDuplication() {
        val outbox = listOf(OutboxMessage(id = 1L, text = "hello", state = OutboxState.PENDING))
        val server = listOf(entry(10L, "user", "hello"))
        val display = ConversationComposer.reconcile(server, outbox)
        assertEquals(1, display.size)
        assertTrue(display[0] is DisplayEntry.Server)
    }

    @Test
    fun identicalTextsMatchOneToOneAndNeverCollapse() {
        // two identical submissions, two server entries: both server
        // entries render, both bubbles are consumed (no duplicates).
        val outbox = listOf(
            OutboxMessage(id = 1L, text = "same", state = OutboxState.FAILED_NOT_SENT),
            OutboxMessage(id = 2L, text = "same", state = OutboxState.PENDING),
        )
        val server = listOf(entry(10L, "user", "same"), entry(11L, "user", "same"))
        val display = ConversationComposer.reconcile(server, outbox)
        assertEquals(2, display.size)
        assertTrue(display.all { it is DisplayEntry.Server })

        // one server entry consumes at most ONE bubble: the second
        // identical bubble stays visible (it was NOT sent twice).
        val display2 = ConversationComposer.reconcile(listOf(entry(10L, "user", "same")), outbox)
        assertEquals(2, display2.size)
        assertTrue(display2[0] is DisplayEntry.Server)
        assertTrue(display2[1] is DisplayEntry.Pending)
    }

    @Test
    fun assistantEntriesNeverConsumeUserBubbles() {
        val outbox = listOf(OutboxMessage(id = 1L, text = "same", state = OutboxState.PENDING))
        val server = listOf(entry(10L, "assistant", "same"))
        val display = ConversationComposer.reconcile(server, outbox)
        assertEquals(2, display.size)
        assertTrue(display[1] is DisplayEntry.Pending)
    }

    @Test
    fun reconnectionMidTurnCannotDuplicateASubmittedMessage() {
        // the turn is active, the bubble is pending; a reconnection
        // reloads the history which NOW carries the user entry: the
        // bubble is consumed, the message appears exactly once.
        var state = ConversationComposer.onSubmit(ComposerState(draft = "ping"), "ping", id = 1L)
        val serverMidTurn = listOf(entry(42L, "user", "ping"))
        val display = ConversationComposer.reconcile(serverMidTurn, state.outbox)
        assertEquals(1, display.size)
        assertTrue(display[0] is DisplayEntry.Server)
        // a resend is impossible from the state machine: the only resend
        // path is the explicit retry of a FAILED bubble.
        assertTrue(state.turnActive)
    }

    // -- incremental rendering (entry-granular; no token deltas exist)

    @Test
    fun liveEntriesAppendIncrementallyAndDuplicatesAreDropped() {
        var entries = listOf(entry(1L, "user", "hello"))
        entries = ConversationComposer.mergeLiveEntry(entries, entry(2L, "assistant", "working"))
        assertEquals(2, entries.size)

        // the same entry twice (event replay) is dropped.
        entries = ConversationComposer.mergeLiveEntry(entries, entry(2L, "assistant", "working"))
        assertEquals(2, entries.size)

        // a stale seq is dropped.
        entries = ConversationComposer.mergeLiveEntry(entries, entry(1L, "user", "hello"))
        assertEquals(2, entries.size)

        // a seq-less entry (seq 0) is still appended (defensive parse).
        entries = ConversationComposer.mergeLiveEntry(entries, entry(0L, "assistant", "tail"))
        assertEquals(3, entries.size)
    }
}
