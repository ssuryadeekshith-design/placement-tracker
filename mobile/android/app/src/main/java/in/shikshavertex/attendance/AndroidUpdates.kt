package `in`.shikshavertex.attendance

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.content.Context
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.withResumed
import com.google.android.play.core.appupdate.AppUpdateInfo
import com.google.android.play.core.appupdate.AppUpdateManagerFactory
import com.google.android.play.core.appupdate.AppUpdateOptions
import com.google.android.play.core.install.InstallStateUpdatedListener
import com.google.android.play.core.install.model.AppUpdateType
import com.google.android.play.core.install.model.InstallStatus
import com.google.android.play.core.install.model.UpdateAvailability
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import org.json.JSONObject

@Suppress("DEPRECATION")
internal fun playManagesUpdates(context: Context): Boolean = BuildConfig.PLAY_BUILD || runCatching {
    val manager = context.packageManager
    val installer = if (Build.VERSION.SDK_INT >= 30) manager.getInstallSourceInfo(context.packageName).installingPackageName
        else manager.getInstallerPackageName(context.packageName)
    installer == "com.android.vending"
}.getOrDefault(false)

internal class AndroidUpdates(private val activity: MainActivity) {
    private enum class Stage { AVAILABLE, DOWNLOADING, PAUSED, READY, INSTALLING, FAILED }
    private var stage = Stage.AVAILABLE
    private var release: AttendanceRelease? = null
    private var playInfo: AppUpdateInfo? = null
    private var ready: File? = null
    private var check: Job? = null
    private var transfer: Job? = null
    private var lastChecked: Long? = null
    private var progressBytes = 0L
    private var totalBytes = 0L
    private var dialog: AlertDialog? = null
    private var progress: ProgressBar? = null
    private var progressLabel: TextView? = null
    private var shownStage: Stage? = null
    private var latestMessage = false
    private var panel: LinearLayout? = null
    private var message: TextView? = null
    private var update: Button? = null
    private val decisions by lazy { activity.getSharedPreferences("attendance_updates", 0) }
    private val locale get() = activity.resources.configuration.locales[0]
    private val strings by lazy { JSONObject(activity.assets.open("updates.json").bufferedReader().use { it.readText() }) }
    private val dark get() = activity.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    private val blue get() = if (dark) Color.rgb(96, 165, 250) else Color.rgb(37, 99, 235)
    private fun builder() = AlertDialog.Builder(activity, if (dark) android.R.style.Theme_DeviceDefault_Dialog_Alert
        else android.R.style.Theme_DeviceDefault_Light_Dialog_Alert)
    private val play by lazy { AppUpdateManagerFactory.create(activity) }
    private val playManaged by lazy { playManagesUpdates(activity) }
    private var playConnection: Job? = null
    private var listening = false
    private val playStates = InstallStateUpdatedListener { state ->
        activity.runOnUiThread {
            progressBytes = state.bytesDownloaded()
            totalBytes = state.totalBytesToDownload()
            when (state.installStatus()) {
                InstallStatus.PENDING, InstallStatus.DOWNLOADING -> switch(if (hasConnection()) Stage.DOWNLOADING else Stage.PAUSED)
                InstallStatus.DOWNLOADED -> downloaded()
                InstallStatus.INSTALLING -> switch(Stage.INSTALLING)
                InstallStatus.FAILED, InstallStatus.CANCELED -> installFailed()
            }
        }
    }
    private val playResult = activity.registerForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { result ->
        if (result.resultCode != Activity.RESULT_OK && stage in setOf(Stage.DOWNLOADING, Stage.PAUSED, Stage.INSTALLING)) {
            installFailed()
        }
    }
    private val installer = activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        if (stage == Stage.INSTALLING) {
            switch(Stage.READY)
            if (dialog?.isShowing == true) showDetails(text("installerFailed"))
        }
    }
    private val allowInstalls = activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        if (activity.packageManager.canRequestPackageInstalls()) activity.lifecycleScope.launch {
            activity.lifecycle.withResumed { install() }
        }
    }

    fun text(key: String, vararg values: Pair<String, String>): String {
        val value = (strings.optJSONObject(locale.language) ?: strings.getJSONObject("en")).getString(key)
        return values.fold(value) { line, (name, replacement) -> line.replace("{$name}", replacement) }
    }
    private fun version() = text("version", "version" to BuildConfig.VERSION_NAME)
    private fun nextCode() = release?.versionCode ?: playInfo?.availableVersionCode() ?: 0
    private fun required() = release?.required == true || (playInfo?.updatePriority() ?: 0) >= 4
    private fun hasConnection() = updateInternetAvailable(activity)

    fun onResume() {
        if (playManaged && !listening) {
            play.registerListener(playStates)
            listening = true
            playConnection = activity.lifecycleScope.launch {
                while (true) {
                    delay(1500)
                    if (stage in setOf(Stage.DOWNLOADING, Stage.PAUSED)) switch(if (hasConnection()) Stage.DOWNLOADING else Stage.PAUSED)
                }
            }
        }
        val target = decisions.getInt("install_target", 0)
        if (target in 1..BuildConfig.VERSION_CODE) {
            decisions.edit().remove("install_target").apply()
            latestMessage = true
            render()
            activity.lifecycleScope.launch { delay(8500); latestMessage = false; render() }
        }
        check(false)
    }

    fun close() {
        if (listening) play.unregisterListener(playStates)
        playConnection?.cancel()
        dialog?.dismiss()
    }

    fun openNotification(intent: Intent) {
        val requested = intent.getIntExtra(AttendanceUpdateWorker.notificationVersion, 0)
        intent.removeExtra(AttendanceUpdateWorker.notificationVersion)
        if (requested <= BuildConfig.VERSION_CODE || playManaged) return
        if (decisions.getInt("dismissed_version", 0) == requested) decisions.edit().remove("dismissed_version").apply()
        check(false)
    }

    fun openSettings() {
        if (stage != Stage.AVAILABLE) { open(); return }
        if (nextCode() > BuildConfig.VERSION_CODE) { showDetails(); return }
        showMessage(version(), text("checking"))
        check(true)
    }

    private fun check(manual: Boolean) {
        if (BuildConfig.DEBUG && !manual) return
        if (check?.isActive == true) { if (manual) manualCheck = true; return }
        if (!manual && lastChecked?.let { SystemClock.elapsedRealtime() - it < 300_000 } == true) return
        if (!playManaged && stage != Stage.AVAILABLE) return
        lastChecked = SystemClock.elapsedRealtime()
        manualCheck = manual
        check = activity.lifecycleScope.launch {
            try {
                if (playManaged) {
                    val info = play.appUpdateInfo.await()
                    playInfo = info.takeIf { it.availableVersionCode() > BuildConfig.VERSION_CODE &&
                        it.updateAvailability() in setOf(UpdateAvailability.UPDATE_AVAILABLE, UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS) }
                    if (playInfo != null) {
                        when (info.installStatus()) {
                            InstallStatus.DOWNLOADED -> downloaded()
                            InstallStatus.INSTALLING -> switch(Stage.INSTALLING)
                            InstallStatus.PENDING, InstallStatus.DOWNLOADING -> {
                                progressBytes = info.bytesDownloaded()
                                totalBytes = info.totalBytesToDownload()
                                switch(if (hasConnection()) Stage.DOWNLOADING else Stage.PAUSED)
                            }
                        }
                    }
                } else {
                    val available = AndroidUpdateSource.latest()
                    if (stage == Stage.AVAILABLE) release = available
                }
                render()
                if (manualCheck && dialog?.isShowing == true) {
                    if (nextCode() > BuildConfig.VERSION_CODE) open()
                    else showMessage(version(), text("current", "version" to BuildConfig.VERSION_NAME))
                }
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) { if (manualCheck && dialog?.isShowing == true) showMessage(version(), text("unavailable")) }
            finally { manualCheck = false }
        }
    }
    private var manualCheck = false

    fun view(): View {
        val ui = AttendanceUi(activity)
        val row = ui.row().apply { setPadding(ui.dp(15), ui.dp(4), ui.dp(15), ui.dp(4)) }
        panel = row
        message = ui.text("", 14f, AttendanceUi.INK, true).apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
        row.addView(message, LinearLayout.LayoutParams(0, -2, 1f))
        update = ui.button(row, text("update"), true, ::open).apply { layoutParams = LinearLayout.LayoutParams(-2, -2) }
        render()
        return row
    }

    private fun render() {
        val deferred = !required() && decisions.getInt("dismissed_version", 0) == nextCode() &&
            System.currentTimeMillis() - decisions.getLong("dismissed_at", 0) in 0 until 86_400_000L
        panel?.visibility = if (latestMessage || (nextCode() > BuildConfig.VERSION_CODE && (!deferred || stage != Stage.AVAILABLE))) View.VISIBLE else View.GONE
        update?.visibility = if (latestMessage) View.GONE else View.VISIBLE
        update?.text = text(when (stage) { Stage.READY -> "install"; Stage.FAILED -> "retry"; else -> "update" })
        message?.text = if (latestMessage) text("done") + "\n" + text("current", "version" to BuildConfig.VERSION_NAME)
        else text(when (stage) {
            Stage.AVAILABLE -> "available"; Stage.DOWNLOADING -> "downloading"; Stage.PAUSED -> "paused"
            Stage.READY -> "ready"; Stage.INSTALLING -> "installing"; Stage.FAILED -> "failed"
        })
        showProgress()
    }

    private fun switch(next: Stage) {
        if (stage != next) {
            stage = next
            if (dialog?.isShowing == true) open()
        }
        render()
    }

    private fun useDialog(next: AlertDialog, shown: Stage? = null) {
        dialog?.dismiss()
        dialog = next
        shownStage = shown
        if (!activity.isFinishing && activity.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) {
            next.show()
            next.getButton(AlertDialog.BUTTON_POSITIVE)?.setTextColor(blue)
        }
    }

    private fun showMessage(title: String, message: String) = useDialog(builder().setTitle(title)
        .setMessage(message).setPositiveButton(text("close"), null).create())

    private fun open() {
        when (stage) {
            Stage.AVAILABLE, Stage.READY, Stage.FAILED -> showDetails()
            Stage.DOWNLOADING, Stage.PAUSED, Stage.INSTALLING -> showTransfer()
        }
    }

    private fun showDetails(note: String? = null) {
        val builder = builder()
        when (stage) {
            Stage.AVAILABLE -> {
                val versionLabel = release?.let { text("version", "version" to it.versionName) }
                    ?: playInfo?.let { text("version", "version" to it.availableVersionCode().toString()) }
                val notes = release?.notes?.takeIf { locale.language == "en" }.orEmpty().ifEmpty { listOf(text("defaultNotes")) }
                builder.setTitle(text("details")).setMessage(listOfNotNull(versionLabel, text("news"),
                    notes.joinToString("\n") { "• $it" }).joinToString("\n\n"))
                    .setPositiveButton(text("now")) { _, _ -> startDownload() }
                if (!required()) builder.setNegativeButton(text("later")) { _, _ ->
                    decisions.edit().putInt("dismissed_version", nextCode()).putLong("dismissed_at", System.currentTimeMillis()).apply()
                    render()
                }
            }
            Stage.READY -> builder.setTitle(text("ready")).setMessage(note ?: if (activity.installationBlocked()) text("wait") else text("installHelp"))
                .setPositiveButton(text("install")) { _, _ -> install() }.setNegativeButton(text("close"), null)
            Stage.FAILED -> builder.setTitle(text("failed")).setPositiveButton(text("retry")) { _, _ -> startDownload() }
                .setNegativeButton(text("close"), null)
            else -> return
        }
        useDialog(builder.create())
    }

    private fun showTransfer() {
        if (dialog?.isShowing == true && shownStage == stage) { showProgress(); return }
        val ui = AttendanceUi(activity)
        val body = ui.column().apply { setPadding(ui.dp(22), ui.dp(14), ui.dp(22), ui.dp(9)) }
        val installing = stage == Stage.INSTALLING
        val indicator = ProgressBar(activity, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            progressTintList = ColorStateList.valueOf(blue)
            indeterminateTintList = ColorStateList.valueOf(blue)
        }
        progress = indicator
        body.addView(indicator, LinearLayout.LayoutParams(-1, ui.dp(14)))
        val foreground = if (dark) Color.WHITE else AttendanceUi.INK
        progressLabel = ui.text("", 14f, foreground).also(body::addView)
        body.addView(ui.text(text(if (installing) "installHelp" else "keepOpen"), 14f, foreground))
        val builder = builder()
            .setTitle(text(if (installing) "installing" else if (stage == Stage.PAUSED) "paused" else "downloading"))
            .setView(body).setCancelable(false)
        if (!installing) builder.setNegativeButton(text("background"), null)
        val next = builder.create().apply { setCanceledOnTouchOutside(false) }
        useDialog(next, stage)
        showProgress()
    }

    private fun showProgress() {
        if (shownStage != stage || dialog?.isShowing != true) return
        val total = totalBytes
        val received = progressBytes
        val percent = if (total > 0) (received * 100 / total).coerceIn(0, 100).toInt() else 0
        progress?.isIndeterminate = stage == Stage.INSTALLING || total == 0L
        progress?.progress = percent
        fun megabytes(bytes: Long) = String.format(locale, "%.1f", bytes / 1_000_000.0)
        progressLabel?.text = if (total > 0 && stage != Stage.INSTALLING) text("size", "percent" to percent.toString(),
            "received" to megabytes(received), "total" to megabytes(total)) else ""
    }

    private fun startDownload() {
        if (playManaged) {
            if (transfer?.isActive == true) return
            if (activity.installationBlocked()) { showMessage(text("details"), text("wait")); return }
            transfer = activity.lifecycleScope.launch {
                try {
                    playInfo = play.appUpdateInfo.await()
                    if (playInfo?.installStatus() == InstallStatus.DOWNLOADED) { downloaded(); showDetails() }
                    else startPlay()
                } catch (cancelled: CancellationException) { throw cancelled }
                catch (_: Exception) { installFailed(); showDetails() }
            }
            return
        }
        val available = release ?: return
        if (transfer?.isActive == true) return
        progressBytes = 0
        totalBytes = available.size
        val attending = activity.installationBlocked()
        if (attending) dialog?.dismiss()
        switch(Stage.DOWNLOADING)
        if (!attending) showTransfer()
        transfer = activity.lifecycleScope.launch {
            try {
                ready = AndroidUpdateSource.download(activity, available) { count, paused ->
                    withContext(Dispatchers.Main.immediate) {
                        progressBytes = count
                        switch(if (paused) Stage.PAUSED else Stage.DOWNLOADING)
                    }
                }
                downloaded()
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) { switch(Stage.FAILED) }
        }
    }

    private fun startPlay() {
        val info = playInfo ?: return
        val resumeImmediate = info.updateAvailability() == UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS
        val flexible = !resumeImmediate && info.isUpdateTypeAllowed(AppUpdateType.FLEXIBLE)
        val type = if (flexible) AppUpdateType.FLEXIBLE else AppUpdateType.IMMEDIATE
        if (!info.isUpdateTypeAllowed(type) && !resumeImmediate) { switch(Stage.FAILED); showDetails(); return }
        if (activity.installationBlocked()) { showMessage(text("details"), text("wait")); return }
        if (!flexible) decisions.edit().putInt("install_target", nextCode()).commit()
        val opened = runCatching {
            play.startUpdateFlowForResult(info, playResult, AppUpdateOptions.newBuilder(type).build())
        }.getOrDefault(false)
        if (!opened) { installFailed(); showDetails(); return }
        switch(if (flexible) Stage.DOWNLOADING else Stage.INSTALLING)
        showTransfer()
    }

    private fun downloaded() {
        if (stage == Stage.READY) return
        val shouldInstall = dialog?.isShowing == true && shownStage in setOf(Stage.DOWNLOADING, Stage.PAUSED) &&
            activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) && !activity.installationBlocked()
        switch(Stage.READY)
        if (shouldInstall) install()
    }

    private fun installFailed() {
        decisions.edit().remove("install_target").apply()
        switch(Stage.FAILED)
    }

    private fun install() {
        if (activity.installationBlocked()) { showDetails(text("wait")); return }
        if (!activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) return
        if (!playManaged && !activity.packageManager.canRequestPackageInstalls()) {
            useDialog(builder().setTitle(text("ready")).setMessage(text("permission"))
                .setNegativeButton(text("close"), null).setPositiveButton(text("enable")) { _, _ ->
                    runCatching { allowInstalls.launch(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}"))) }
                        .onFailure { showDetails(text("installerFailed")) }
                }.create())
            return
        }
        val target = nextCode()
        if (target <= BuildConfig.VERSION_CODE) return
        if (playManaged) {
            decisions.edit().putInt("install_target", target).commit()
            switch(Stage.INSTALLING)
            showTransfer()
            play.completeUpdate().addOnFailureListener { installFailed() }
            return
        }
        val file = ready?.takeIf(File::isFile) ?: run { switch(Stage.FAILED); showDetails(); return }
        try {
            val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.updates", file)
            decisions.edit().putInt("install_target", target).commit()
            switch(Stage.INSTALLING)
            showTransfer()
            installer.launch(Intent(Intent.ACTION_INSTALL_PACKAGE).setData(uri)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION).putExtra(Intent.EXTRA_RETURN_RESULT, true))
        } catch (_: Exception) {
            decisions.edit().remove("install_target").apply()
            switch(Stage.READY)
            showDetails(text("installerFailed"))
        }
    }
}
