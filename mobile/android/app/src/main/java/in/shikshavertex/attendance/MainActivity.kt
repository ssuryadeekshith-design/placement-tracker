package `in`.shikshavertex.attendance

import android.Manifest
import android.app.AlertDialog
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.credentials.CreatePublicKeyCredentialRequest
import androidx.credentials.CreatePublicKeyCredentialResponse
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetPublicKeyCredentialOption
import androidx.credentials.PublicKeyCredential
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.lifecycleScope
import com.google.firebase.auth.FirebaseAuth
import kotlinx.coroutines.launch
import kotlinx.coroutines.Job
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.tasks.await
import org.json.JSONObject
import java.time.Instant
import java.time.format.DateTimeFormatter

class MainActivity : FragmentActivity() {
    private lateinit var content: LinearLayout
    private lateinit var message: TextView
    private lateinit var auth: FirebaseAuth
    private lateinit var api: ApiClient
    private val updates = AndroidUpdates(this)
    private var busy = false
    private var appAvailable = false
    private var ceremonyInProgress = false
    private var restoreAfterPrompt = false
    private var actionGeneration = 0L
    private var actionJob: Job? = null
    private var policyJob: Job? = null
    private var connectingToServer = false
    private var connectionBanner: TextView? = null
    private var session: JSONObject? = null
    private var registeredPasskey = false
    private var biometricConfigured = false
    private var pendingPermissions: (() -> Unit)? = null
    private var pendingSharingPermission: Long? = null
    private var sharingStartJob: Job? = null
    private var sharingStartToken: Long? = null
    private val buttons = mutableListOf<Button>()
    private var trackingLabel: TextView? = null
    private var dashboardScreen: EmployeeDashboardScreen? = null
    private var lastDashboardModel: EmployeeDashboardModel? = null
    private var authScreen: AuthScreen? = null
    private var verificationScreen: VerificationScreen? = null
    private var verificationJob: Job? = null
    private var viewerScreen: AttendanceViewerScreen? = null
    private var designedBusy: ((Boolean) -> Unit)? = null
    private var designedMessage: ((String) -> Unit)? = null
    private var designedNotice: ((String) -> Unit)? = null
    private var preferredAttendanceSession = ""
    private var dailyScreen: DailyAttendanceScreen? = null
    private var legacyAttendanceInProgress = false
    private var onScreenBack: (() -> Unit)? = null
        set(value) { field = value; screenBack.isEnabled = value != null }
    private val screenBack = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() { onScreenBack?.invoke() }
    }
    private var approvalPhoto: String? = null
    private var approvalScreen: EmployeeApprovalScreen? = null
    private var hrWorkspace: HrWorkspace? = null
    private var hrFileCallback: android.webkit.ValueCallback<Array<Uri>>? = null
    private var pendingExcel: ApiClient.ExcelDownload? = null
    private val hrFile = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        hrFileCallback?.onReceiveValue(android.webkit.WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data))
        hrFileCallback = null
    }
    private val hrExcel = registerForActivityResult(ActivityResultContracts.CreateDocument("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")) { uri ->
        val download = pendingExcel
        pendingExcel = null
        if (download != null) lifecycleScope.launch {
            try {
                if (uri != null) kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                    val output = contentResolver.openOutputStream(uri) ?: error("The report destination is unavailable.")
                    download.file.inputStream().use { input -> output.use { input.copyTo(it) } }
                }
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) { showMessage("The attendance report could not be saved.") }
            finally { download.file.delete() }
        }
    }
    private var photoResult: ((String?) -> Unit)? = null
    private var cameraFile: java.io.File? = null
    private val photoPicker = registerForActivityResult(ActivityResultContracts.GetContent()) { uri -> receivePhoto(uri) }
    private val photoCamera = registerForActivityResult(object : ActivityResultContracts.TakePicture() {
        override fun createIntent(context: android.content.Context, input: Uri): Intent =
            super.createIntent(context, input).putExtra("android.intent.extras.CAMERA_FACING", 1)
                .putExtra("android.intent.extra.USE_FRONT_CAMERA", true)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
                .apply { clipData = android.content.ClipData.newRawUri("Profile photo", input) }
    }) { taken ->
        val file = cameraFile
        cameraFile = null
        receivePhoto(if (taken && file != null) Uri.fromFile(file) else null, file)
    }
    private var exportRows: List<List<String>> = emptyList()
    private val csvDownload = registerForActivityResult(ActivityResultContracts.CreateDocument("text/csv")) { uri ->
        if (uri != null) runCatching { contentResolver.openOutputStream(uri)?.bufferedWriter()?.use { out ->
            exportRows.forEach { row -> out.write(row.joinToString(",") { "\"" + it.replace("\"", "\"\"") + "\"" } + "\r\n") }
        } }.onFailure { android.widget.Toast.makeText(this, "Could not write the CSV. Try again.", android.widget.Toast.LENGTH_LONG).show() }
    }
    private val pdfDownload = registerForActivityResult(ActivityResultContracts.CreateDocument("application/pdf")) { uri ->
        if (uri != null) runCatching { contentResolver.openOutputStream(uri)?.use { out ->
            val document = android.graphics.pdf.PdfDocument()
            try {
                val paint = android.graphics.Paint().apply { textSize = 13f; isAntiAlias = true }
                exportRows.drop(1).chunked(29).forEachIndexed { index, rows ->
                    val page = document.startPage(android.graphics.pdf.PdfDocument.PageInfo.Builder(595, 842, index + 1).create())
                    page.canvas.drawText("${getString(R.string.app_name)} · Monthly attendance (IST)", 42f, 54f, paint)
                    (exportRows.take(1) + rows).forEachIndexed { rowIndex, row ->
                        row.forEachIndexed { column, value -> page.canvas.drawText(value, 42f + 104f * column, 90f + 22f * rowIndex, paint) }
                    }
                    document.finishPage(page)
                }
                document.writeTo(out)
            } finally { document.close() }
        } }.onFailure { android.widget.Toast.makeText(this, "Could not write the PDF. Try again.", android.widget.Toast.LENGTH_LONG).show() }
    }
    private val savedReceipts = mutableMapOf<String, JSONObject>()
    private val permissionRequest = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { grants ->
        val action = pendingPermissions
        val sharingToken = pendingSharingPermission
        pendingPermissions = null; pendingSharingPermission = null
        if (LocationAccess.precisePermission(this) && grants.values.all { it }) {
            if (sharingToken == null || TrackingService.status.isCurrent(sharingToken)) action?.invoke()
        } else if (sharingToken != null) {
            TrackingService.status.failed(sharingToken, "Sharing did not start. Allow precise location and notifications, then give consent again when ready.")
            sharingStartToken = null
        } else if (dailyScreen?.root?.isAttachedToWindow == true) dailyScreen?.locationPermissionDenied()
        else showMessage("Permission was not granted. Enable precise location in Android settings, then retry.")
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        onBackPressedDispatcher.addCallback(this, screenBack)
        layout()
        updates.openNotification(intent)
        if (!AttendanceApplication.configured) {
            if (AttendanceApplication.firebaseConfigured) {
                heading("Firebase connected — attendance service needed")
                text("Firebase is configured. The attendance service address is still missing from this build. Ask the administrator for an updated build connected to the hosted attendance service. No tracking is running.")
            } else {
                heading("Connect your attendance project")
                text("Firebase Android configuration is missing or invalid in this build. Ask the administrator for a configured build. No tracking is running.")
            }
            return
        }
        try { auth = FirebaseAuth.getInstance(); api = ApiClient(this) { connecting -> lifecycleScope.launch {
            connectingToServer=connecting; connectionBanner?.visibility=if(connecting) View.VISIBLE else View.GONE
        } } }
        catch (_: Exception) { text("The app configuration is invalid. Ask the administrator for a configured build. No tracking is running."); return }
        lifecycleScope.launch { TrackingService.status.flow.collect {
            trackingLabel?.text = it.forUser(auth.currentUser?.uid.orEmpty()).message
        } }
        appAvailable = true
        openAccount()
    }
    override fun onResume() {
        super.onResume()
        updates.onResume()
        dailyScreen?.resumeFromWifiSettings()
        dailyScreen?.refreshGuide()
        dashboardScreen?.guidedTour?.refresh()
        if (::api.isInitialized) {
            refreshAccessPolicy()
        }
    }
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        updates.openNotification(intent)
    }
    override fun onPause() {
        authScreen?.clearPassword()
        policyJob?.cancel()
        if (!ceremonyInProgress) dailyScreen?.pauseCapture()
        AttendanceWifi.stopObserving()
        super.onPause()
    }
    // Include pending location permissions and foreground saves when handing off to an installer.
    internal fun installationBlocked(): Boolean =
        busy || ceremonyInProgress || pendingPermissions != null ||
            dailyScreen?.let { it.root.isAttachedToWindow && it.attendanceBusy } == true

    internal fun updateSettingsLabel() = updates.text("settings") + " · " + updates.text("version", "version" to BuildConfig.VERSION_NAME)
    internal fun showUpdateSettings() = updates.openSettings()
    internal fun whatsNewLabel() = updates.text("whatsNew")
    internal fun showWhatsNew() = updates.showWhatsNew()
    internal fun updateIdentity(): UpdateIdentity? = session?.optJSONObject("user")?.let { user ->
        UpdateIdentity(user.optString("fullName").ifBlank { EmployeePresentation.nameFromEmail(user.optString("email"), "") },
            user.optString("role") == "committee")
    }
    internal fun updateApi(): ApiClient? = if (::api.isInitialized && auth.currentUser != null && session != null) api else null
    private var updateBadge = false
    internal fun hasUpdateBadge() = updateBadge
    internal fun onUpdateBadge(visible: Boolean) {
        if (updateBadge == visible) return
        updateBadge = visible
        dailyScreen?.refreshUpdateBadge()
    }
    internal fun onUpdateInstalled() { updateBadge = false; dailyScreen?.refreshUpdateBadge() }
    /** After the success tick finishes, wait 2 s, then let the update card decide whether to appear. */
    internal fun onAttendanceCelebrated() = updates.onAttendanceCelebrated()
    internal fun openWhatsNewTour(steps: List<WhatsNewStep>, labels: WhatsNewLabels) { dailyScreen?.openWhatsNewTour(steps, labels) }

    override fun onDestroy() {
        updates.close()
        hrWorkspace?.close(); hrWorkspace = null
        pendingExcel?.file?.delete()
        if (pendingSharingPermission != null || sharingStartJob?.isActive == true) stopDailySharing()
        super.onDestroy()
    }
    private fun refreshAccessPolicy() {
        policyJob?.cancel()
        policyJob = lifecycleScope.launch {
            try {
                AttendancePolicyState.current = api.loadPolicy()
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (error: Exception) { showMessage(error.message ?: "Cannot load attendance settings. Check your internet and retry.") }
        }
    }
    private fun openAccount() {
        if (!appAvailable) return
        val user = auth.currentUser
        if (user == null) renderLogin() else if (!user.isEmailVerified) renderVerification() else runAction { establishSession() }
    }
    private fun layout() {
        onScreenBack = null
        WindowCompat.setDecorFitsSystemWindows(window, true)
        dashboardScreen = null; viewerScreen = null; authScreen = null; verificationScreen = null; verificationJob?.cancel(); designedBusy = null; designedMessage = null; designedNotice = null
        buttons.clear(); trackingLabel = null
        val ui = AttendanceUi(this)
        val body = ui.canvas()
        body.addView(ui.text(getString(R.string.app_name), 14f, AttendanceUi.HEADING, true))
        ui.space(body, 18)
        content = ui.card(body)
        mountWithConnectionBanner(ScrollView(this).apply { isFillViewport = true; fitsSystemWindows = true; addView(body) }, false)
        heading("Employee workspace")
        message = text("").apply { setTextColor(AttendanceUi.RED); accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
    }
    private fun heading(value: String) = AttendanceUi(this).text(value, 24f, AttendanceUi.HEADING, true).apply { setPadding(0, dp(10), 0, dp(12)); content.addView(this) }
    private fun text(value: String, size: Float = 15f): TextView = AttendanceUi(this).text(value, size).apply {
        setPadding(0, dp(6), 0, dp(8)); content.addView(this)
    }
    private fun button(label: String, action: () -> Unit): Button = AttendanceUi(this).button(content, label, label.contains("retry", true) || label.startsWith("Allow")) {
        if (!busy) action()
    }.also { buttons.add(it) }
    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
    private fun showMessage(value: String) {
        val display = designedMessage
        if (display != null) display(value) else { message.setTextColor(AttendanceUi.RED); message.text = value }
    }
    private fun showNotice(value: String) {
        val display = designedNotice
        if (display != null) display(value) else { message.setTextColor(AttendanceUi.GREEN); message.text = value }
    }
    private fun mountDesigned(view: View, setBusy: (Boolean) -> Unit, displayMessage: (String) -> Unit, displayNotice: (String) -> Unit = displayMessage,
                              keepHrWorkspace: Boolean = false, onBack: (() -> Unit)? = null) {
        onScreenBack = onBack
        restoreAfterPrompt = false
        if (!keepHrWorkspace) { hrWorkspace?.close(); hrWorkspace = null }
        if (verificationScreen?.root !== view) { verificationJob?.cancel(); verificationScreen = null }
        if (authScreen?.root !== view) authScreen = null
        buttons.clear(); trackingLabel = null
        designedBusy = setBusy; designedMessage = displayMessage; designedNotice = displayNotice
        view.fitsSystemWindows = false
        val left = view.paddingLeft; val top = view.paddingTop
        val right = view.paddingRight; val bottom = view.paddingBottom
        WindowCompat.setDecorFitsSystemWindows(window, false)
        ViewCompat.setOnApplyWindowInsetsListener(view) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            v.setPadding(left + bars.left, top + bars.top, right + bars.right, bottom + maxOf(bars.bottom, ime.bottom))
            insets
        }
        mountWithConnectionBanner(view, true); ViewCompat.requestApplyInsets(view)
        setBusy(busy)
    }
    private fun mountWithConnectionBanner(view: View, edgeToEdge: Boolean) {
        val ui=AttendanceUi(this)
        val host=ui.column()
        val banner=ui.text(ServerConnectionGate.MESSAGE,14f,AttendanceUi.AMBER).apply {
            background=ui.rounded(AttendanceUi.WARNING_BG)
            setPadding(dp(16),dp(12),dp(16),dp(12))
            visibility=if(connectingToServer) View.VISIBLE else View.GONE
            accessibilityLiveRegion=View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        host.addView(banner,LinearLayout.LayoutParams(-1,-2))
        host.addView(updates.view(), LinearLayout.LayoutParams(-1, -2))
        host.addView(view,LinearLayout.LayoutParams(-1,0,1f))
        if(edgeToEdge) ViewCompat.setOnApplyWindowInsetsListener(host) { _,insets ->
            val bars=insets.getInsets(WindowInsetsCompat.Type.systemBars())
            banner.setPadding(dp(16),dp(12)+bars.top,dp(16),dp(12)); host.setPadding(bars.left,0,bars.right,bars.bottom); insets
        }
        connectionBanner=banner; setContentView(host)
    }

    private fun runAction(action: suspend () -> Unit) {
        if (busy || !appAvailable) return
        val generation = ++actionGeneration
        busy = true; buttons.forEach { it.isEnabled = false }; designedBusy?.invoke(true); showMessage("")
        actionJob = lifecycleScope.launch {
            try { action() } catch (cancelled: CancellationException) { throw cancelled } catch (error: Exception) {
                if (appAvailable && generation == actionGeneration) {
                    if (restoreAfterPrompt) { restoreAfterPrompt = false; runCatching { renderDashboard() } }
                    showMessage(friendlyError(error))
                }
            } finally { if (generation == actionGeneration) { busy = false; buttons.forEach { it.isEnabled = true }; designedBusy?.invoke(false) } }
        }
    }
    private fun showDesignLoading(title: String) {
        val ui = AttendanceUi(this)
        val root = ui.canvas()
        root.addView(ui.text(getString(R.string.app_name), 14f, AttendanceUi.HEADING, true))
        ui.space(root); ui.section(root, title, "Retrieving your authorized attendance data.")
        ui.space(root)
        val card = ui.card(root)
        val progress = android.widget.ProgressBar(this)
        card.addView(progress)
        val error = ui.text("", 14f, AttendanceUi.RED).apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
        card.addView(error)
        val retry = ui.button(card, "Retry", true) { runAction { renderDashboard() } }
        val signOut = ui.button(card, "Sign out") { signOutAccount() }
        mountDesigned(root, { loading -> progress.visibility = if (loading) View.VISIBLE else View.GONE; retry.isEnabled = !loading; signOut.isEnabled = !loading }, { value -> error.text = value; if (value.isNotBlank()) progress.visibility = View.GONE })
    }

    private fun friendlyError(error: Exception): String = when (error) {
        is androidx.credentials.exceptions.GetCredentialCancellationException,
        is androidx.credentials.exceptions.CreateCredentialCancellationException -> "Phone verification was cancelled. Try again when you are ready."
        is androidx.credentials.exceptions.NoCredentialException -> "Biometric verification is unavailable. Use the phone you enrolled, or contact HR for help."
        is com.google.firebase.auth.FirebaseAuthInvalidUserException -> if (error.errorCode == "ERROR_USER_DISABLED")
            "This account is disabled. Contact HR for account recovery."
            else "Email or password was not accepted. Register if this is your first time, or reset your app password."
        is com.google.firebase.auth.FirebaseAuthInvalidCredentialsException -> if (error.errorCode == "ERROR_INVALID_EMAIL")
            "Enter a valid work email address."
            else "Email or password was not accepted. Register if this is your first time, or reset your app password."
        is com.google.firebase.auth.FirebaseAuthUserCollisionException -> "This email already has an attendance account. Sign in or reset your app password."
        is com.google.firebase.FirebaseNetworkException -> "Could not connect. Check your internet connection and try again."
        is com.google.firebase.FirebaseTooManyRequestsException -> "Too many attempts. Wait a little before trying again."
        else -> error.message ?: "The operation failed. Please try again."
    }
    private fun renderLogin() {
        if (!appAvailable) return
        verificationJob?.cancel(); verificationScreen = null; dashboardScreen = null; viewerScreen = null
        val screen = AuthScreen(this, AuthActions(
            onSignIn = { email, password -> runAction {
                auth.signInWithEmailAndPassword(email, password).await(); authScreen?.clearPassword()
                auth.currentUser?.reload()?.await()
                if (auth.currentUser?.isEmailVerified == true) establishSession() else renderVerification()
            } },
            onRegister = { email, password -> runAction {
                auth.createUserWithEmailAndPassword(email, password).await(); authScreen?.clearPassword()
                renderVerification()
                sendVerificationEmail()
            } },
            onReset = { email -> runAction { auth.sendPasswordResetEmail(email).await(); showNotice("If this email has an account, a reset link has been sent. Check your inbox and spam folder, then return to sign in.") } }
        ))
        authScreen = screen
        mountDesigned(screen.root, screen::setBusy, screen::showMessage, screen::showNotice)
    }
    private fun verificationWait(): Int {
        val uid = auth.currentUser?.uid ?: return 0
        val saved = getSharedPreferences("verification_cooldown", MODE_PRIVATE)
        if (!saved.contains("$uid:epoch")) return 0
        return VerificationCooldown(saved.getLong("$uid:epoch", 0), saved.getLong("$uid:elapsed", 0))
            .secondsRemaining(System.currentTimeMillis(), android.os.SystemClock.elapsedRealtime())
    }
    private fun startVerificationCooldown(uid: String) {
        getSharedPreferences("verification_cooldown", MODE_PRIVATE).edit()
            .putLong("$uid:epoch", System.currentTimeMillis())
            .putLong("$uid:elapsed", android.os.SystemClock.elapsedRealtime()).apply()
        verificationScreen?.updateCooldown(verificationWait())
    }
    private suspend fun sendVerificationEmail() {
        val user = auth.currentUser ?: throw IllegalStateException("Your sign-in has ended. Sign out and sign in again before requesting verification.")
        verificationScreen?.setOperation(VerificationOperation.SENDING)
        try {
            user.sendEmailVerification().await()
        } catch (error: com.google.firebase.FirebaseTooManyRequestsException) {
            startVerificationCooldown(user.uid)
            throw IllegalStateException("Firebase has temporarily limited verification requests. Wait before retrying; its limit may last longer than the displayed cooldown.", error)
        }
        startVerificationCooldown(user.uid)
        showNotice("Verification email sent. Check your inbox and spam folder. Open its link, then return and check your status.")
    }
    private suspend fun checkEmailVerification() {
        val user = auth.currentUser ?: throw IllegalStateException("Your sign-in has ended. Sign out and sign in again to check verification.")
        verificationScreen?.setOperation(VerificationOperation.CHECKING)
        user.reload().await()
        val refreshed = auth.currentUser
        check(refreshed?.uid == user.uid) { "Your account changed. Sign in again to check verification." }
        if (refreshed?.isEmailVerified == true) {
            verificationScreen?.markVerified()
            establishSession()
        } else verificationScreen?.showUnverified()
    }
    private fun renderVerification() {
        if (!appAvailable) return
        authScreen = null; dashboardScreen = null; viewerScreen = null; verificationJob?.cancel()
        val screen = VerificationScreen(this, auth.currentUser?.email.orEmpty(), verificationWait(), VerificationActions(
            onVerified = { runAction { checkEmailVerification() } },
            onResend = { if (verificationWait() == 0) runAction {
                if (auth.currentUser?.isEmailVerified == true) checkEmailVerification() else sendVerificationEmail()
            } },
            onSignOut = ::signOutAccount
        ))
        verificationScreen = screen
        mountDesigned(screen.root, screen::setBusy, screen::showMessage, screen::showNotice)
        verificationJob = lifecycleScope.launch {
            while (verificationScreen === screen && appAvailable) { screen.updateCooldown(verificationWait()); kotlinx.coroutines.delay(1000) }
        }
    }
    private suspend fun establishSession() {
        if (!appAvailable) return
        // reload() updates the profile; force-refresh the signed email_verified claim as well.
        try {
            session = api.json("/session", "POST", JSONObject())
        } catch (error: ApiException) {
            if (error.status >= 500 && openCachedWorkday()) return
            if (error.code != "HR_APPROVAL_REQUIRED") throw error
            val status = api.json("/registration/status")
            if (!status.optBoolean("approved")) { renderEmployeeApproval(status); return }
            // HR bootstrap/approval changes signed claims, so refresh before use.
            auth.currentUser?.getIdToken(true)?.await()
            session = api.json("/session", "POST", JSONObject())
        } catch (error: Exception) {
            if (error is kotlinx.coroutines.CancellationException) throw error
            if ((error is java.io.IOException || error is com.google.firebase.FirebaseNetworkException) && openCachedWorkday()) return
            throw error
        }
        renderDashboard()
    }
    private fun renderEmployeeApproval(status: JSONObject) {
        if (!appAvailable) return
        verificationJob?.cancel(); verificationScreen = null; authScreen = null; dashboardScreen = null; viewerScreen = null
        lateinit var screen: EmployeeApprovalScreen
        screen = EmployeeApprovalScreen(this, auth.currentUser?.email.orEmpty(), status, ApprovalActions(
            onRequest = { name, employeeId -> runAction {
                screen.setOperation(ApprovalOperation.REQUESTING)
                try {
                    val request = JSONObject().put("fullName", name)
                    if (status.optBoolean("requireWorkdayProfile")) request.put("employeeId", employeeId)
                    approvalPhoto?.let { request.put("photo", it) }
                    api.json("/registration/request", "POST", request)
                    approvalPhoto = null
                } catch (cancelled: CancellationException) { throw cancelled }
                catch (error: Exception) {
                    if (error is ApiException && error.status == 400) throw error
                    screen.markStatusUnavailable()
                    throw IllegalStateException("The request could not be confirmed. Check approval status before trying again. ${friendlyError(error)}", error)
                }
                // A successful POST must not leave a duplicate form if the following GET fails.
                screen.markStatusUnavailable(); screen.setOperation(ApprovalOperation.CHECKING)
                val latest = try { api.json("/registration/status") }
                catch (cancelled: CancellationException) { throw cancelled }
                catch (error: Exception) {
                    throw IllegalStateException("The request service responded, but the latest status could not be loaded. Tap Check approval status. ${friendlyError(error)}", error)
                }
                renderEmployeeApproval(latest)
                when (ApprovalPresentation.state(latest.opt("status") as? String, latest.opt("approved") as? Boolean)) {
                    EmployeeApprovalState.APPROVED -> establishSession()
                    EmployeeApprovalState.PENDING -> showNotice("Your request is pending HR review. Check your status after HR reviews your employee profile.")
                    else -> Unit
                }
            } },
            onRefresh = { runAction {
                screen.setOperation(ApprovalOperation.CHECKING)
                val latest = try { api.json("/registration/status") }
                catch (cancelled: CancellationException) { throw cancelled }
                catch (error: Exception) { screen.markStatusUnavailable(); throw error }
                renderEmployeeApproval(latest)
                if (ApprovalPresentation.state(latest.opt("status") as? String, latest.opt("approved") as? Boolean) == EmployeeApprovalState.APPROVED) establishSession()
            } },
            onSignOut = ::signOutAccount,
            onPhoto = { chooseProfilePhoto(approvalPhoto != null) { image ->
                if (approvalScreen === screen && screen.root.isAttachedToWindow) {
                    approvalPhoto = image
                    screen.setPhoto(image)
                }
            } }
        ), emailVerified = auth.currentUser?.isEmailVerified == true)
        approvalScreen = screen
        screen.setPhoto(approvalPhoto)
        mountDesigned(screen.root, screen::setBusy, screen::showMessage, screen::showNotice)
    }
    private fun chooseProfilePhoto(hasPhoto: Boolean, result: (String?) -> Unit) {
        val choices = listOf("Take a photo", "Choose from gallery") + if (hasPhoto) listOf("Remove photo") else emptyList()
        AlertDialog.Builder(this).setTitle("Profile picture").setItems(choices.toTypedArray()) { _, choice ->
            when (choice) {
                0 -> {
                    photoResult = result
                    try {
                        val dir = java.io.File(cacheDir, "profile-camera").apply { mkdirs() }
                        cameraFile = java.io.File.createTempFile("profile-", ".jpg", dir)
                        val uri = androidx.core.content.FileProvider.getUriForFile(this, "${packageName}.updates", checkNotNull(cameraFile))
                        photoCamera.launch(uri)
                    } catch (_: Exception) {
                        cameraFile?.delete(); cameraFile = null; photoResult = null
                        android.widget.Toast.makeText(this, "Camera unavailable. Choose from gallery.", android.widget.Toast.LENGTH_LONG).show()
                    }
                }
                1 -> {
                    photoResult = result
                    try { photoPicker.launch("image/*") }
                    catch (_: android.content.ActivityNotFoundException) {
                        photoResult = null
                        android.widget.Toast.makeText(this, "Photo gallery unavailable.", android.widget.Toast.LENGTH_LONG).show()
                    }
                }
                2 -> AlertDialog.Builder(this).setTitle("Remove photo?")
                    .setMessage("Your profile will show the default picture.")
                    .setNegativeButton("Cancel", null)
                    .setPositiveButton("Remove photo") { _, _ -> result(null) }.show()
            }
        }.setNegativeButton("Cancel", null).show()
    }

    private fun receivePhoto(uri: Uri?, temporaryFile: java.io.File? = null) {
        val result = photoResult
        photoResult = null
        if (uri == null || result == null) { temporaryFile?.delete(); return }
        lifecycleScope.launch {
            try {
                val image = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { AttendancePhoto.decode(contentResolver, uri) }
                AttendancePhoto.crop(this@MainActivity, image, result)
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (failure: Exception) { android.widget.Toast.makeText(this@MainActivity, failure.message ?: "This photo could not be opened.", android.widget.Toast.LENGTH_LONG).show() }
            finally { temporaryFile?.delete() }
        }
    }

    private fun openCachedWorkday(): Boolean {
        val uid = auth.currentUser?.uid ?: return false
        val store = SecureWorkdayStore(this)
        val profile = store.get("profile-$uid")?.let(::JSONObject) ?: return false
        val cached = store.get("today-$uid")?.let(::JSONObject) ?: return false
        val legacy = store.get("legacy-venue-$uid")?.let { LegacyDailyAttendance(api, uid, JSONObject(it), ::verifyPasskey) }
        mountWorkday(profile, cached, legacy)
        return true
    }
    private fun canOpenLiveAttendance(employee: JSONObject): Boolean {
        if (employee.optString("role") != "committee") return false
        val allowedEmail = employee.optString("email").lowercase(java.util.Locale.ROOT) in setOf(
            "hr@shikshavertex.in", "hr_abhimanyu@shikshavertex.in", "hr_kowshik@shikshavertex.in", "surya_deekshith@shikshavertex.in")
        return allowedEmail && employee.optBoolean("canViewLiveAttendance", true)
    }

    private fun mountWorkday(employee: JSONObject, today: JSONObject, legacy: LegacyDailyAttendance? = null, phoneIssue: String? = null) {
        dashboardScreen = null; viewerScreen = null
        val screen = DailyAttendanceScreen(this, api, employee, today,
            requestLocation = ::requestAttendanceLocation,
            choosePhoto = ::chooseProfilePhoto,
            export = { month, rows, pdf ->
                exportRows = rows
                if (pdf) pdfDownload.launch("attendance-$month.pdf") else csvDownload.launch("attendance-$month.csv")
            },
            onSignOut = ::signOutAccount,
            onExit = ::requestExit,
            // HR keeps the HR Control button even while the saved screen is shown; tapping it reconnects first.
            onHrControl = if (canOpenLiveAttendance(employee)) ({ replay ->
                runAction {
                    if (session == null) establishSession()
                    val live = session?.optJSONObject("user")
                    when {
                        live == null -> android.widget.Toast.makeText(this@MainActivity, "Still connecting to the server. HR Control opens once it responds – try again in a moment.", android.widget.Toast.LENGTH_LONG).show()
                        !canOpenLiveAttendance(live) -> android.widget.Toast.makeText(this@MainActivity, "This account no longer has HR access.", android.widget.Toast.LENGTH_LONG).show()
                        legacy == null -> openHrWorkspace(live, replay)
                        else -> renderDashboard(legacyControls = true, replayHrTour = replay)
                    }
                }
            }) else null,
            verifyCheckIn = { request, network ->
                verifyAttendanceBiometrics { api.workday("/passkey/options", "POST", request, network) }
            },
            setUpPasskey = ::enrollPasskey,
            legacy = legacy, initialPhoneIssue = phoneIssue)
        dailyScreen = screen
        mountDesigned(screen.root, {}, { message -> if (message.isNotBlank()) android.widget.Toast.makeText(this, message, android.widget.Toast.LENGTH_LONG).show() },
            onBack = { if (!screen.goBackFromHistory()) requestExit() })
        screen.root.post { if (dailyScreen === screen) updates.onHomeShown() }
    }
    private suspend fun renderWorkday(employee: JSONObject) {
        val store = SecureWorkdayStore(this)
        val uid = employee.getString("uid")
        try {
            // An HR account can manage attendance from a phone other than its personal check-in phone.
            val phoneIssue = try { api.workday("/phone", "POST", JSONObject()); null }
            catch (error: ApiException) {
                if (error.status != 403 || !canOpenLiveAttendance(employee)) throw error
                error.message ?: "Use your registered attendance phone."
            }
            val today = api.workday("/today").put("receivedAt", System.currentTimeMillis())
            store.put("profile-$uid", employee.toString())
            store.put("today-$uid", today.toString())
            store.put("legacy-venue-$uid", null)
            if (today.optJSONObject("record")?.opt("checkIn") is String) {
                getSharedPreferences("workday_settings", MODE_PRIVATE).edit().putString("marked_date", today.getString("date")).apply()
            }
            mountWorkday(employee, today, phoneIssue = phoneIssue)
        } catch (error: Exception) {
            if (error is kotlinx.coroutines.CancellationException) throw error
            if ((error is java.io.IOException || error is com.google.firebase.FirebaseNetworkException || error is ApiException && error.status >= 500) && openCachedWorkday()) return
            throw error
        }
    }
    private fun openHrWorkspace(employee: JSONObject, replayTour: Boolean) {
        if (hrWorkspace != null) return
        check(canOpenLiveAttendance(employee)) { "Live attendance access is required." }
        dailyScreen = null; dashboardScreen = null; viewerScreen = null
        val personal: () -> Unit = { runAction { renderWorkday(employee) } }
        val workspace = HrWorkspace(this, api, employee.getString("uid"),
            chooseFile = { intent, callback ->
                hrFileCallback?.onReceiveValue(null)
                hrFileCallback = callback
                try { hrFile.launch(intent); true }
                catch (_: android.content.ActivityNotFoundException) { hrFileCallback = null; false }
            },
            saveExport = ::saveExcel,
            personal = personal,
            signOut = ::signOutAccount, replayTour = replayTour)
        hrWorkspace = workspace
        val ui = AttendanceUi(this)
        val body = ui.column().apply { background = AttendanceUi.backdrop() }
        val host = android.widget.FrameLayout(this).apply { addView(body, android.widget.FrameLayout.LayoutParams(-1, -1)) }
        ui.button(body, "My attendance", action = personal)
        body.addView(workspace.view, LinearLayout.LayoutParams(-1, 0, 1f))
        mountDesigned(host, {}, { value ->
            if (value.isNotBlank()) android.widget.Toast.makeText(this, value, android.widget.Toast.LENGTH_LONG).show()
        }, keepHrWorkspace = true, onBack = { workspace.goBack(personal) })
    }

    private suspend fun renderDashboard(celebrateEventId: String = "", legacyControls: Boolean = false, replayHrTour: Boolean = false) {
        if (!appAvailable) return
        val employee = session?.optJSONObject("user") ?: return
        if (dashboardScreen == null && viewerScreen == null) showDesignLoading(if (employee.optString("role") == "attendance-viewer") "Loading attendance records" else "Loading my attendance")
        if (employee.optString("role") == "attendance-viewer") { renderAttendanceReport(); return }
        if (session?.optJSONObject("venue")?.optBoolean("workdayAttendance") == true) {
            renderWorkday(employee)
            return
        }
        if (!canOpenLiveAttendance(employee) || !legacyControls && celebrateEventId.isBlank()) {
            val venue = session?.optJSONObject("venue") ?: error("Office location settings are unavailable.")
            val uid = employee.getString("uid")
            val legacy = LegacyDailyAttendance(api, uid, venue, ::verifyPasskey)
            val today = legacy.today()
            SecureWorkdayStore(this).apply {
                put("profile-$uid", employee.toString())
                put("today-$uid", today.toString())
                put("legacy-venue-$uid", venue.toString())
            }
            mountWorkday(employee, today, legacy)
            return
        }
        val eventResponse = api.array("/events")
        val biometric = api.json("/biometrics")
        val history = api.json("/attendance-summary").getJSONArray("logs")
        registeredPasskey = biometric.optBoolean("registered")
        biometricConfigured = biometric.optBoolean("configured")
        val allEvents = (0 until eventResponse.length()).map { eventResponse.getJSONObject(it) }
        val today = allEvents.filter { it.optString("date") == Workday.date() }
        val uid = employee.optString("uid")
        val currentReceipts = (0 until history.length()).map(history::getJSONObject)
            .filter { it.optString("uid") == uid }
        savedReceipts.keys.removeAll { it.startsWith("$uid:") }
        for (record in currentReceipts) savedReceipts["$uid:${record.optString("eventId")}"] = record
        val receipts = savedReceipts.values.filter { it.optString("uid") == uid }.map { record ->
            ReceiptRecord(uid, record.optString("eventId"), record.optString("timestamp"), record.optString("attendanceMode", "legacy"),
                record.optJSONObject("verification")?.optString("method") == "passkey-user-verification",
                officeConnectionObserved(record), record.opt("locationVerified") == true, record.opt("departureTime") as? String ?: "", record.opt("halfDayLeave") as? String ?: "",
                record.opt("fullName") as? String ?: "", record.opt("signedInAt") as? String ?: "")
        }
        val todayReceipts = EmployeePresentation.receipts(uid, today.map { it.optString("id") }.toSet(), receipts)
        val sessions = today.filter { it.optBoolean("checkInOpen") || todayReceipts.containsKey(it.optString("id")) }
        val onsite = true
        val model = EmployeeDashboardModel(
            employee.optString("fullName"), employee.optString("email"), employee.optString("department"), employee.optString("team"),
            session?.optJSONObject("venue")?.optString("address") ?: "2nd floor, Srivari Arcade, Bengaluru",
            onsite,
            registeredPasskey, biometricConfigured, sessions.map { DashboardSession(it.getString("id"), it.optString("title"), it.optString("date"), it.opt("checkInOpen") == true) }, todayReceipts,
            "Checked on submission",
            if (!onsite) "Not required" else if (runCatching { AttendanceWifi.requireConnected(this) }.isSuccess) "Connected now" else "Not confirmed",
            TrackingService.status.current.forUser(uid).message, employee.optBoolean("canViewAllAttendance"), employee.optString("role") == "committee", preferredAttendanceSession,
            employeeUid = uid, sharingSnapshot = TrackingService.status.current, celebrateEventId = celebrateEventId)
        mountDashboard(model, replayHrTour)
    }
    private suspend fun refreshDashboard() {
        preferredAttendanceSession = dashboardScreen?.currentSessionId() ?: preferredAttendanceSession
        try { renderDashboard(legacyControls = true) }
        catch (cancelled: CancellationException) { throw cancelled }
        catch (error: Exception) { dashboardScreen?.invalidateCheckIn(); throw error }
    }
    private fun mountDashboard(model: EmployeeDashboardModel, replayHrTour: Boolean = false) {
        lastDashboardModel = model
        val screen = EmployeeDashboardScreen(this, model, EmployeeDashboardActions(
            onRefresh = { runAction { refreshDashboard() } },
            onEnroll = { runAction { enrollPasskey(); renderDashboard(legacyControls = true); showNotice("Biometrics ready.") } },
            onSubmit = { eventId, consent -> submitAttendance(eventId, consent) },
            onViewAttendance = { openEveryoneAttendance { runAction { renderDashboard(legacyControls = true) } } },
            onHrControls = { runAction { renderHrControls() } },
            onStartSharing = { showNotice("Location is checked only when marking attendance.") },
            onStopSharing = { stopDailySharing() },
            onMovementReport = { runAction { renderMovementReport() } },
            onSignOut = { signOutAccount() },
            onMaps = { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://maps.app.goo.gl/1t5uN5hefMxJEWKdA"))) },
            onCheckReadiness = { screen -> screen.showNotice("Location and office Wi-Fi are checked when you mark attendance.") },
            onReadinessVisibility = { _, _ -> }

        ))
        dashboardScreen = screen; viewerScreen = null
        val host = android.widget.FrameLayout(this)
        val content = AttendanceUi(this).column()
        host.addView(content, android.widget.FrameLayout.LayoutParams(-1, -1))
        content.addView(screen.root, LinearLayout.LayoutParams(-1, 0, 1f))
        val tour = GuidedTour(this, api, model.employeeUid, host, screen::tourAnchor, navigate = {},
            wifiRequired = { true }, hasReceipt = { model.receipts.isNotEmpty() }, canStart = { true },
            workday = false, role = if (model.isHr) "hr" else "employee")
        screen.guidedTour = tour
        content.addView(tour.dock, LinearLayout.LayoutParams(-1, -2))
        mountDesigned(host, screen::setBusy, screen::showMessage, screen::showNotice, onBack = {
            if (legacyAttendanceInProgress) requestExit() else runAction { renderDashboard() }
        })
        if (replayHrTour) host.post { tour.open(replay = true) }
    }
    private fun officeConnectionObserved(record: JSONObject): Boolean = record.optJSONObject("wifi")?.let {
        it.optString("ssid") == WifiRule.REQUIRED_SSID && it.optString("verification") in setOf("native-client-observation", "native-observation-and-request-ip")
    } == true
    private fun attendanceVenue(): VenueGate.Venue {
        val venue = session?.optJSONObject("venue")
        return VenueGate.Venue(venue?.optDouble("latitude",Double.NaN) ?: Double.NaN,
            venue?.optDouble("longitude",Double.NaN) ?: Double.NaN,
            venue?.optDouble("radiusMeters",Double.NaN) ?: Double.NaN,
            venue?.optDouble("maxAccuracyMeters",Double.NaN) ?: Double.NaN, venue?.opt("configured") == true)
    }
    private fun locationDecision(location: android.location.Location): VenueGate.Decision =
        VenueGate.evaluateAttendance(LocationAccess.fix(location), attendanceVenue())
    private class CheckInFailure(val feedback: AttendanceFailure): Exception(feedback.primary)
    private fun submitAttendance(eventId: String, consent: Boolean) {
        if (!consent) { showMessage("Confirm the attendance statement first."); return }
        if (!registeredPasskey || !biometricConfigured) { showMessage("Set up biometrics first."); return }
        val expectedUid=auth.currentUser?.uid ?: return
        val screen=dashboardScreen ?: return
        val submit: () -> Unit = { runAction {
            legacyAttendanceInProgress = true
            screen.clearVerification()
            var started=0L; var submitted=false
            var gpsDetail="Not checked"; var connectionDetail="Not checked"
            suspend fun transition() {
                if(started>0) kotlinx.coroutines.delay(AttendanceFeedback.remainingTransition(
                    android.os.SystemClock.elapsedRealtime()-started,android.animation.ValueAnimator.areAnimatorsEnabled()))
            }
            suspend fun captureLocation(): android.location.Location {
                return try {
                    LocationAccess.current(this@MainActivity) { VenueGate.evaluateAttendance(it, attendanceVenue()) }
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: Exception) {
                    val kind = if ((error as? OfficeLocationRejected)?.decision?.outside == true) AttendanceFailureKind.OUTSIDE
                        else AttendanceFailureKind.LOCATION_UNAVAILABLE
                    throw CheckInFailure(AttendanceFailure(kind, error.message ?: "Fresh precise location unavailable",
                        connectionDetail, "No check-in was submitted."))
                }
            }
            try {
                started=android.os.SystemClock.elapsedRealtime()
                screen.showVerifyingOffice()
                AttendanceWifi.startObserving(this@MainActivity)
                connectionDetail="Refreshing the current office connection…"
                val location = captureLocation()
                // A GPS lookup may take seconds. Read the connection afterwards,
                // rather than retaining an earlier failure from the phone prompt.
                val connection = try { Result.success(AttendanceWifi.awaitConnected(this@MainActivity)) }
                    catch (cancelled: CancellationException) { throw cancelled }
                    catch (error: Exception) { Result.failure(error) }
                connectionDetail=if(connection.isSuccess) "Connected to Shikshavertex_5G" else connection.exceptionOrNull()?.message ?: "Office connection unavailable"
                val decision=locationDecision(location); gpsDetail=decision.reason
                screen.updateGps(ReadinessSignal(if(decision.allowed) ReadinessState.READY else if(decision.outside) ReadinessState.FAILED else ReadinessState.UNKNOWN,decision.reason,location.time))
                screen.updateConnection(ReadinessSignal(if(connection.isSuccess) ReadinessState.READY else ReadinessState.FAILED,connectionDetail,System.currentTimeMillis()))
                if(!decision.allowed) throw CheckInFailure(AttendanceFailure(if(decision.outside) AttendanceFailureKind.OUTSIDE else AttendanceFailureKind.LOCATION_UNAVAILABLE,
                    gpsDetail,connectionDetail,"Move inside the office and obtain a fresh, accurate reading before retrying."))
                if(connection.isFailure) throw CheckInFailure(AttendanceFailure(AttendanceFailureKind.CONNECTION,gpsDetail,connectionDetail,"Connect this phone to Shikshavertex_5G in Android network settings, then retry."))
                check(auth.currentUser?.uid==expectedUid) { "Your account changed. Sign in and refresh attendance." }
                val proof = verifyPasskey(eventId)
                val fresh = captureLocation()
                val freshDecision = locationDecision(fresh)
                if (!freshDecision.allowed) throw CheckInFailure(AttendanceFailure(
                    if (freshDecision.outside) AttendanceFailureKind.OUTSIDE else AttendanceFailureKind.LOCATION_UNAVAILABLE,
                    freshDecision.reason, connectionDetail, "Move inside the office and retry."))
                val body = JSONObject().put("eventId", eventId).put("biometricProof", proof).put("location",LocationAccess.point(fresh))
                submitted=true
                val response = api.json("/attendance", "POST", body)
                val record = response.getJSONObject("attendance")
                check(AttendanceFeedback.receiptAccepted(response.opt("success")==true,record.optString("uid"),expectedUid,
                    record.optString("eventId"),eventId,record.optString("timestamp"))) { "The server receipt could not be confirmed. Refresh attendance." }
                savedReceipts["$expectedUid:$eventId"] = record
                preferredAttendanceSession = eventId
                transition()
                try { renderDashboard(if(response.opt("alreadyMarked")==false) eventId else "", legacyControls = true) }
                catch(cancelled: CancellationException) { throw cancelled }
                catch(_: Exception) { showRecordedReceipt(record,eventId,response.opt("alreadyMarked")==false) }
            } catch(cancelled: CancellationException) { throw cancelled }
            catch(error: Exception) {
                transition()
                if(dashboardScreen!==screen || auth.currentUser?.uid!=expectedUid) throw error
                screen.clearVerification(); restoreAfterPrompt=false
                if(error is CheckInFailure) screen.showAttendanceFailure(error.feedback)
                else if(started>0) {
                    val uncertain=AttendanceFeedback.serviceFailureKind(submitted,(error as? ApiException)?.status)==AttendanceFailureKind.UNCONFIRMED
                    screen.showAttendanceFailure(AttendanceFailure(if(uncertain) AttendanceFailureKind.UNCONFIRMED else AttendanceFailureKind.SERVICE,
                        gpsDetail,connectionDetail,if(uncertain) "The request may have reached the server. Refresh attendance before retrying; any original timestamp is preserved."
                        else friendlyError(error)))
                } else throw error // A cancelled phone prompt never claims an outside-office failure.
            } finally { legacyAttendanceInProgress = false }
        } }
        requestAttendanceLocation(submit)
    }
    private fun showRecordedReceipt(record: JSONObject, eventId: String, celebrate: Boolean = false) {
        check(record.optString("uid") == auth.currentUser?.uid) { "Refresh attendance to load your own receipt." }
        val model = lastDashboardModel
        if (model != null && model.employeeUid == record.optString("uid") && model.events.any { it.id == eventId }) {
            val receipt = DashboardReceipt(record.optString("timestamp"), record.optString("attendanceMode", "legacy"),
                phoneVerified = record.optJSONObject("verification")?.optString("method") == "passkey-user-verification",
                venueWifiObserved = officeConnectionObserved(record), venueLocationVerified = record.opt("locationVerified")==true,
                fullName = record.opt("fullName") as? String ?: "", signedInAt = record.opt("signedInAt") as? String ?: "")
            mountDashboard(model.copy(receipts = model.receipts + (eventId to receipt), preferredSessionId = eventId,
                refreshRequired = true, trackingStatus = TrackingService.status.current.message, sharingSnapshot = TrackingService.status.current,
                celebrateEventId = if(celebrate) eventId else ""))
            showNotice("Attendance recorded. Your original receipt is shown. Refresh attendance when connected to confirm the latest dashboard settings.")
            return
        }
        layout(); heading("Attendance recorded")
        val firstTime = runCatching { DateTimeFormatter.ofPattern("d MMM yyyy · h:mm:ss a 'IST'").withZone(Workday.zone).format(Instant.parse(record.optString("timestamp"))) }.getOrDefault("Original record time unavailable")
        text("Original check-in: $firstTime")
        text(if (record.optString("attendanceMode") == "setup") "Historical check-in · location not verified." else "Your original attendance record is preserved.")
        text("Your check-in succeeded. The dashboard could not refresh; retry when connected.")
        button("Refresh attendance") { runAction { renderDashboard() } }
    }
    private fun stopDailySharing(): Job? {
        val starting = sharingStartJob
        sharingStartJob = null; sharingStartToken = null
        starting?.cancel()
        if (pendingSharingPermission != null) { pendingPermissions = null; pendingSharingPermission = null }
        val token = TrackingService.stopOnPhone(this)
        return TrackingService.confirmServerStop(this, token, starting)
    }
    private fun attendanceMarkingInProgress() = legacyAttendanceInProgress || dailyScreen?.markingAttendance == true

    private fun requestExit(beforeFinish: () -> Unit = {}) {
        showExitConfirmation(this, attendanceMarkingInProgress()) {
            if (attendanceMarkingInProgress()) requestExit(beforeFinish)
            else {
                beforeFinish()
                finish()
            }
        }
    }

    private fun signOutAccount() {
        if (busy) return
        AlertDialog.Builder(this)
            .setMessage("Do you want to log out? You'll need to log in again.")
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Log out") { _, _ -> runAction {
                if (TrackingService.status.current.collecting) stopDailySharing()?.join()
                WorkdayReminder.cancel(this)
                // Stop HR message notifications for this account on this phone (best effort, short wait).
                kotlinx.coroutines.withTimeoutOrNull(5000) { runCatching { HrPush.unregister(this@MainActivity, api) } }
                auth.currentUser?.uid?.let { SecureWorkdayStore(this).put("pending-$it", null); PendingWorkdaySync.cancel(this, it) }
                auth.signOut(); session = null; dailyScreen = null; approvalPhoto = null; savedReceipts.clear()
                lastDashboardModel = null; preferredAttendanceSession = ""; renderLogin()
            } }.show()
    }
    private suspend fun renderHrControls() {
        if (!appAvailable || session?.optJSONObject("user")?.optString("role") != "committee") return
        val events = api.array("/events")
        val requests = api.array("/registration-requests")
        val employees = api.array("/employees")
        val loadedDay = Workday.date()
        val dailyEvents = (0 until events.length()).map { events.getJSONObject(it) }.filter { it.optString("date") == loadedDay && it.optString("title") == "Daily employee attendance" }
        check(dailyEvents.size <= 1) { "Multiple daily attendance sessions need review in the web portal before changing today's attendance." }
        val daily = dailyEvents.firstOrNull()
        val desiredOpen = HrProfileMatch.desiredSessionState(daily?.opt("checkInOpen") == true)
        val back: () -> Unit = { runAction { renderDashboard(legacyControls = true) } }
        lateinit var screen: HrControlsScreen
        screen = HrControlsScreen(this, daily?.opt("checkInOpen") == true, requests, employees, HrActions(
            onToggleSession = { runAction {
                if (Workday.date() != loadedDay) {
                    screen.markUnavailable(); renderHrControls()
                    showMessage("The attendance day changed. Review today's session before changing it.")
                } else saveHrChange(screen, if (desiredOpen) "Today's attendance is open." else "Today's attendance is closed. Existing records are preserved.") {
                    val latest = api.array("/events")
                    val matching = (0 until latest.length()).map { latest.getJSONObject(it) }.filter { it.optString("date") == loadedDay && it.optString("title") == "Daily employee attendance" }
                    check(matching.size <= 1) { "Multiple daily sessions need review. Refresh HR controls." }
                    val existing = matching.firstOrNull()
                    check(daily == null || existing?.optString("id") == daily.optString("id")) { "The daily session changed. Refresh HR controls before changing it." }
                    check(Workday.date() == loadedDay) { "The attendance day changed. Refresh HR controls." }
                    val event = existing ?: api.json("/events", "POST", JSONObject().put("title", "Daily employee attendance").put("date", loadedDay).put("isMandatory", true))
                    check(Workday.date() == loadedDay) { "The attendance day changed. Refresh HR controls." }
                    // Apply the action the administrator saw, even if another admin already applied it.
                    if (event.opt("checkInOpen") != desiredOpen)
                        api.json("/events/${event.getString("id")}", "PATCH", JSONObject().put("checkInOpen", desiredOpen))
                }
            } },
            onApprove = { requestId, employeeId -> runAction { saveHrChange(screen, "Employee approved. They can refresh their approval status.") {
                api.json("/registration-requests/$requestId/approve", "POST", JSONObject().put("employeeId", employeeId))
            } } },
            onReject = { requestId, reason -> runAction { saveHrChange(screen, "Request rejected. No employee access was granted.") {
                api.json("/registration-requests/$requestId/reject", "POST", JSONObject().put("reason", reason))
            } } },
            onRefresh = { runAction {
                try { renderHrControls() }
                catch (cancelled: CancellationException) { throw cancelled }
                catch (error: Exception) { screen.markUnavailable(); throw error }
            } },
            onBack = back, onViewAttendance = { openEveryoneAttendance { runAction { renderHrControls() } } }
        ))
        dashboardScreen = null; viewerScreen = null
        mountDesigned(screen.root, screen::setBusy, screen::showMessage, screen::showNotice, onBack = back)
    }
    private suspend fun saveHrChange(screen: HrControlsScreen, savedMessage: String, write: suspend () -> Unit) {
        try { write() }
        catch (cancelled: CancellationException) { throw cancelled }
        catch (error: Exception) {
            screen.markUnavailable()
            throw IllegalStateException("The change could not be confirmed. Refresh HR controls before trying again. ${friendlyError(error)}", error)
        }
        screen.markUnavailable()
        try { renderHrControls(); showNotice(savedMessage) }
        catch (cancelled: CancellationException) { throw cancelled }
        catch (_: Exception) { showNotice("$savedMessage The change succeeded, but current HR data could not refresh. Use Refresh HR controls to continue.") }
    }
    private fun saveExcel(download: ApiClient.ExcelDownload) {
        if (pendingExcel != null) { download.file.delete(); return }
        pendingExcel = download
        try { hrExcel.launch(download.filename) }
        catch (error: Exception) { pendingExcel = null; download.file.delete(); throw error }
    }

    private fun openEveryoneAttendance(onBack: () -> Unit) {
        if (busy || session?.optJSONObject("user")?.let(::canOpenLiveAttendance) != true) return
        val history = AttendanceHistory(api, cacheDir)
        val screen = AttendanceHistoryScreen(this, history, onBack,
            onDailyReport = { date -> runAction { renderAttendanceReport(date, onBack = { openEveryoneAttendance(onBack) }) } },
            onDownload = { runAction { saveExcel(history.excel()) } })
        dashboardScreen = null; viewerScreen = null; dailyScreen = null
        mountDesigned(screen.root, screen::setBusy, screen::showMessage)
    }

    private suspend fun renderAttendanceReport(date: String = Workday.date(), eventId: String = "", onBack: (() -> Unit)? = null) {
        val filters = viewerScreen?.currentFilters() ?: ViewerFilters()
        val report = api.json("/attendance-report?date=${Uri.encode(date)}${if (eventId.isNotBlank()) "&eventId=${Uri.encode(eventId)}" else ""}")
        ViewerReportValidator.validate(report, date, eventId)
        if (!appAvailable) return
        val back = onBack ?: { if (session?.optJSONObject("user")?.optString("role") == "attendance-viewer") finish() else runAction { renderDashboard() } }
        val screen = AttendanceViewerScreen(this, report, date, eventId, AttendanceViewerActions(
            onLoad = { day, event -> runAction { renderAttendanceReport(day, event, onBack) } },
            onBack = back,
            onSignOut = { signOutAccount() }
        ), filters)
        viewerScreen = screen; dashboardScreen = null
        mountDesigned(screen.root, screen::setBusy, screen::showMessage, screen::showNotice, onBack = back)
    }
    private suspend fun enrollPasskey() {
        if (!appAvailable) return
        val options = api.json("/biometrics/registration/options", "POST", JSONObject())
        restoreAfterPrompt = dashboardScreen != null
        ceremonyInProgress = true
        val response = try {
            CredentialManager.create(this).createCredential(this,
                CreatePublicKeyCredentialRequest(options.getJSONObject("options").toString())) as? CreatePublicKeyCredentialResponse
                ?: throw IllegalStateException("The phone did not return a biometric setup response.")
        } catch (error: Exception) { ceremonyInProgress = false; throw error }
        try { awaitVenueAfterSystemPrompt() } finally { ceremonyInProgress = false }
        api.json("/biometrics/registration/verify", "POST", JSONObject().put("challengeId", options.getString("challengeId")).put("response", JSONObject(response.registrationResponseJson)))
    }
    private suspend fun verifyPasskey(eventId: String): String =
        verifyAttendanceBiometrics {
            api.json("/biometrics/authentication/options", "POST", JSONObject().put("eventId", eventId))
        }

    private suspend fun verifyAttendanceBiometrics(options: suspend () -> JSONObject): String {
        val challenge = try { options() }
        catch (error: ApiException) {
            if (!error.requiresBiometricSetup()) throw error
            enrollPasskey()
            options()
        }
        return completePasskey(challenge)
    }

    private suspend fun completePasskey(options: JSONObject): String {
        confirmAttendanceFingerprint(this)
        restoreAfterPrompt = dashboardScreen != null
        ceremonyInProgress = true
        val result = try {
            CredentialManager.create(this).getCredential(this,
                GetCredentialRequest(listOf(GetPublicKeyCredentialOption(options.getJSONObject("options").toString()))))
        } catch (error: Exception) { ceremonyInProgress = false; throw error }
        try { awaitVenueAfterSystemPrompt() } finally { ceremonyInProgress = false }
        val credential = result.credential as? PublicKeyCredential ?: throw IllegalStateException("Biometric verification is required.")
        val verified = api.json("/biometrics/authentication/verify", "POST", JSONObject().put("challengeId", options.getString("challengeId")).put("response", JSONObject(credential.authenticationResponseJson)))
        return verified.getString("proof")
    }
    private suspend fun awaitVenueAfterSystemPrompt() {
        // Returning from the system prompt never requires an app-unlock location.
        kotlinx.coroutines.withTimeout(30000) {
            while (!lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED)) kotlinx.coroutines.delay(100)
        }
    }
    private fun requestAttendanceLocation(action: () -> Unit) {
        if (LocationAccess.precisePermission(this)) { action(); return }
        AlertDialog.Builder(this)
            .setTitle("Allow precise location for attendance")
            .setMessage("${getString(R.string.app_name)} uses your precise location when you mark attendance to check whether you’re at the office.")
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Continue") { _, _ ->
                pendingSharingPermission = null
                pendingPermissions = action
                permissionRequest.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
            }.show()
    }
    private suspend fun renderMovementReport(date: String = Workday.date()) {
        val uid = auth.currentUser?.uid ?: error("Sign in before opening movement history.")
        val report = api.json("/tracking/report?date=${Uri.encode(date)}")
        check(auth.currentUser?.uid == uid) { "Your account changed. Reload your movement report." }
        MovementReportValidator.validate(report, date, uid)
        if (!appAvailable) return
        val employee = session?.optJSONObject("user")
        val back: () -> Unit = { runAction { renderDashboard(legacyControls = true) } }
        val screen = MovementReportScreen(this, report, MovementReportActions(
            onBack = back,
            onRefresh = { runAction { renderMovementReport(date) } },
            onOpenMap = { url -> startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) }
        ), employee?.optString("fullName").orEmpty(), employee?.optString("email").orEmpty())
        dashboardScreen = null; viewerScreen = null
        mountDesigned(screen.root, screen::setBusy, screen::showMessage, screen::showNotice, onBack = back)
    }
}
