package dev.mhaway.oi.companion.gateway

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** BC03 + RELEASE-PKG-BC03: the revocation epoch fence (prevention of
 *  unintended operation replay) and the session state discipline. */
class CompanionSessionTest {

    @Test
    fun confirmedRevocationBumpsTheEpochAndIsTerminal() {
        val session = CompanionSession()
        val before = session.epoch()
        session.markConnected("dev1", "node1", "ws://host:8710")
        session.markRevoked("the Gateway revoked this pairing (device revoked)")
        assertEquals(SessionState.REVOKED, session.snapshot.value.state)
        assertEquals(before + 1L, session.epoch())
        assertTrue(session.isRevoked())
        assertTrue(session.isSuspended())
    }

    @Test
    fun identityRefusalDoesNotBumpTheEpochItIsNotARevocation() {
        val session = CompanionSession()
        val before = session.epoch()
        session.markIdentityRefused("identity mismatch")
        assertEquals(SessionState.IDENTITY_REFUSED, session.snapshot.value.state)
        assertEquals(before, session.epoch())
        assertFalse(session.isRevoked())
        assertTrue(session.isSuspended())
    }

    @Test
    fun repeatedRevocationBumpsTheEpochOncePerCall() {
        val session = CompanionSession()
        session.markRevoked("r")
        val first = session.epoch()
        session.markRevoked("r")
        assertEquals(first + 1L, session.epoch())
    }

    @Test
    fun connectedSessionIsNotSuspended() {
        val session = CompanionSession()
        session.markConnected("dev1", "node1", "ws://host:8710")
        assertFalse(session.isSuspended())
        assertEquals(SessionState.CONNECTED, session.snapshot.value.state)
    }

    @Test
    fun everyTerminalAuthorizationStateSuspendsProtectedFunctionality() {
        val session = CompanionSession()
        session.markRevoked("r")
        assertTrue(session.isSuspended())
        session.markIdentityRefused("x")
        assertTrue(session.isSuspended())
        session.update(SessionState.UNAUTHORIZED)
        assertTrue(session.isSuspended())
        session.update(SessionState.UNPAIRED)
        assertTrue(session.isSuspended())
    }
}
