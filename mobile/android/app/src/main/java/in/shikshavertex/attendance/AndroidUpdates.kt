package `in`.shikshavertex.attendance

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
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
import java.time.ZoneId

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
    private var progressLabel: TextView? = null
    private var shownStage: Stage? = null
    private var latestMessage = false
    private var panel: LinearLayout? = null
    private var message: TextView? = null
    private var update: Button? = null
    private var sheet: UpdateSheet? = null
    private var road: RoadProgressView? = null
    private var funLine: TextView? = null
    private var funJob: Job? = null
    private var highlights: List<UpdateHighlight>? = null
    private var highlightsFor = ""
    private var openedThisProcess = false
    private var waiting = false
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
    private fun nextName() = release?.versionName ?: playInfo?.availableVersionCode()?.toString().orEmpty()
    private fun nextSize() = release?.size ?: playInfo?.totalBytesToDownload() ?: 0L
    private fun available() = nextCode() > BuildConfig.VERSION_CODE
    private fun memory() = PromptMemory(decisions.getString("card_day_${nextCode()}", null),
        decisions.getLong("remind_at_${nextCode()}", 0), decisions.getInt("postponed_${nextCode()}", 0))
    private fun named(key: String, name: String) = if (name.isBlank()) text("${key}NoName") else text(key, "name" to name)

    /** Report how people respond to the card, so HR can see whether it works. Never blocks the app. */
    private fun report(event: String, version: String = nextName()) {
        if (version.isBlank()) return
        activity.lifecycleScope.launch {
            val api = activity.updateApi() ?: run { if (event == "updated") decisions.edit().putString("pending_updated", version).apply(); return@launch }
            runCatching { api.send("/app-updates/events", JSONObject().put("platform", "android").put("version", version).put("event", event)) }
                .onSuccess { if (event == "updated") decisions.edit().remove("pending_updated").apply() }
                .onFailure { if (event == "updated") decisions.edit().putString("pending_updated", version).apply() }
        }
    }

    private suspend fun loadHighlights(version: String, notes: List<String>): List<UpdateHighlight> {
        val language = locale.language.takeIf { it in setOf("en", "kn", "hi") } ?: "en"
        val key = "$version|$language|${activity.updateIdentity()?.hr == true}"
        highlights?.takeIf { highlightsFor == key }?.let { return it }
        val cached = decisions.getString("highlights_$key", null)?.let { runCatching { UpdateHighlights.parse(JSONObject(it)) }.getOrNull() }
        val loaded = runCatching {
            activity.updateApi()?.json("/app-updates/highlights?platform=android&version=${Uri.encode(version)}&lang=$language")
        }.getOrNull()?.let(UpdateHighlights::parse)
        loaded?.let { decisions.edit().putString("highlights_$key", UpdateHighlights.toJson(it).toString()).apply() }
        val result = (loaded ?: cached).orEmpty().ifEmpty { UpdateHighlights.fallback(notes, language == "en", text("whatsNewEmpty")) }
        highlights = result; highlightsFor = key
        return result
    }

    /**
     * Decide between the full card, the "still waiting" banner and the quiet badge.
     * The card waits until after attendance is marked; required updates may open on app start.
     */
    fun prompt(trigger: PromptTrigger) {
        decisions.getString("pending_updated", null)?.let { report("updated", it) }
        val action = UpdatePrompt.decide(available(), required(), activity.installationBlocked(), trigger, Workday.date(),
            System.currentTimeMillis(), memory())
        waiting = action == PromptAction.WAITING_BANNER
        if (action == PromptAction.CARD && stage == Stage.AVAILABLE && sheet?.dialog?.isShowing != true) showCard()
        render()
    }

    fun onAttendanceCelebrated() = prompt(PromptTrigger.ATTENDANCE_SUCCESS)

    /** Called when the signed-in home screen is on screen: celebrate a finished update, once. */
    fun onHomeShown() {
        val celebrate = decisions.getString("celebrate_version", null) ?: return
        if (celebrate != BuildConfig.VERSION_NAME) { decisions.edit().remove("celebrate_version").apply(); return }
        val identity = activity.updateIdentity() ?: return
        decisions.edit().remove("celebrate_version").apply()
        val palette = UpdatePalette(activity)
        (activity.window.decorView as? android.view.ViewGroup)?.let { ConfettiView(activity, palette).play(it) }
        activity.lifecycleScope.launch {
            val items = loadHighlights(BuildConfig.VERSION_NAME, emptyList())
            delay(if (palette.motion) 900L else 0L)
            showCelebration(identity, items)
        }
    }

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
            decisions.edit().remove("install_target").putString("celebrate_version", BuildConfig.VERSION_NAME).apply()
            report("updated", BuildConfig.VERSION_NAME)
            activity.onUpdateInstalled()
            latestMessage = true
            render()
            activity.lifecycleScope.launch { delay(8500); latestMessage = false; render() }
        }
        check(false)
    }

    fun close() {
        if (listening) play.unregisterListener(playStates)
        playConnection?.cancel()
        funJob?.cancel()
        dialog?.dismiss()
        sheet?.dialog?.dismiss()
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
        if (nextCode() > BuildConfig.VERSION_CODE) { showCard(); return }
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
                prompt(if (openedThisProcess) PromptTrigger.RESUME else PromptTrigger.APP_OPEN)
                openedThisProcess = true
                if (manualCheck && dialog?.isShowing == true) {
                    if (nextCode() > BuildConfig.VERSION_CODE) { dialog?.dismiss(); showCard() }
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
        panel?.visibility = if (latestMessage || available()) View.VISIBLE else View.GONE
        update?.visibility = if (latestMessage) View.GONE else View.VISIBLE
        update?.text = this@AndroidUpdates.text(when (stage) { Stage.READY -> "install"; Stage.FAILED -> "retry"; else -> "update" })
        val note = if (stage == Stage.AVAILABLE && !required() && UpdatePrompt.showPostponedNote(memory())) "\n" + text("postponedNote") else ""
        message?.text = if (latestMessage) text("done") + "\n" + text("current", "version" to BuildConfig.VERSION_NAME)
        else if (stage == Stage.AVAILABLE) text(if (waiting) "waitingBanner" else "slimBanner") + note
        else text(when (stage) {
            Stage.DOWNLOADING -> "downloading"; Stage.PAUSED -> "paused"
            Stage.READY -> "ready"; Stage.INSTALLING -> "installing"; else -> "failed"
        })
        activity.onUpdateBadge(!latestMessage && available())
        showProgress()
    }

    private fun switch(next: Stage) {
        if (stage != next) {
            stage = next
            if (dialog?.isShowing == true || sheet?.dialog?.isShowing == true) {
                sheet?.dialog?.takeIf { stage !in setOf(Stage.DOWNLOADING, Stage.PAUSED, Stage.INSTALLING) }?.dismiss()
                open()
            }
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
            Stage.AVAILABLE -> showCard()
            Stage.READY, Stage.FAILED -> showDetails()
            Stage.DOWNLOADING, Stage.PAUSED, Stage.INSTALLING -> showTransfer()
        }
    }

    private fun showDetails(note: String? = null) {
        val builder = builder()
        when (stage) {
            Stage.AVAILABLE -> { showCard(); return }
            Stage.READY -> builder.setTitle(text("ready")).setMessage(note ?: if (activity.installationBlocked()) text("wait") else text("installHelp"))
                .setPositiveButton(text("install")) { _, _ -> install() }.setNegativeButton(text("close"), null)
            Stage.FAILED -> builder.setTitle(text("failed")).setPositiveButton(text("retry")) { _, _ -> startDownload() }
                .setNegativeButton(text("close"), null)
            else -> return
        }
        useDialog(builder.create())
    }

    private fun showTransfer() {
        if (sheet?.dialog?.isShowing == true && shownStage == stage) { showProgress(); return }
        dialog?.dismiss()
        val palette = UpdatePalette(activity)
        val ui = AttendanceUi(activity)
        val installing = stage == Stage.INSTALLING
        val next = UpdateSheet(activity, palette, cancelable = false) { funJob?.cancel(); if (sheet?.dialog?.isShowing != true) shownStage = null }
        val body = next.body
        body.addView(ui.text(text(if (installing) "installing" else if (stage == Stage.PAUSED) "paused" else "downloading"), 19f, palette.ink, true)
            .apply { setAccessibilityHeading(true) })
        road = RoadProgressView(activity, palette).apply { indeterminate = installing || stage == Stage.PAUSED }
        body.addView(road, LinearLayout.LayoutParams(-1, ui.dp(58)).apply { topMargin = ui.dp(12) })
        progressLabel = ui.text("", 14f, palette.muted).apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
        body.addView(progressLabel)
        funLine = ui.text(text(if (installing) "installingFun" else "fun1"), 15f, palette.ink, true).apply { setPadding(0, ui.dp(10), 0, ui.dp(4)) }
        body.addView(funLine)
        body.addView(ui.text(text(if (installing) "installHelp" else "keepOpen"), 13f, palette.muted))
        if (!installing) body.addView(TextView(activity).apply {
            text = this@AndroidUpdates.text("background"); textSize = 15f; setTextColor(palette.blue); gravity = Gravity.CENTER
            setPadding(0, ui.dp(14), 0, ui.dp(4)); isClickable = true; isFocusable = true
            setOnClickListener { next.dialog.dismiss() }
        }, LinearLayout.LayoutParams(-1, -2))
        sheet?.dialog?.dismiss()
        sheet = next
        shownStage = stage
        if (!activity.isFinishing && activity.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) next.show()
        funJob?.cancel()
        if (!installing) funJob = activity.lifecycleScope.launch {
            var index = 1
            while (true) { delay(3000); index = index % 3 + 1; funLine?.text = this@AndroidUpdates.text("fun$index") }
        }
        showProgress()
    }

    private fun showProgress() {
        if (shownStage != stage || sheet?.dialog?.isShowing != true) return
        val total = totalBytes
        val received = progressBytes
        val percent = if (total > 0) (received * 100 / total).coerceIn(0, 100).toInt() else 0
        road?.indeterminate = stage == Stage.INSTALLING || stage == Stage.PAUSED || total == 0L
        road?.setProgress(percent)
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
        if (attending) { dialog?.dismiss(); sheet?.dialog?.dismiss() }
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
        val shouldInstall = sheet?.dialog?.isShowing == true && shownStage in setOf(Stage.DOWNLOADING, Stage.PAUSED) &&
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

    /** The friendly "something new is ready" bottom sheet. */
    private fun showCard() {
        if (!available() || activity.installationBlocked()) { render(); return }
        val version = nextName()
        activity.lifecycleScope.launch {
            val items = loadHighlights(version, release?.notes.orEmpty())
            if (!available() || activity.installationBlocked() || activity.isFinishing) return@launch
            presentCard(version, items)
        }
    }

    private fun presentCard(version: String, items: List<UpdateHighlight>) {
        val palette = UpdatePalette(activity)
        val ui = AttendanceUi(activity)
        val mustUpdate = required()
        val name = UpdatePrompt.firstName(activity.updateIdentity()?.fullName.orEmpty())
        decisions.edit().putString("card_day_${nextCode()}", Workday.date()).apply()
        report("seen", version)
        dialog?.dismiss(); sheet?.dialog?.dismiss()
        val card = UpdateSheet(activity, palette, cancelable = true) { render() }
        val body = card.body
        body.addView(RocketView(activity, palette), LinearLayout.LayoutParams(-1, ui.dp(112)))
        body.addView(ui.text(named(if (mustUpdate) "cardRequiredHeadline" else "cardHeadline", name), 21f, palette.ink, true)
            .apply { setAccessibilityHeading(true); gravity = Gravity.CENTER })
        val size = nextSize()
        val meta = if (size > 0) text("cardMeta", "version" to version, "size" to UpdatePrompt.megabytes(size),
            "seconds" to UpdatePrompt.estimateSeconds(size).toString()) else text("cardMetaNoSize", "version" to version)
        body.addView(ui.text(meta, 14f, palette.muted).apply { gravity = Gravity.CENTER; setPadding(0, ui.dp(4), 0, ui.dp(14)) }, LinearLayout.LayoutParams(-1, -2))
        body.addView(ui.text(text("whatsNew"), 13f, palette.muted, true).apply { setPadding(0, 0, 0, ui.dp(8)) })
        body.addView(HighlightStrip(activity, palette, items), LinearLayout.LayoutParams(-1, -2))
        val note = when {
            mustUpdate -> text("requiredNote")
            UpdatePrompt.showPostponedNote(memory()) -> text("postponedNote")
            else -> null
        }
        note?.let { body.addView(ui.text(it, 13f, palette.muted).apply { setPadding(0, ui.dp(12), 0, 0) }) }
        body.addView(ShineButton(activity, palette, text("updateNow")).apply {
            setOnClickListener {
                report("update_now", version)
                decisions.edit().remove("remind_at_${nextCode()}").apply()
                card.dialog.setOnDismissListener(null); card.dialog.dismiss()
                startDownload()
            }
        }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = ui.dp(18) })
        if (!mustUpdate) {
            val choices = ui.row().apply { visibility = View.GONE; gravity = Gravity.CENTER }
            fun choice(label: String, remind: RemindChoice) = TextView(activity).apply {
                text = label; textSize = 14f; setTextColor(palette.blue); gravity = Gravity.CENTER
                background = ui.rounded(palette.card, palette.blue, 20)
                setPadding(ui.dp(16), ui.dp(9), ui.dp(16), ui.dp(9)); isClickable = true; isFocusable = true
                setOnClickListener {
                    val code = nextCode()
                    decisions.edit().putLong("remind_at_$code", UpdatePrompt.remindAt(remind, System.currentTimeMillis(), ZoneId.systemDefault()))
                        .putInt("postponed_$code", decisions.getInt("postponed_$code", 0) + 1).apply()
                    report(remind.event, version)
                    waiting = false
                    card.dialog.dismiss()
                }
            }
            val later = TextView(activity).apply {
                text = this@AndroidUpdates.text("remindLater"); textSize = 15f; setTextColor(palette.muted); gravity = Gravity.CENTER
                setPadding(0, ui.dp(14), 0, ui.dp(6)); isClickable = true; isFocusable = true
                setOnClickListener { visibility = View.GONE; choices.visibility = View.VISIBLE; choices.getChildAt(1)?.requestFocus() }
            }
            body.addView(later, LinearLayout.LayoutParams(-1, -2))
            choices.addView(ui.text(text("remindTitle"), 13f, palette.muted).apply { gravity = Gravity.CENTER }, LinearLayout.LayoutParams(-1, -2))
            val buttons = ui.row().apply { gravity = Gravity.CENTER }
            buttons.addView(choice(text("remindTonight"), RemindChoice.TONIGHT))
            buttons.addView(choice(text("remindMorning"), RemindChoice.MORNING), LinearLayout.LayoutParams(-2, -2).apply { marginStart = ui.dp(10) })
            choices.orientation = LinearLayout.VERTICAL
            choices.addView(buttons, LinearLayout.LayoutParams(-1, -2).apply { topMargin = ui.dp(8) })
            body.addView(choices, LinearLayout.LayoutParams(-1, -2).apply { topMargin = ui.dp(10) })
        }
        sheet = card
        shownStage = null
        if (activity.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) card.show()
    }

    private fun showCelebration(identity: UpdateIdentity, items: List<UpdateHighlight>) {
        if (activity.isFinishing || !activity.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) return
        val palette = UpdatePalette(activity)
        val ui = AttendanceUi(activity)
        val card = UpdateSheet(activity, palette, cancelable = true) {}
        val body = card.body
        body.addView(ui.text(named("celebrate", UpdatePrompt.firstName(identity.fullName)), 21f, palette.ink, true)
            .apply { gravity = Gravity.CENTER; setAccessibilityHeading(true) }, LinearLayout.LayoutParams(-1, -2))
        body.addView(ui.text(text("current", "version" to BuildConfig.VERSION_NAME), 14f, palette.muted)
            .apply { gravity = Gravity.CENTER; setPadding(0, ui.dp(4), 0, ui.dp(14)) }, LinearLayout.LayoutParams(-1, -2))
        val steps = items.filter { it.tourTarget != null }.take(3)
        if (steps.isEmpty()) {
            body.addView(HighlightStrip(activity, palette, items), LinearLayout.LayoutParams(-1, -2))
            body.addView(ShineButton(activity, palette, text("close")).apply { setOnClickListener { card.dialog.dismiss() } },
                LinearLayout.LayoutParams(-1, -2).apply { topMargin = ui.dp(16) })
        } else {
            body.addView(ui.text(text("tourOffer"), 16f, palette.ink).apply { gravity = Gravity.CENTER }, LinearLayout.LayoutParams(-1, -2))
            val heading = text("whatsNew")
            val tour = steps.map { WhatsNewStep(it.tourTarget!!, "${it.icon}  $heading", it.text) }
            val labels = WhatsNewLabels(heading, text("tourNext"), text("tourDone"), text("skip")) { step, total ->
                text("tourStep", "step" to step.toString(), "total" to total.toString())
            }
            body.addView(ShineButton(activity, palette, text("tourStart")).apply {
                setOnClickListener { card.dialog.dismiss(); activity.openWhatsNewTour(tour, labels) }
            }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = ui.dp(16) })
            body.addView(TextView(activity).apply {
                text = this@AndroidUpdates.text("skip"); textSize = 15f; setTextColor(palette.muted); gravity = Gravity.CENTER
                setPadding(0, ui.dp(14), 0, ui.dp(4)); isClickable = true; isFocusable = true
                setOnClickListener { card.dialog.dismiss() }
            }, LinearLayout.LayoutParams(-1, -2))
        }
        sheet?.dialog?.dismiss(); sheet = card
        card.show()
    }

    /** Settings → What's new: highlights of the version you're on, any time. */
    fun showWhatsNew() {
        activity.lifecycleScope.launch {
            val items = loadHighlights(BuildConfig.VERSION_NAME, emptyList())
            if (activity.isFinishing) return@launch
            val palette = UpdatePalette(activity)
            val ui = AttendanceUi(activity)
            val card = UpdateSheet(activity, palette, cancelable = true) {}
            card.body.addView(ui.text(text("whatsNew"), 21f, palette.ink, true).apply { setAccessibilityHeading(true) })
            card.body.addView(ui.text(version(), 14f, palette.muted).apply { setPadding(0, ui.dp(2), 0, ui.dp(14)) })
            items.forEach { item ->
                card.body.addView(ui.row().apply {
                    background = ui.rounded(palette.card, palette.card, 14)
                    setPadding(ui.dp(14), ui.dp(12), ui.dp(14), ui.dp(12))
                    addView(TextView(activity).apply { text = item.icon; textSize = 22f; importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO })
                    addView(ui.text(item.text, 15f, palette.ink).apply { setPadding(ui.dp(12), 0, 0, 0) }, LinearLayout.LayoutParams(0, -2, 1f))
                }, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = ui.dp(8) })
            }
            card.body.addView(ShineButton(activity, palette, text("close")).apply { setOnClickListener { card.dialog.dismiss() } },
                LinearLayout.LayoutParams(-1, -2).apply { topMargin = ui.dp(8) })
            sheet?.dialog?.takeIf { it.isShowing }?.let { return@launch }
            sheet = card
            card.show()
        }
    }
}
