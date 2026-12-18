package `in`.shikshavertex.attendance

import android.content.Context
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.text.Editable
import android.text.TextWatcher
import android.view.View
import android.view.accessibility.AccessibilityEvent
import android.widget.AdapterView
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.CheckBox
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.TextView
import androidx.core.view.doOnLayout
import java.time.Instant
import java.time.LocalDate
import java.time.format.DateTimeFormatter

data class DashboardSession(val id: String, val title: String, val date: String, val checkInOpen: Boolean = true)
data class DashboardReceipt(
    val timestamp: String,
    val mode: String,
    val alreadyMarked: Boolean = false,
    val phoneVerified: Boolean = false,
    val venueWifiObserved: Boolean = false,
    val venueLocationVerified: Boolean = false,
    val departureTime: String = "",
    val halfDayLeave: String = "",
    val fullName: String = "",
    val signedInAt: String = "",
)

data class EmployeeDashboardModel(
    val employeeName: String,
    val email: String,
    val department: String,
    val team: String,
    val venue: String,
    val onsite: Boolean,
    val passkeyRegistered: Boolean,
    val passkeyConfigured: Boolean,
    val events: List<DashboardSession>,
    val receipts: Map<String, DashboardReceipt>,
    val gpsStatus: String,
    val wifiStatus: String,
    val trackingStatus: String,
    val canViewAll: Boolean,
    val isHr: Boolean,
    val preferredSessionId: String = "",
    val loadedDate: String = Workday.date(),
    val refreshRequired: Boolean = false,
    val employeeUid: String = "",
    val sharingSnapshot: SharingSnapshot = SharingSnapshot(),
    val celebrateEventId: String = "",
)

data class EmployeeDashboardActions(
    val onRefresh: () -> Unit,
    val onEnroll: () -> Unit,
    val onSubmit: (eventId: String, consent: Boolean) -> Unit,
    val onViewAttendance: () -> Unit,
    val onHrControls: () -> Unit,
    val onStartSharing: (consent: Boolean) -> Unit,
    val onStopSharing: () -> Unit,
    val onMovementReport: () -> Unit,
    val onSignOut: () -> Unit,
    val onMaps: () -> Unit,
    val onCheckReadiness: (EmployeeDashboardScreen) -> Unit,
    val onReadinessVisibility: (EmployeeDashboardScreen, Boolean) -> Unit,
)

