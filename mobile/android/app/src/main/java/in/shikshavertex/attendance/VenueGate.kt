package `in`.shikshavertex.attendance

import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/** A conservative horizontal geofence. It deliberately makes no floor claim. */
object VenueGate {
    data class Venue(
        val latitude: Double = 12.912773610440954,
        val longitude: Double = 77.62322878099566,
        val radiusMeters: Double = 100.0,
        val maxAccuracyMeters: Double = 50.0,
        val configured: Boolean = true
    )
    data class Fix(val latitude: Double, val longitude: Double, val accuracyMeters: Double,
                   val capturedAt: Long, val elapsedAgeMillis: Long, val mocked: Boolean = false)
    data class Decision(val allowed: Boolean, val reason: String, val outside: Boolean = false, val boundaryUncertain: Boolean = false)
    const val MAX_AGE_MILLIS = 15000L
    // Indoor phone GPS often lands 20-40 m off, so accept an estimated position within 50 m of the office pin
    // from a reading no less precise than 30 m. The server applies the same limits.
    const val ATTENDANCE_RADIUS_METERS = 50.0
    const val ATTENDANCE_MAX_ACCURACY_METERS = 30.0

    fun evaluateAttendance(fix: Fix, venue: Venue, now: Long = System.currentTimeMillis()): Decision =
        evaluate(fix, venue.copy(radiusMeters = minOf(venue.radiusMeters, ATTENDANCE_RADIUS_METERS),
            maxAccuracyMeters = minOf(venue.maxAccuracyMeters, ATTENDANCE_MAX_ACCURACY_METERS)), now)

    internal fun validReading(fix: Fix) = fix.latitude in -90.0..90.0 && fix.longitude in -180.0..180.0 &&
        fix.accuracyMeters.isFinite() && fix.accuracyMeters > 0

    internal fun freshReading(fix: Fix, now: Long = System.currentTimeMillis()) =
        now - fix.capturedAt in -5000..MAX_AGE_MILLIS && fix.elapsedAgeMillis in 0..MAX_AGE_MILLIS

    fun evaluate(fix: Fix?, venue: Venue = Venue(), now: Long = System.currentTimeMillis()): Decision {
        if (!venue.configured || !venue.latitude.isFinite() || !venue.longitude.isFinite() ||
            venue.latitude !in -90.0..90.0 || venue.longitude !in -180.0..180.0 || venue.radiusMeters <= 0 || !venue.radiusMeters.isFinite() || venue.maxAccuracyMeters <= 0 || !venue.maxAccuracyMeters.isFinite()) {
            return Decision(false, "The venue is not configured. Contact the administrator.")
        }
        if (fix == null) return Decision(false, "Venue GPS has not been checked. Obtain a fresh precise location.")
        if (fix.mocked) return Decision(false, "A simulated location cannot verify office presence.")
        if (!validReading(fix)) return Decision(false, "The location is invalid. Get a new precise location.")
        if (!freshReading(fix, now)) return Decision(false, "The location reading expired. Try again for a fresh reading.")
        if (fix.accuracyMeters > minOf(venue.maxAccuracyMeters, venue.radiusMeters)) {
            return Decision(false, "Location is on, but the reading is only accurate to about ${ceil(fix.accuracyMeters).toInt()} m. Try again from inside the office.")
        }
        val distance = distanceMeters(fix.latitude, fix.longitude, venue.latitude, venue.longitude)
        // The estimated position must be inside the area. Its uncertainty is already capped at the radius above,
        // so an indoor reading no longer has to fit its whole uncertainty circle inside the area.
        if (distance <= venue.radiusMeters) return Decision(true, "Fresh location is within the venue area.")
        if (distance - fix.accuracyMeters > venue.radiusMeters) {
            return Decision(false, "You’re ${distance.toInt()} m away from the office. Go to the office and try again.", outside = true)
        }
        return Decision(false, "Your phone places you about ${distance.roundToInt()} m from the office pin (±${ceil(fix.accuracyMeters).toInt()} m), " +
            "just outside the ${venue.radiusMeters.roundToInt()} m check-in area. Wait a few seconds and try again. " +
            "If this keeps happening inside the office, ask HR to check the office pin.", boundaryUncertain = true)
    }

    fun distanceMeters(fromLat: Double, fromLng: Double, toLat: Double, toLng: Double): Double {
        fun rad(value: Double) = value * Math.PI / 180
        val a = sin(rad(toLat - fromLat) / 2).let { it * it } + cos(rad(fromLat)) * cos(rad(toLat)) * sin(rad(toLng - fromLng) / 2).let { it * it }
        return 6371000 * 2 * atan2(sqrt(a), sqrt((1 - a).coerceAtLeast(0.0)))
    }
}
