package `in`.shikshavertex.attendance

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.SystemClock
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

internal class AndroidUpdates(private val activity: MainActivity) {
    private val appName get() = activity.getString(R.string.app_name)
    private var release: AttendanceRelease? = null
    private var ready: File? = null
    private var check: Job? = null
    private var transfer: Job? = null
    private var lastChecked: Long? = null
    private var status: String? = null
    private var panel: LinearLayout? = null
    private var message: TextView? = null
    private var update: Button? = null
    private var later: Button? = null
    private val decisions by lazy { activity.getSharedPreferences("attendance_updates", 0) }

    private val allowInstalls = activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        if (activity.packageManager.canRequestPackageInstalls()) openInstaller()
        else { status = "Tap Update to allow $appName to install the update."; render() }
    }

    fun onResume() {
        if (BuildConfig.DEBUG || check?.isActive == true) return
        val now = SystemClock.elapsedRealtime()
        if (lastChecked?.let { now - it < 5 * 60 * 1000 } == true) return
        lastChecked = now
        check = activity.lifecycleScope.launch {
            try {
                val latest = AndroidUpdateSource.latest()
                if (transfer?.isActive == true) return@launch
                if (release?.versionCode != latest?.versionCode) {
                    status = null
                    ready = null
                }
                release = latest
                render()
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) { /* An offline update check does not interrupt attendance. */ }
        }
    }

    fun openNotification(intent: Intent) {
        val version = intent.getIntExtra(AttendanceUpdateWorker.notificationVersion, 0)
        intent.removeExtra(AttendanceUpdateWorker.notificationVersion)
        if (version <= BuildConfig.VERSION_CODE) return
        if (decisions.getInt("dismissed_version", 0) == version) {
            decisions.edit().remove("dismissed_version").apply()
        }
        if ((release?.versionCode ?: 0) < version &&
            lastChecked?.let { SystemClock.elapsedRealtime() - it >= 30_000 } == true) lastChecked = null
        render()
        onResume()
    }

    fun view(): View {
        val ui = AttendanceUi(activity)
        val panel = ui.column().apply {
            setPadding(ui.dp(14), ui.dp(7), ui.dp(14), ui.dp(7))
            background = ui.rounded()
        }
        this.panel = panel
        message = ui.text("", 14f, AttendanceUi.INK, true).apply {
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }.also { panel.addView(it) }
        val actions = ui.row().apply { gravity = Gravity.END }
        later = ui.button(actions, "Later", false) {
            val code = release?.versionCode ?: return@button
            decisions.edit().putInt("dismissed_version", code)
                .putLong("dismissed_at", System.currentTimeMillis()).apply()
            render()
        }.apply { layoutParams = LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = ui.dp(8) } }
        update = ui.button(actions, "Update", true, ::applyUpdate).apply { layoutParams = LinearLayout.LayoutParams(0, -2, 1f) }
        panel.addView(actions)
        render()
        return panel
    }

    private fun render() {
        val available = release
        val timeSinceDismissal = System.currentTimeMillis() - decisions.getLong("dismissed_at", 0)
        val deferred = decisions.getInt("dismissed_version", 0) == available?.versionCode &&
            timeSinceDismissal in 0 until (24L * 60 * 60 * 1000)
        panel?.visibility = if (available != null && !deferred) View.VISIBLE else View.GONE
        message?.text = status ?: available?.let { "$appName ${it.versionName} is available." }.orEmpty()
        update?.isEnabled = transfer?.isActive != true
        later?.isEnabled = transfer?.isActive != true
    }

    private fun applyUpdate() {
        val available = release ?: return
        if (transfer?.isActive == true) return
        transfer = activity.lifecycleScope.launch {
            status = "Downloading and checking the update…"
            render()
            try {
                ready = AndroidUpdateSource.download(activity, available)
                status = "Update downloaded. Confirm the installation in Android."
                if (activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) requestInstall()
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (error: Exception) {
                status = error.message?.takeIf { error is java.io.IOException } ?: "Could not prepare the update. Tap Update to retry."
            } finally {
                transfer = null
                render()
            }
        }
        render()
    }

    private fun requestInstall() {
        if (activity.packageManager.canRequestPackageInstalls()) {
            openInstaller()
            return
        }
        status = "Allow installs from $appName in Android settings, then return here."
        try {
            allowInstalls.launch(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}")))
        } catch (_: ActivityNotFoundException) {
            status = "Android could not open installation settings. Tap Update to retry."
        } catch (_: SecurityException) {
            status = "This device has restricted app installation."
        }
    }

    private fun openInstaller() {
        val file = ready?.takeIf(File::isFile) ?: run {
            status = "Tap Update to download the installer again."
            render()
            return
        }
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.updates", file)
        try {
            activity.startActivity(Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
        } catch (_: ActivityNotFoundException) {
            status = "Android could not open the installer."
        } catch (_: SecurityException) {
            status = "This device has restricted app installation."
        }
        render()
    }
}
