package com.kreativekoala.vibecoder.data.repository

import io.github.jan.supabase.auth.status.SessionStatus
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AuthStatusTest {
    @Test fun theMomentTheSavedSessionIsReadSaysNothing() {
        // Reading it as "signed out" started the app on the landing screen and threw away the open screens after Android closed it.
        assertFalse(AuthStatus.saysWhoIsSignedIn(SessionStatus.Initializing))
        assertTrue(AuthStatus.saysWhoIsSignedIn(SessionStatus.NotAuthenticated(isSignOut = false)))
        assertTrue(AuthStatus.saysWhoIsSignedIn(SessionStatus.NotAuthenticated(isSignOut = true)))
    }
}
