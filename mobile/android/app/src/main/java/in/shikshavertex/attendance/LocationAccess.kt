package `in`.shikshavertex.attendance

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.location.LocationRequest
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.core.content.ContextCompat
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import org.json.JSONObject
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

class SimulatedLocationException : IllegalStateException("A simulated location was detected. Attendance was blocked.")
internal class OfficeLocationRejected(val decision: VenueGate.Decision) : IllegalStateException(decision.reason)

object LocationAccess {
    internal const val PRECISE_LOCATION_REQUIRED = "Allow precise location for this app in Android Settings to verify you’re at the office."
    internal const val DEVICE_LOCATION_OFF = "Device location is off. Turn it on in Android Settings and retry."
    private const val LOOKUP_MILLIS = 25_000L
    private const val BOUNDARY_RETRY_MILLIS = 15_000L

    fun precisePermission(context: Context) = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
    fun point(location: Location) = JSONObject()
        .put("latitude", location.latitude)
        .put("longitude", location.longitude)
        .put("accuracyMeters", location.accuracy.toDouble())
        .put("capturedAt", location.time)

    @Suppress("DEPRECATION")
    internal fun fix(location: Location) = VenueGate.Fix(location.latitude, location.longitude, location.accuracy.toDouble(),
        location.time, (SystemClock.elapsedRealtimeNanos() - location.elapsedRealtimeNanos) / 1_000_000, location.isFromMockProvider)

    @SuppressLint("MissingPermission")
    internal suspend fun current(
        context: Context,
        onRefining: () -> Unit = {},
        assessment: (VenueGate.Fix) -> VenueGate.Decision
    ): Location =
        withContext(Dispatchers.Main.immediate) {
            if (!precisePermission(context)) throw SecurityException(PRECISE_LOCATION_REQUIRED)
            val manager = context.getSystemService(LocationManager::class.java)
            check(manager.isLocationEnabled) { DEVICE_LOCATION_OFF }
            val providers = buildList {
                add(LocationManager.GPS_PROVIDER)
                if (Build.VERSION.SDK_INT >= 31) add(LocationManager.FUSED_PROVIDER)
                add(LocationManager.NETWORK_PROVIDER)
            }.filter { it in manager.allProviders && manager.isProviderEnabled(it) }

            suspendCancellableCoroutine { continuation ->
                val handler = Handler(Looper.getMainLooper())
                var completed = false
                var bestAccuracy = Double.POSITIVE_INFINITY
                var bestRejection: VenueGate.Decision? = null
                var refining = false
                lateinit var listener: LocationListener
                lateinit var timeout: Runnable

                fun stop() {
                    completed = true
                    handler.removeCallbacks(timeout)
                    manager.removeUpdates(listener)
                }
                fun fail(error: Exception) {
                    if (completed || !continuation.isActive) return
                    stop()
                    continuation.resumeWithException(error)
                }
                timeout = Runnable {
                    if (!completed && continuation.isActive && manager.isLocationEnabled &&
                        !refining && bestRejection?.boundaryUncertain == true) {
                        refining = true
                        onRefining()
                        handler.postDelayed(timeout, BOUNDARY_RETRY_MILLIS)
                        return@Runnable
                    }
                    val error = if (manager.isLocationEnabled) bestRejection?.let(::OfficeLocationRejected)
                        ?: IllegalStateException("Location is on, but no fresh reading was available. Wait a moment, then try again from inside the office.")
                    else IllegalStateException(DEVICE_LOCATION_OFF)
                    fail(error)
                }
                listener = object : LocationListener {
                    @Deprecated("Deprecated in Java")
                    override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) = Unit
                    override fun onProviderEnabled(provider: String) = Unit

                    override fun onProviderDisabled(provider: String) {
                        if (!manager.isLocationEnabled) fail(IllegalStateException(DEVICE_LOCATION_OFF))
                    }

                    override fun onLocationChanged(location: Location) {
                        if (completed || !continuation.isActive) return
                        val fix = fix(location)
                        if (fix.mocked) {
                            fail(SimulatedLocationException())
                            return
                        }
                        if (!location.hasAccuracy() || !VenueGate.validReading(fix) || !VenueGate.freshReading(fix)) return
                        val decision = assessment(fix)
                        if (decision.allowed) {
                            stop()
                            continuation.resume(location)
                        } else if (fix.accuracyMeters <= bestAccuracy) {
                            // Continue collecting when the first reading is weak or close to a boundary.
                            bestAccuracy = fix.accuracyMeters
                            bestRejection = decision
                        }
                    }
                }
                continuation.invokeOnCancellation { handler.post { if (!completed) stop() } }
                var registered = false
                for (provider in providers) {
                    if (completed || !continuation.isActive) break
                    try {
                        if (Build.VERSION.SDK_INT >= 31) {
                            val request = LocationRequest.Builder(1000).setQuality(LocationRequest.QUALITY_HIGH_ACCURACY).build()
                            manager.requestLocationUpdates(provider, request, context.mainExecutor, listener)
                        } else {
                            @Suppress("DEPRECATION")
                            manager.requestLocationUpdates(provider, 1000L, 0f, listener, Looper.getMainLooper())
                        }
                        registered = true
                    } catch (_: IllegalArgumentException) {
                        // An optional provider can disappear while the request is starting.
                    } catch (_: SecurityException) {
                        if (!precisePermission(context)) fail(SecurityException(PRECISE_LOCATION_REQUIRED))
                    }
                }
                if (!completed && continuation.isActive) {
                    if (registered) handler.postDelayed(timeout, LOOKUP_MILLIS)
                    else timeout.run()
                }
            }
        }
}
