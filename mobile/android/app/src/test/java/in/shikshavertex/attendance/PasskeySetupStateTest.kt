package `in`.shikshavertex.attendance

import org.junit.Assert.assertEquals
import org.junit.Test

class PasskeySetupStateTest {
    @Test fun promptsForSetupOnlyWhenAnApprovedPhoneHasNoRegisteredPasskey() {
        assertEquals(PasskeySetupState.NEEDED, PasskeySetupState.confirmed(configured = true, registered = false))
        assertEquals(PasskeySetupState.READY, PasskeySetupState.confirmed(configured = true, registered = true))
    }

    @Test fun incompleteOrUnavailableStatusDoesNotOfferEnrollment() {
        assertEquals(PasskeySetupState.RETRY, PasskeySetupState.confirmed(configured = true, registered = null))
        assertEquals(PasskeySetupState.RETRY, PasskeySetupState.confirmed(configured = null, registered = true))
        assertEquals(PasskeySetupState.UNAVAILABLE, PasskeySetupState.confirmed(configured = false, registered = true))
    }
}
