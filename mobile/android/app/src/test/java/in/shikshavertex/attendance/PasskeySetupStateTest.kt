package `in`.shikshavertex.attendance

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PasskeySetupStateTest {
    @Test fun retriesEnrollmentOnlyForMissingCredentialsOnEitherServer() {
        assertTrue(ApiException(409, "Set up biometrics.", "PASSKEY_REQUIRED").requiresBiometricSetup())
        assertTrue(ApiException(409, "Set up phone verification in this browser or app first.").requiresBiometricSetup())
        assertFalse(ApiException(409, "Your saved location check expired.").requiresBiometricSetup())
        assertFalse(ApiException(403, "Set up biometrics.", "PASSKEY_REQUIRED").requiresBiometricSetup())
    }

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
