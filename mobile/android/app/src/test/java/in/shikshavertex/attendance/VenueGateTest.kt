package `in`.shikshavertex.attendance

import org.junit.Assert.*
import org.junit.Test

class VenueGateTest {
    private val now = 1800000000000L
    private val venue = VenueGate.Venue()
    private fun fix(latitude: Double = venue.latitude, longitude: Double = venue.longitude, accuracy: Double = 5.0,
                    capturedAt: Long = now, age: Long = 0L, mocked: Boolean = false) = VenueGate.Fix(latitude, longitude, accuracy, capturedAt, age, mocked)
    @Test fun requiresFreshPositionInsideVenue() {
        assertTrue(VenueGate.evaluate(fix(), venue, now).allowed)
        assertFalse(VenueGate.evaluate(null, venue, now).allowed)
        assertFalse(VenueGate.evaluate(fix(latitude = venue.latitude + .01), venue, now).allowed)
        assertFalse(VenueGate.evaluate(fix(capturedAt = now - 15001), venue, now).allowed)
        assertFalse(VenueGate.evaluate(fix(age = 15001), venue, now).allowed)
        assertFalse(VenueGate.evaluate(fix(capturedAt = now + 5001), venue, now).allowed)
    }
    @Test fun uncertainBoundaryAndLowQualityOrMockedFixRemainLocked() {
        assertFalse(VenueGate.evaluate(fix(latitude = venue.latitude + .00099, accuracy = 30.0), venue, now).allowed)
        assertTrue(VenueGate.evaluate(fix(latitude = venue.latitude + .00072, accuracy = 30.0), venue, now).allowed)
        assertFalse(VenueGate.evaluate(fix(accuracy = 51.0), venue, now).allowed)
        assertFalse(VenueGate.evaluate(fix(accuracy = 0.0), venue, now).allowed)
        assertFalse(VenueGate.evaluate(fix(latitude = Double.NaN), venue, now).allowed)
        assertFalse(VenueGate.evaluate(fix(mocked = true), venue, now).allowed)
        assertFalse(VenueGate.evaluate(fix(), venue.copy(configured = false), now).allowed)
    }
    @Test fun freshNewFixCanUnlockAgainAfterLeavingButOldFixCannot() {
        assertFalse(VenueGate.evaluate(fix(latitude = venue.latitude + .01), venue, now).allowed)
        assertFalse(VenueGate.evaluate(fix(capturedAt = now - 16000, age = 16000), venue, now).allowed)
        assertTrue(VenueGate.evaluate(fix(), venue, now).allowed)
    }

    @Test fun attendanceCapsOldOfficeRadiiAndRequiresAccuracyWithinTheBoundary() {
        assertTrue(VenueGate.evaluateAttendance(fix(latitude = venue.latitude + .00009), venue, now).allowed)
        assertTrue(VenueGate.evaluateAttendance(fix(accuracy = 20.0), venue, now).allowed)
        assertTrue(VenueGate.evaluateAttendance(fix(accuracy = 30.0), venue, now).allowed)
        val weakReading = VenueGate.evaluateAttendance(fix(accuracy = 31.0), venue, now)
        assertFalse(weakReading.allowed)
        assertTrue(weakReading.reason.contains("Location is on"))
        assertTrue(weakReading.reason.contains("31 m"))
        // Indoor GPS drifting 28 m from the pin while inside the building is accepted.
        assertTrue(VenueGate.evaluateAttendance(fix(latitude = venue.latitude + .00025), venue, now).allowed)
        // Inside the office: about 17 m from the pin with 5–20 m indoor uncertainty is accepted.
        val indoor = venue.latitude + .00015
        assertTrue(VenueGate.evaluateAttendance(fix(latitude = indoor), venue, now).allowed)
        assertTrue(VenueGate.evaluateAttendance(fix(latitude = indoor, accuracy = 15.0), venue, now).allowed)
        assertTrue(VenueGate.evaluateAttendance(fix(latitude = indoor, accuracy = 20.0), venue, now).allowed)
        // Estimated just outside the area but within its uncertainty: rejected with a retry message.
        val justOutside = VenueGate.evaluateAttendance(fix(latitude = venue.latitude + .0005, accuracy = 10.0), venue, now)
        assertFalse(justOutside.allowed)
        assertFalse(justOutside.outside)
        assertTrue(justOutside.boundaryUncertain)
        assertTrue(justOutside.reason.contains("56 m from the office pin"))
        assertTrue(justOutside.reason.contains("±10 m"))
        assertTrue(justOutside.reason.contains("50 m check-in area"))
        assertFalse(justOutside.reason.contains("overlaps"))
        assertFalse(weakReading.boundaryUncertain)
        val outside = VenueGate.evaluateAttendance(fix(latitude = venue.latitude + .0007), venue, now)
        assertTrue(outside.outside)
        assertFalse(outside.boundaryUncertain)
        assertFalse(VenueGate.evaluateAttendance(fix(accuracy = 15.0), venue.copy(radiusMeters = 10.0), now).allowed)
    }
    @Test fun readingFiltersKeepFreshnessAndValidityLimits() {
        assertTrue(VenueGate.freshReading(fix(), now))
        assertFalse(VenueGate.freshReading(fix(capturedAt = now - 15001), now))
        assertFalse(VenueGate.freshReading(fix(age = 15001), now))
        assertFalse(VenueGate.freshReading(fix(age = -1), now))
        assertTrue(VenueGate.validReading(fix()))
        assertFalse(VenueGate.validReading(fix(accuracy = 0.0)))
        assertFalse(VenueGate.validReading(fix(accuracy = Double.POSITIVE_INFINITY)))
        assertFalse(VenueGate.validReading(fix(latitude = Double.NaN)))
    }
    @Test fun weakIndoorReadingNeverTellsTheEmployeeToEnableGps() {
        val reasons = listOf(
            VenueGate.evaluateAttendance(fix(accuracy = 35.0), venue, now),
            VenueGate.evaluateAttendance(fix(latitude = venue.latitude + .00015), venue, now),
            VenueGate.evaluateAttendance(fix(capturedAt = now - 20000, age = 20000), venue, now),
        ).map { it.reason }
        reasons.forEach { reason ->
            assertFalse(reason, reason.contains("Enable GPS", ignoreCase = true))
            assertFalse(reason, reason.contains("window", ignoreCase = true))
        }
    }
}