/** Presentation only: successful attendance and prerequisite states come from the supplied model. */
class EmployeeDashboardScreen(
    private val context: Context,
    private val model: EmployeeDashboardModel,
    private val actions: EmployeeDashboardActions,
) {
    private val ui = AttendanceUi(context)
    private var busy = false
    private val tourAnchors = mutableMapOf<String, View>()
    internal var guidedTour: GuidedTour? = null
    internal fun tourAnchor(id: String) = tourAnchors[id]
    private var refreshRequired = model.refreshRequired
    private var receiptFocused = false
    private val enabled = mutableListOf<Pair<View, () -> Boolean>>()
    private val body = ui.canvas()
    private val sticky = ui.column()
    private val message = ui.text("", 14f, AttendanceUi.RED)
    private val dataNotice = ui.text(context.getString(R.string.dashboard_refresh_needed), 12f, AttendanceUi.AMBER).apply {
        background = ui.rounded(AttendanceUi.WARNING_BG, AttendanceUi.WARNING_BG)
        setPadding(ui.dp(12), ui.dp(10), ui.dp(12), ui.dp(10)); visibility = View.GONE
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
    }
    private lateinit var sessions: Spinner
    private lateinit var statement: CheckBox
    private lateinit var submit: Button
    private lateinit var submitHelp: TextView
    private lateinit var receiptContainer: LinearLayout
    private lateinit var checkInControls: LinearLayout
    private var selectedSessionId: String? = null
    private var renderedReceipt: String? = null
    private var verifying = false
    private var failure: AttendanceFailure? = null
    var readinessEnabled = false
        private set
    private var gpsSignal = ReadinessSignal()
    private var connectionSignal = ReadinessSignal()
    private lateinit var gpsPill: TextView
    private lateinit var connectionPill: TextView
    private lateinit var readinessButton: Button
    private lateinit var feedback: AttendanceFeedbackPanel
    val employeeUid get() = model.employeeUid


    val root: View = ui.column().apply {
        background = AttendanceUi.backdrop()
        fitsSystemWindows = true
        addView(ScrollView(context).apply {
            isFillViewport = true
            clipToPadding = false
            addView(body)
        }, LinearLayout.LayoutParams(-1, 0, 1f))
        addView(sticky, LinearLayout.LayoutParams(-1, -2))
    }

    init {
        buildHeader()
        buildSnapshot()
        buildIdentity()
        buildMode()
        body.addView(dataNotice)
        ui.space(body, 8)
        message.accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        message.visibility = View.GONE
        body.addView(message)
        buildCheckIn()
        actionButton(body, "Sign out", action = actions.onSignOut)
        ui.space(body, 16)
        buildStickyAction()
        updateSelection()
        // Re-evaluate at an India-date rollover while the dashboard remains visible.
        root.addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
            private var date = Workday.date()
            private val tick = object : Runnable {
                override fun run() {
                    guidedTour?.tick()
                    renderReadiness()
                    val today = Workday.date()
                    if (today != date) { date = today; statement.isChecked = false; updateSelection() }
                    root.postDelayed(this, 1000)
                }
            }
            override fun onViewAttachedToWindow(view: View) { updateSelection(); root.post(tick); actions.onReadinessVisibility(this@EmployeeDashboardScreen, true) }
            override fun onViewDetachedFromWindow(view: View) { root.removeCallbacks(tick); actions.onReadinessVisibility(this@EmployeeDashboardScreen, false) }
        })
    }

    private fun actionButton(parent: LinearLayout, label: String, primary: Boolean = false,
                             available: () -> Boolean = { true }, action: () -> Unit): Button {
        val button = ui.button(parent, label, primary) {
            if (!busy && available()) { guidedTour?.interrupt(); action() }
        }
        enabled.add(button to available)
        return button
    }

    private fun buildHeader() {
        body.addView(ui.brandHeader(if (model.isHr) "HR & employee workspace" else "Your employee workspace"))
        ui.space(body, 20)
        val narrow = context.resources.configuration.screenWidthDp < 360 || context.resources.configuration.fontScale >= 1.3f
        val titleRow = if (narrow) ui.column() else ui.row()
        val title = ui.column()
        ui.section(title, "My attendance", "${LocalDate.parse(model.loadedDate).format(DateTimeFormatter.ofPattern("EEEE, d MMMM"))} · India time")
        titleRow.addView(title, if (narrow) LinearLayout.LayoutParams(-1, -2) else LinearLayout.LayoutParams(0, -2, 1f))
        actionButton(titleRow, "Refresh", action = actions.onRefresh).apply {
            contentDescription = "Refresh attendance"
            layoutParams = LinearLayout.LayoutParams(if (narrow) -1 else -2, -2).apply { topMargin = ui.dp(8) }
        }
        body.addView(titleRow)
        ui.space(body, 14)
        if (model.canViewAll || model.isHr) {
            val navigation = if (narrow) ui.column() else ui.row()
            body.addView(navigation)
            if (model.canViewAll) actionButton(navigation, "All attendance", action = actions.onViewAttendance).apply {
                tourAnchors["reports"] = this
                contentDescription = "View all employees' attendance"
                layoutParams = if (narrow) LinearLayout.LayoutParams(-1, -2) else LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = ui.dp(6) }
            }
            if (model.isHr) actionButton(navigation, "HR controls", action = actions.onHrControls).apply {
                tourAnchors["approvals"] = this
                layoutParams = if (narrow) LinearLayout.LayoutParams(-1, -2) else LinearLayout.LayoutParams(0, -2, 1f)
            }
            ui.space(body, 14)
        }
    }

    private fun buildSnapshot() {
        val metrics = if (context.resources.configuration.fontScale >= 1.3f) ui.column() else ui.row()
        body.addView(metrics)
        val values = listOf(
            "Saved check-ins" to model.receipts.size,
            "Open sessions" to model.events.count { it.date == model.loadedDate && it.checkInOpen },
        )
        values.forEachIndexed { index, (label, value) ->
            val card = ui.card(metrics)
            card.addView(ui.text(label, 12f, AttendanceUi.MUTED, true))
            card.addView(ui.text(value.toString(), 28f, if (index == 0) AttendanceUi.GREEN else AttendanceUi.HEADING, true))
            card.addView(ui.text("Latest loaded records", 11f, AttendanceUi.MUTED))
            if (metrics.orientation == LinearLayout.HORIZONTAL) {
                card.layoutParams = LinearLayout.LayoutParams(0, -2, 1f).apply {
                    marginEnd = if (index == 0) ui.dp(10) else 0
                    bottomMargin = ui.dp(16)
                }
            }
        }
    }

    private fun buildIdentity() {
        val card = ui.card(body)
        val identity = ui.row()
        val initials = model.employeeName.ifBlank { model.email.substringBefore('@').replace('_', ' ') }
            .split(Regex("\\s+")).filter(String::isNotBlank).take(2).joinToString("") { it.first().uppercase() }
        identity.addView(ui.text(initials, 18f, Color.WHITE, true).apply {
            gravity = android.view.Gravity.CENTER
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(AttendanceUi.ACCENT) }
        }, LinearLayout.LayoutParams(ui.dp(48), ui.dp(48)).apply { marginEnd = ui.dp(12) })
        val details = ui.column()
        details.addView(ui.text(model.employeeName.ifBlank { "Your employee profile" }, 20f, AttendanceUi.INK, true))
        details.addView(ui.text(model.email, 13f, AttendanceUi.MUTED))
        identity.addView(details, LinearLayout.LayoutParams(0, -2, 1f))
        card.addView(identity)
        tourAnchors["profile"] = identity
        ui.space(card, 12)
        ui.chip(card, "Verified work email", Tone.SUCCESS)
        if (model.department.isNotBlank() || model.team.isNotBlank()) {
            ui.chip(card, listOf(model.department, model.team).filter(String::isNotBlank).joinToString(" · "), Tone.NEUTRAL)
        }
        ui.space(card, 10)
        card.addView(ui.text("ATTENDANCE VENUE", 11f, AttendanceUi.MUTED, true))
        card.addView(ui.text(model.venue, 13f))
        actionButton(card, "View venue on Maps", action = actions.onMaps)
        actionButton(card, "Replay tour") { guidedTour?.open(replay = true) }
    }

    private fun buildMode() {
        val card = ui.card(body)
        ui.section(card, "Office readiness", "Live status now. Your saved attendance receipt is shown separately.")
        gpsPill = ui.chip(card, "Venue GPS · Not checked", Tone.WARNING)
        connectionPill = ui.chip(card, "Office connection · Not checked", Tone.WARNING)
        card.addView(ui.text("With precise location allowed, readiness refreshes while this dashboard is visible. It does not save attendance or start daily location sharing.", 13f, AttendanceUi.MUTED))
        card.addView(ui.text("A later connection change or an unavailable reading does not cancel attendance already saved. Check your attendance receipt or history for confirmation.", 12f, AttendanceUi.MUTED))
        readinessButton = actionButton(card, "Check office readiness") { actions.onCheckReadiness(this) }
        ui.disclosure(card, "How office checks work", "Readiness observations stay on this phone. Attendance obtains fresh position and office connection checks when you submit. GPS checks building proximity, not a floor. Daily location sharing requires its own consent and can be stopped separately.")
    }
    fun enableReadiness() {
        if (!readinessEnabled || gpsSignal.detail.startsWith("Paused")) {
            gpsSignal = ReadinessSignal(ReadinessState.CHECKING, "Checking precise location…")
            connectionSignal = ReadinessSignal(ReadinessState.CHECKING, "Checking current office connection…")
        }
        readinessEnabled = true
        readinessButton.text = "Refresh office readiness"
        renderReadiness()
    }
    fun requireLocationPermission() {
        readinessEnabled = false
        gpsSignal = ReadinessSignal(detail = "Precise location permission needed")
        connectionSignal = ReadinessSignal(detail = "Allow precise location to confirm the office connection")
        readinessButton.text = "Allow precise location & check"
        renderReadiness()
    }
    fun resetReadiness() {
        gpsSignal = ReadinessSignal(detail = "Paused; rechecking when the dashboard is active")
        connectionSignal = ReadinessSignal(detail = "Paused; rechecking when the dashboard is active")
        renderReadiness()
    }
    fun checkingGps() {
        gpsSignal = gpsSignal.fresh(System.currentTimeMillis())
        if(gpsSignal.state==ReadinessState.UNKNOWN) gpsSignal=ReadinessSignal(ReadinessState.CHECKING,"Checking precise location…")
        renderReadiness()
    }
    fun updateGps(signal: ReadinessSignal) { gpsSignal = signal; renderReadiness() }
    fun updateConnection(signal: ReadinessSignal) { connectionSignal = signal; renderReadiness() }
    private fun renderReadiness() {
        if (!::gpsPill.isInitialized) return
        val now = System.currentTimeMillis()
        gpsSignal = gpsSignal.fresh(now); connectionSignal = connectionSignal.fresh(now,5000)
        fun show(view: TextView, signal: ReadinessSignal, ready: String, pending: String) {
            view.text = if(signal.state==ReadinessState.READY) ready else "$pending · ${signal.detail}"
            val color = when(signal.state) { ReadinessState.READY -> AttendanceUi.GREEN; ReadinessState.FAILED -> AttendanceUi.RED; else -> AttendanceUi.AMBER }
            view.setTextColor(color)
            view.background = ui.rounded(when(signal.state) { ReadinessState.READY -> AttendanceUi.SUCCESS_BG; ReadinessState.FAILED -> AttendanceUi.DANGER_BG; else -> AttendanceUi.WARNING_BG },Color.TRANSPARENT,8)
        }
        show(gpsPill,gpsSignal,"Venue GPS Ready","Venue GPS")
        show(connectionPill,connectionSignal,"Connected to Shikshavertex_5G","Office connection")
    }
    fun showVerifyingOffice() {
        verifying = true; feedback.verifying(); updateSelection()
        if(android.animation.ValueAnimator.areAnimatorsEnabled()) {
            submit.animate().cancel(); submit.alpha=.55f; submit.animate().alpha(1f).setDuration(200).start()
            feedback.root.alpha=0f; feedback.root.animate().alpha(1f).setDuration(180).start()
        }
        feedback.root.doOnLayout { it.requestRectangleOnScreen(android.graphics.Rect(0,0,it.width,it.height),true) }
    }
    fun showAttendanceFailure(value: AttendanceFailure) {
        verifying = false; failure = value
        if(value.kind==AttendanceFailureKind.UNCONFIRMED) refreshRequired = true
        feedback.failure(value); updateSelection()
        feedback.root.doOnLayout { it.requestRectangleOnScreen(android.graphics.Rect(0,0,it.width,it.height),true) }
    }
    fun clearVerification() { verifying = false; submit.animate().cancel(); submit.alpha=1f; feedback.root.animate().cancel(); feedback.root.alpha=1f; feedback.clear(); updateSelection() }

    private fun step(parent: LinearLayout, number: String, title: String, body: String = ""): LinearLayout {
        ui.space(parent, 16)
        val line = ui.row()
        line.addView(ui.text(number, 12f, AttendanceUi.ACCENT, true).apply {
            gravity = android.view.Gravity.CENTER
            background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(AttendanceUi.SURFACE) }
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }, LinearLayout.LayoutParams(ui.dp(28), ui.dp(28)).apply { marginEnd = ui.dp(10) })
        line.addView(ui.text(title, 15f, AttendanceUi.INK, true), LinearLayout.LayoutParams(0, -2, 1f))
        parent.addView(line)
        val content = ui.column().apply { setPadding(ui.dp(38), ui.dp(4), 0, 0) }
        if (body.isNotBlank()) content.addView(ui.text(body, 13f, AttendanceUi.MUTED))
        parent.addView(content)
        return content
    }

    private fun buildCheckIn() {
        val card = ui.card(body)
        ui.section(card, "Your check-in", "Four simple steps. One original attendance record.")
        val passkey = step(card, "1", "Phone biometrics")
        when {
            !model.passkeyConfigured -> ui.banner(passkey, "Verification setup needed", "HR must finish the attendance service’s biometric configuration before you can check in.", Tone.DANGER)
            model.passkeyRegistered -> ui.chip(passkey, "Biometrics ready", Tone.SUCCESS)
            else -> {
                passkey.addView(ui.text("Enroll your phone once before marking attendance.", 13f, AttendanceUi.MUTED))
                actionButton(passkey, "Set up biometrics", action = actions.onEnroll)
            }
        }
        val sessionStep = step(card, "2", "Today’s session")
        sessions = Spinner(context).apply {
            contentDescription = "Today’s attendance session"
            minimumHeight = ui.dp(52)
            adapter = ArrayAdapter(context, android.R.layout.simple_spinner_dropdown_item,
                listOf("Choose today’s session") + model.events.map { if (it.checkInOpen) it.title else context.getString(R.string.dashboard_closed_session, it.title) })
        }
        enabled.add(sessions to { model.events.isNotEmpty() })
        sessionStep.addView(sessions, LinearLayout.LayoutParams(-1, -2))
        if (model.events.isEmpty()) ui.banner(sessionStep, "No open attendance session", "Waiting for HR to open today’s attendance. Use Refresh attendance after HR opens it.", Tone.NEUTRAL)
        feedback = AttendanceFeedbackPanel(context, card) {
            if(!busy) {
                if(failure?.kind==AttendanceFailureKind.UNCONFIRMED) actions.onRefresh()
                else if(canSubmit()) selectedSession()?.let { actions.onSubmit(it.id, statement.isChecked) }
                else showMessage("Refresh attendance and confirm the attendance statement before retrying.")
            }
        }
        receiptContainer = ui.column()
        tourAnchors["history"] = receiptContainer
        card.addView(receiptContainer)
        checkInControls = ui.column()
        card.addView(checkInControls)
        val consent = step(checkInControls, "3", "Attendance statement")
        statement = CheckBox(context).apply {
            text = "I agree to save my location, accuracy and time for this check-in."
            textSize = 13f
            setTextColor(AttendanceUi.INK)
            minHeight = ui.dp(48)
            setOnCheckedChangeListener { _, _ -> updateSelection() }
        }
        enabled.add(statement to { true })
        consent.addView(statement, LinearLayout.LayoutParams(-1, -2))
        step(checkInControls, "4", "Verify Phone & Mark Attendance", "Use the attendance button below to finish securely.")
        ui.space(card, 12)
        card.addView(ui.text("Verified via Android fingerprint, face or device PIN. Shikshavertex never collects or stores your biometric templates.", 12f, AttendanceUi.MUTED))
        sessions.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onItemSelected(parent: AdapterView<*>?, view: View?, position: Int, id: Long) { updateSelection() }
            override fun onNothingSelected(parent: AdapterView<*>?) { updateSelection() }
        }
        val preferred = model.events.indexOfFirst { it.id == model.preferredSessionId }
        if (preferred >= 0) sessions.setSelection(preferred + 1)
        else if (model.events.size == 1) sessions.setSelection(1)
    }

    private fun buildStickyAction() {
        sticky.background = ui.rounded(AttendanceUi.SURFACE_SOLID, AttendanceUi.BORDER, 0)
        sticky.elevation = ui.dp(7).toFloat()
        sticky.setPadding(ui.dp(20), ui.dp(10), ui.dp(20), ui.dp(12))
        submitHelp = ui.text("", 12f, AttendanceUi.MUTED)
        submitHelp.accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        sticky.addView(submitHelp)
        submit = actionButton(sticky, "Verify Phone & Mark Attendance", primary = true, available = { canSubmit() }) {
            selectedSession()?.let { actions.onSubmit(it.id, statement.isChecked) }
        }
        tourAnchors["check-in"] = submit
    }

    private fun selectedSession(): DashboardSession? = if (::sessions.isInitialized) model.events.getOrNull(sessions.selectedItemPosition - 1) else null
    private fun gate() = EmployeePresentation.checkInGate(model, selectedSession()?.id,
        ::statement.isInitialized && statement.isChecked, refreshRequired)
    private fun canSubmit() = gate() == CheckInGate.READY
    fun currentSessionId(): String? = selectedSession()?.id
    fun invalidateCheckIn() { refreshRequired = true; statement.isChecked = false; updateSelection() }

    private fun updateSelection() {
        if (!::submit.isInitialized || !::statement.isInitialized) return
        val selected = selectedSession()
        if (selected?.id != selectedSessionId) {
            selectedSessionId = selected?.id
            statement.isChecked = false
            failure = null; verifying = false; if(::feedback.isInitialized) feedback.clear()
        }
        val receipt = selected?.let { model.receipts[it.id] }
        dataNotice.visibility = if (refreshRequired || model.loadedDate != Workday.date()) View.VISIBLE else View.GONE

        checkInControls.visibility = if (receipt == null) View.VISIBLE else View.GONE
        receiptContainer.visibility = if (receipt == null) View.GONE else View.VISIBLE
        val receiptKey = receipt?.let { "${selected?.id}:${it.timestamp}:${it.departureTime}:${it.halfDayLeave}" }
        if (receipt != null && receiptKey != renderedReceipt) {
            renderedReceipt = receiptKey
            receiptContainer.removeAllViews(); verifying = false; feedback.clear()
            val saved = AttendanceFeedbackPanel(context,receiptContainer) {}
            val celebrate = selected?.id == model.celebrateEventId
            saved.root.post { if(saved.root.isAttachedToWindow) saved.receipt(receipt,celebrate) }
            // After the circle-and-tick animation (~0.8 s) plus 2 s, the update card may appear.
            if (celebrate) saved.root.postDelayed({ if (saved.root.isAttachedToWindow) (context as? MainActivity)?.onAttendanceCelebrated() }, 2800)
            saved.root.visibility = View.VISIBLE
            if (!receiptFocused && selected?.id == model.preferredSessionId) {
                receiptFocused = true
                receiptContainer.doOnLayout { it.requestRectangleOnScreen(android.graphics.Rect(0,0,it.width,it.height),true) }
            }
        } else if(receipt == null && renderedReceipt != null) {
            renderedReceipt = null; receiptContainer.removeAllViews()
        }
        submit.text = when {
            busy && verifying -> "Verifying Office Location…"
            busy -> "Verify your phone…"
            receipt != null -> "Attendance already recorded"
            else -> "Verify Phone & Mark Attendance"
        }
        submitHelp.setText(when (gate()) {
            CheckInGate.RECORDED -> R.string.dashboard_record_preserved
            CheckInGate.REFRESH_REQUIRED -> R.string.dashboard_refresh_needed
            CheckInGate.NO_SESSIONS -> R.string.dashboard_waiting
            CheckInGate.PASSKEY_SETUP -> R.string.dashboard_passkey_setup
            CheckInGate.PASSKEY_ENROLLMENT -> R.string.dashboard_passkey_enroll
            CheckInGate.NO_SELECTION -> R.string.dashboard_choose_session
            CheckInGate.SESSION_CLOSED -> R.string.dashboard_session_closed
            CheckInGate.STATEMENT_REQUIRED -> R.string.dashboard_statement
            CheckInGate.READY -> if (model.onsite) R.string.dashboard_ready_onsite else R.string.dashboard_ready_setup
        })
        applyEnabled()
    }

    private fun applyEnabled() { enabled.forEach { (view, available) -> view.isEnabled = !busy && available() } }

    fun setBusy(value: Boolean) { busy = value; updateSelection(); feedback.setBusy(value) }
    fun showMessage(value: String) {
        message.setTextColor(AttendanceUi.RED)
        message.text = value
        message.visibility = if (value.isBlank()) View.GONE else View.VISIBLE
        if (value.isNotBlank()) {
            message.sendAccessibilityEvent(AccessibilityEvent.TYPE_ANNOUNCEMENT)
            message.doOnLayout { it.requestRectangleOnScreen(android.graphics.Rect(0, 0, it.width, it.height), true) }
        }
    }
    fun showNotice(value: String) {
        message.setTextColor(AttendanceUi.GREEN); message.text = value
        message.visibility = if (value.isBlank()) View.GONE else View.VISIBLE
        if (value.isNotBlank()) message.doOnLayout { it.requestRectangleOnScreen(android.graphics.Rect(0, 0, it.width, it.height), true) }
    }
}
