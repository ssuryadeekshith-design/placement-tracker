package `in`.shikshavertex.attendance

import android.app.Activity
import android.app.AlertDialog
import android.hardware.fingerprint.FingerprintManager
import android.os.CancellationSignal
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** Restricts the local attendance confirmation to the phone's fingerprint sensor. */
@Suppress("DEPRECATION")
internal suspend fun confirmAttendanceFingerprint(activity: Activity) {
    val reader = activity.getSystemService(FingerprintManager::class.java)
    check(reader != null && reader.isHardwareDetected) { "Attendance requires a phone with a fingerprint sensor." }
    check(reader.hasEnrolledFingerprints()) { "Add a fingerprint in your phone’s security settings, then try again." }

    suspendCancellableCoroutine<Unit> { continuation ->
        val signal = CancellationSignal()
        val dialog = AlertDialog.Builder(activity)
            .setTitle("Verify your fingerprint")
            .setMessage("Place your finger on your phone’s fingerprint sensor, and follow any Android security prompt that appears.")
            .setNegativeButton("Cancel", null)
            .create()
        var finished = false
        fun finish(error: String? = null) {
            if (finished || !continuation.isActive) return
            finished = true
            signal.cancel()
            dialog.dismiss()
            if (error == null) continuation.resume(Unit) else continuation.resumeWithException(IllegalStateException(error))
        }
        dialog.setOnDismissListener { finish("Fingerprint verification was cancelled. Tap Mark attendance to try again.") }
        continuation.invokeOnCancellation {
            signal.cancel()
            activity.runOnUiThread { dialog.dismiss() }
        }
        dialog.show()
        val callback = object : FingerprintManager.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: FingerprintManager.AuthenticationResult) = finish()
            override fun onAuthenticationError(errorCode: Int, errString: CharSequence) = finish(errString.toString())
            override fun onAuthenticationFailed() {
                dialog.setMessage("Fingerprint didn’t match. Lift your finger and try again.")
            }
            override fun onAuthenticationHelp(helpCode: Int, helpString: CharSequence) {
                dialog.setMessage(helpString)
            }
        }
        try { reader.authenticate(null, signal, 0, callback, null) }
        catch (_: SecurityException) { finish("Fingerprint verification is unavailable. Check your phone’s security settings and try again.") }
    }
}
