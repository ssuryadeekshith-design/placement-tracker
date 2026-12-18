package `in`.shikshavertex.attendance

import android.app.AlertDialog
import android.content.Intent
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.media.AudioManager
import android.media.ToneGenerator
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Base64
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.credentials.exceptions.CreateCredentialCancellationException
import androidx.credentials.exceptions.CreateCredentialNoCreateOptionException
import androidx.lifecycle.lifecycleScope
import com.google.firebase.FirebaseNetworkException
import com.google.firebase.auth.FirebaseAuth
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.time.Instant
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.UUID

internal fun ApiException.requiresBiometricSetup(): Boolean = status == 409 &&
    (code == "PASSKEY_REQUIRED" || (code == null && message == "Set up phone verification in this browser or app first."))

internal enum class PasskeySetupState {
    CHECKING, NEEDED, READY, RETRY, UNAVAILABLE;

    companion object {
        fun confirmed(configured: Boolean?, registered: Boolean?) = when {
            configured == false -> UNAVAILABLE
            configured != true || registered == null -> RETRY
            registered -> READY
            else -> NEEDED
        }
    }
}

class DailyAttendanceScreen(
    private val activity: MainActivity,
    private val api: ApiClient,
    private val employee: JSONObject,
    initial: JSONObject,
    private val requestLocation: (() -> Unit) -> Unit,
    private val choosePhoto: (Boolean, (String?) -> Unit) -> Unit,
    private val export: (String, List<List<String>>, Boolean) -> Unit,
    private val onSignOut: () -> Unit,
    private val onExit: (() -> Unit) -> Unit,
    private val onHrControl: ((Boolean) -> Unit)?,
    private val verifyCheckIn: suspend (JSONObject, android.net.Network?) -> String,
    private val setUpPasskey: suspend () -> Unit,
    private val legacy: LegacyDailyAttendance?,
    initialPhoneIssue: String?,
) {
    private val scope = activity.lifecycleScope
    private val ui = AttendanceUi(activity)
    private val store = SecureWorkdayStore(activity)
    private val uid = employee.getString("uid")
    private val pendingKey = "pending-$uid"
    private val todayKey = "today-$uid"
    private val localPhotoKey = "legacy-profile-photo-$uid"
    private var localPhoto = store.get(localPhotoKey)
    private var uploadingPhoto = false
    private var retryPhoto: (() -> Unit)? = null
    private fun currentPhoto() = if (today.has("photo")) today.opt("photo") as? String else localPhoto
    private fun photoBitmap(photo: String?) = photo?.let {
        runCatching {
            val bytes = Base64.decode(it.substringAfter(','), Base64.DEFAULT)
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
        }.getOrNull()
    }
    private val preferences = activity.getSharedPreferences("workday_settings", 0)
    private val ink = AttendanceUi.INK
    private val canvas = AttendanceUi.SURFACE
    private var today = initial
    private var month = YearMonth.parse(today.getString("date").take(7))
    private var offset = initial.optLong("serverTime", System.currentTimeMillis()) - initial.optLong("receivedAt", System.currentTimeMillis())
    private var captureJob: Job? = null
    private var historyJob: Job? = null
    private var phoneIssue = initialPhoneIssue
    private var retryAfterWifiSettings: String? = null
    private var working = false
    private var syncingAttendance = false
    val markingAttendance get() = captureJob?.isActive == true || syncingAttendance
    internal val attendanceBusy get() = working || markingAttendance
    private var onHistory = false
    private var calendar = false
    private var feedback = ""
    private var markSuccess = false
    private val passkeyReadyKey = "passkey-ready-$uid"
    private val passkeyReadyMessage = "Biometrics ready. At the office, tap Mark attendance and confirm your fingerprint when asked."
    private var passkeyState = if (preferences.getBoolean(passkeyReadyKey, false)) PasskeySetupState.READY else PasskeySetupState.CHECKING
    private var passkeyStatusJob: Job? = null
    private var passkeyPanel: LinearLayout? = null
    private var clockView: TextView? = null
    private var dayView: TextView? = null
    private val area = ui.column().apply { setPadding(dp(18), dp(20), dp(18), dp(20)); gravity = Gravity.CENTER_HORIZONTAL }
    private val scroll = ScrollView(activity).apply { isFillViewport = true; background = AttendanceUi.backdrop(); addView(area) }
    private val shell = ui.column().apply { addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f)) }
    val root = FrameLayout(activity).apply { addView(shell, FrameLayout.LayoutParams(-1, -1)) }
    private val anchors = mutableMapOf<String, View>()
    private var tourStep: String? = null
    private val guidedTour = GuidedTour(activity, api, uid, root, anchors::get, ::showTourView,
        wifiRequired = { offices().any { it.optBoolean("requireWifi", true) } },
        hasReceipt = { record()?.let { displayTimestamp(it, "checkIn") } != null },
        canStart = { !working && !onHistory && passkeyState !in setOf(PasskeySetupState.CHECKING, PasskeySetupState.NEEDED) },
        legacyService = legacy != null, onStep = { step ->
            tourStep = step
            anchors["confirmation"]?.visibility = if (step == "confirmation" || record()?.let { displayTimestamp(it, "checkIn") } != null) View.VISIBLE else View.INVISIBLE
        })
    private val timeFormat = DateTimeFormatter.ofPattern("hh:mm:ss a", Locale.ENGLISH).withZone(Workday.zone)
    private val dateFormat = DateTimeFormatter.ofPattern("EEE, dd MMM yyyy", Locale.ENGLISH).withZone(Workday.zone)

    init {
        shell.addView(guidedTour.dock, LinearLayout.LayoutParams(-1, -2))
        home()
        root.addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
            override fun onViewAttachedToWindow(view: View) {
                loadPasskeyStatus()
                scope.launch {
                    var nextSync = 0L
                    while (isActive && root.isAttachedToWindow) {
                        val instant = Instant.ofEpochMilli(serverTime())
                        clockView?.text = timeFormat.format(instant)
                        dayView?.text = dateFormat.format(instant)
                        val active = activity.lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED)
                        if (active && !working && System.currentTimeMillis() >= nextSync) {
                            nextSync = System.currentTimeMillis() + 12000
                            guidedTour.tick()
                            guidedTour.tryAutomatic()
                            val synced = store.get("sync-message-$uid")
                            if (synced != null) {
                                store.put("sync-message-$uid", null)
                                store.get(todayKey)?.let { today = JSONObject(it) }
                                feedback = synced; home()
                            }
                            if (legacy == null && store.get(pendingKey) != null) sync()
                            else if (!onHistory && localDate() != today.optString("date")) refresh()
                            else if (legacy == null) store.get("flag-$uid")?.let { reportSignal(it) }
                        }
                        delay(1000)
                    }
                }
            }
            override fun onViewDetachedFromWindow(view: View) {
                passkeyStatusJob?.cancel()
                historyJob?.cancel()
            }
        })
    }

    private fun dp(value: Int) = ui.dp(value)
    private fun label(value: String, size: Float = 15f, bold: Boolean = false): TextView = ui.text(value, size, ink, bold).apply {
        gravity = Gravity.CENTER; setPadding(dp(4), dp(5), dp(4), dp(5))
    }
    private fun add(text: String, size: Float = 15f, bold: Boolean = false) = label(text, size, bold).also(area::addView)
    private fun button(text: String, primary: Boolean = false, action: () -> Unit): Button = Button(activity).apply {
        this.text = text; isAllCaps = false; minHeight = dp(if (primary) 60 else 48); setPadding(dp(10), dp(8), dp(10), dp(8))
        setTextColor(android.content.res.ColorStateList(arrayOf(intArrayOf(-android.R.attr.state_enabled), intArrayOf()),
            intArrayOf(android.graphics.Color.argb(150, 255, 255, 255), ink)))
        if (primary) { setTypeface(typeface, android.graphics.Typeface.BOLD); textSize = 16f }
        background = ui.surface(primary, if (primary) 18 else 14); stateListAnimator = null
        setOnClickListener { action() }
        area.addView(this, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(7) })
    }
    private fun record() = today.optJSONObject("record")
    private fun serverTime() = System.currentTimeMillis() + offset
    private fun localDate() = Instant.ofEpochMilli(serverTime()).atZone(Workday.zone).toLocalDate().toString()
    private fun displayTimestamp(record: JSONObject, field: String) = (record.opt(field) as? String)?.let { raw -> runCatching { Instant.parse(raw) }.getOrNull() }
    private val messageDate = DateTimeFormatter.ofPattern("EEEE, d MMMM yyyy", Locale.ENGLISH)

    /** Messages from HR (holidays, announcements, reminders) under the clock: new ones first, each with "Got it". */
    private fun addHrMessages() {
        val list = today.optJSONArray("messages") ?: return
        val messages = (0 until list.length()).mapNotNull { list.optJSONObject(it) }.sortedBy { it.optBoolean("read") }
        if (messages.isEmpty()) return
        area.addView(label("Messages from HR", 15f, true).apply { gravity = Gravity.START },
            LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(10) })
        for (message in messages) {
            val read = message.optBoolean("read")
            val card = ui.column().apply {
                background = ui.rounded(AttendanceUi.SURFACE, if (read) AttendanceUi.BORDER else AttendanceUi.FOCUS, 18)
                setPadding(dp(14), dp(10), dp(14), dp(12))
            }
            area.addView(card, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(8) })
            val kind = when (message.optString("kind")) { "holiday" -> "Holiday"; "reminder" -> "Reminder"; else -> "Announcement" }
            val date = message.optString("date").takeIf { it.matches(Regex("\\d{4}-\\d{2}-\\d{2}")) }
                ?.let { runCatching { java.time.LocalDate.parse(it).format(messageDate) }.getOrNull() }
            val heading = listOfNotNull("$kind from HR", date, if (read) null else "New").joinToString(" · ")
            card.addView(label(heading, 12f, true).apply { gravity = Gravity.START; setTextColor(AttendanceUi.MUTED) })
            card.addView(label(message.optString("title"), 16f, true).apply { gravity = Gravity.START })
            card.addView(label(message.optString("body"), 14f).apply { gravity = Gravity.START })
            if (!read) button("Got it") { markMessageRead(message) }.also { area.removeView(it); card.addView(it) }
        }
    }

    /** HR messages also arrive as notifications: ask once for permission and link this phone to the account. */
    private suspend fun registerForHrMessages() {
        HrPush.askPermissionOnce(activity)
        try { HrPush.register(activity, api, uid) }
        catch (cancelled: CancellationException) { throw cancelled }
        catch (_: Exception) { /* Tried again on the next refresh; in-app messages still work. */ }
    }

    private fun markMessageRead(message: JSONObject) {
        message.put("read", true); store.put(todayKey, today.toString()); home()
        scope.launch {
            try { api.json("/messages/read", "POST", JSONObject().put("ids", JSONArray().put(message.optString("id")))) }
            catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) { message.put("read", false); store.put(todayKey, today.toString()); home() }
        }
    }

    private fun home() {
        if (onHistory) return
        anchors.clear()
        area.removeAllViews()
        onHrControl?.let { open ->
            val toolbar = ui.row().apply { gravity = Gravity.END or Gravity.CENTER_VERTICAL }
            area.addView(toolbar, LinearLayout.LayoutParams(-1, -2))
            ui.button(toolbar, "HR Control") { open(false) }.apply {
                layoutParams = LinearLayout.LayoutParams(-2, -2)
                isEnabled = !working
            }
        }
        val record = record()
        val checkedIn = record != null && displayTimestamp(record, "checkIn") != null
        val checkedOut = record != null && displayTimestamp(record, "checkOut") != null
        val avatar = FrameLayout(activity).apply {
            clipChildren = false; clipToPadding = false; setPadding(dp(5), dp(5), dp(5), dp(5))
            // Maroon-to-pink ring around the photo, as on the home screen design.
            background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(AttendanceUi.SURFACE); setStroke(dp(3), android.graphics.Color.rgb(236, 72, 153)) }
        }
        val photo = currentPhoto()
        val bitmap = photoBitmap(photo)
        val face = ImageView(activity).apply {
            if (bitmap != null) {
                scaleType = ImageView.ScaleType.CENTER_CROP
                contentDescription = "Employee profile photo"
                background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(canvas) }
                clipToOutline = true
                setImageBitmap(bitmap)
            } else {
                scaleType = ImageView.ScaleType.FIT_CENTER
                contentDescription = "Shikshavertex logo"
                setImageResource(R.mipmap.ic_launcher)
            }
        }
        face.contentDescription = if (photo == null) "Choose profile picture" else "Change profile picture"
        face.setOnClickListener { if (!working && !uploadingPhoto) openProfilePhoto() }
        face.isEnabled = !working && !uploadingPhoto
        avatar.addView(face, FrameLayout.LayoutParams(-1, -1))
        if (uploadingPhoto) avatar.addView(android.widget.ProgressBar(activity).apply {
            contentDescription = "Uploading profile picture"
        }, FrameLayout.LayoutParams(-1, -1))
        val tick = label("✓", 18f, true).apply {
            setTextColor(Color.WHITE); background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL; setColor(android.graphics.Color.rgb(5, 150, 105)); setStroke(dp(2), Color.WHITE)
            }
            contentDescription = if (checkedIn) "Attendance marked" else "Example attendance tick"
            visibility = if (checkedIn || tourStep == "confirmation") View.VISIBLE else View.INVISIBLE
        }
        avatar.addView(tick, FrameLayout.LayoutParams(dp(34), dp(34), Gravity.BOTTOM or Gravity.END))
        val profile = ui.column().apply { gravity = Gravity.CENTER_HORIZONTAL }
        profile.addView(avatar, LinearLayout.LayoutParams(dp(124), dp(124)))
        area.addView(profile, LinearLayout.LayoutParams(-1, -2))
        anchors["profile"] = profile
        anchors["confirmation"] = tick
        if (markSuccess && android.animation.ValueAnimator.areAnimatorsEnabled()) {
            avatar.scaleX = .87f; avatar.scaleY = .87f; avatar.animate().scaleX(1f).scaleY(1f).setDuration(420).start()
        }
        profile.addView(label(EmployeePresentation.nameFromEmail(employee.optString("email"), employee.optString("fullName")), 27f, true))
        employee.optString("email").takeIf(String::isNotBlank)?.let { email ->
            profile.addView(label(email).apply {
                textDirection = View.TEXT_DIRECTION_LTR
                setTextIsSelectable(true)
            }, LinearLayout.LayoutParams(-1, -2))
        }
        (employee.opt("employeeId") as? String)?.takeIf(String::isNotBlank)?.let { profile.addView(label(it)) }
        val instant = Instant.ofEpochMilli(serverTime())
        // Glass clock card: pink date, large time.
        val clockCard = ui.column().apply {
            gravity = Gravity.CENTER_HORIZONTAL; background = ui.rounded(AttendanceUi.SURFACE, AttendanceUi.BORDER, 24)
            setPadding(dp(16), dp(16), dp(16), dp(16))
        }
        area.addView(clockCard, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(14); bottomMargin = dp(6) })
        dayView = label(dateFormat.format(instant), 16f, true).apply { setTextColor(AttendanceUi.MUTED) }.also(clockCard::addView)
        clockView = label(timeFormat.format(instant), 38f, true).also(clockCard::addView)
        clockCard.addView(label("India time", 12f).apply { setTextColor(AttendanceUi.MUTED) })
        addHrMessages()
        passkeyPanel = ui.column().apply { area.addView(this, LinearLayout.LayoutParams(-1, -2)) }
        renderPasskeySetup()
        if (record != null && checkedIn) {
            add("Attendance marked", 22f, true)
            displayTimestamp(record, "checkIn")?.let { add("${dateFormat.format(it)} · ${timeFormat.format(it)}") }
            add(if (legacy == null && record.optString("status") == "Present") "On time" else record.optString("status"), 17f, true)
            (record.opt("checkInVerification") as? String)?.let { add("Check-in: $it") }
            (record.opt("halfDayLeave") as? String)?.let { add(if (it == "morning") "Morning half-day leave" else "Afternoon half-day leave") }
            displayTimestamp(record, "checkOut")?.let { add("Checked out ${timeFormat.format(it)} · ${workDuration(record)} worked") }
            (record.opt("checkOutVerification") as? String)?.let { add("Check-out: $it") }
        }
        if (record?.optString("status") == "Leave" && !checkedIn) add("Leave recorded for today.", 17f, true)
        if (feedback.isNotBlank()) add(feedback).accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        retryPhoto?.let { retry -> button("Try again", action = retry).isEnabled = !uploadingPhoto && !working }
        phoneIssue?.let { add(it).accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
        val pending = legacy == null && store.get(pendingKey) != null
        if (pending) add("Pending sync. Attendance will sync when the phone reconnects.", 15f, true)
        if (legacy != null && !checkedIn && today.opt("eventId") !is String) add("Check-in hasn’t opened for today. Contact HR if you’re at the office.")
        val canMark = if (legacy == null) !checkedOut else !checkedIn
        if (canMark && record?.optString("status") != "Leave") button(if (checkedIn) "Mark check-out" else "Tap here to mark your attendance today", true) {
            requestMark(if (checkedIn) "out" else "in")
        }.also { anchors[if (checkedIn) "check-out" else "check-in"] = it }.isEnabled = !working && !pending && phoneIssue == null
        if (feedback.contains("Wi-Fi", true) && !working) button("Connect to office Wi-Fi") {
            retryAfterWifiSettings = if (checkedIn) "out" else "in"
            activity.startActivity(Intent(Settings.ACTION_WIFI_SETTINGS))
        }
        if (!working) when (feedback) {
            LocationAccess.DEVICE_LOCATION_OFF -> button("Open location settings") {
                activity.startActivity(Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS))
            }
            LocationAccess.PRECISE_LOCATION_REQUIRED -> button("Open app permissions") {
                activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${activity.packageName}")))
            }
        }
        button("Refresh attendance") { refresh() }.isEnabled = !working
        button("Attendance history") { guidedTour.interrupt(); showTourView(true) }.also { anchors["history"] = it }.isEnabled = !working
        button("Profile and settings") { guidedTour.interrupt(); settings() }.also { anchors["profile-settings"] = it; settingsButton = it; refreshUpdateBadge() }.isEnabled = !working
    }

    fun refreshGuide() = guidedTour.refresh()

    private var settingsButton: android.widget.TextView? = null
    /** A small blue dot on Profile and settings while an update is waiting. */
    fun refreshUpdateBadge() {
        val button = settingsButton ?: return
        val label = "Profile and settings"
        button.text = if (activity.hasUpdateBadge()) android.text.SpannableString("$label  ●").apply {
            setSpan(android.text.style.ForegroundColorSpan(UpdatePalette(activity).blue), label.length + 2, length, 0)
        } else label
        button.contentDescription = if (activity.hasUpdateBadge()) "$label, update available" else label
    }

    internal fun openWhatsNewTour(steps: List<WhatsNewStep>, labels: WhatsNewLabels) {
        if (onHistory) goBackFromHistory()
        root.post { guidedTour.openWhatsNew(steps, labels) }
    }

    fun goBackFromHistory(): Boolean {
        if (!onHistory) return false
        showTourView(false)
        return true
    }

    private fun showTourView(history: Boolean) {
        if (onHistory == history) return
        onHistory = history
        if (history) {
            month = currentHistoryMonth()
            loadHistory()
        } else {
            historyJob?.cancel()
            home()
        }
    }

    private fun early(at: Long): Boolean {
        val time = Instant.ofEpochMilli(at).atZone(Workday.zone).toLocalTime()
        return !time.isBefore(java.time.LocalTime.of(11, 0)) && time.isBefore(java.time.LocalTime.of(20, 0))
    }
    private fun requestMark(kind: String, requireConfirmation: Boolean = kind == "out" && early(serverTime())) {
        if (working) return
        guidedTour.interrupt()
        fun verify(confirmed: Boolean) = requestLocation { capture(kind, confirmed) }
        if (!requireConfirmation) return verify(false)
        @Suppress("DEPRECATION")
        val vibrator = activity.getSystemService(android.os.Vibrator::class.java)
        vibrator?.vibrate(android.os.VibrationEffect.createOneShot(100, android.os.VibrationEffect.DEFAULT_AMPLITUDE))
        AlertDialog.Builder(activity).setTitle("Early Check-Out?")
            .setMessage("Standard office hours are 11:00 AM to 8:00 PM. Are you sure you want to check out now?")
            .setNegativeButton("Cancel", null).setPositiveButton("Yes, Check Out") { _, _ -> verify(true) }.show()
    }
    private fun offices() = today.getJSONArray("offices").objects()

    private suspend fun checkOffice(offices: List<JSONObject>): Pair<android.location.Location, JSONObject> {
        val venues = offices.map { office ->
            office to VenueGate.Venue(office.getDouble("latitude"), office.getDouble("longitude"),
                office.getDouble("radiusMeters"), office.getDouble("maxAccuracyMeters"))
        }
        var acceptedOffice: JSONObject? = null
        val location = LocationAccess.current(activity, onRefining = {
            feedback = "Still checking location… Keep your phone still while we look for a more accurate reading."
            home()
        }) { fix ->
            val now = System.currentTimeMillis()
            val candidates = venues.sortedBy { (_, venue) ->
                VenueGate.distanceMeters(fix.latitude, fix.longitude, venue.latitude, venue.longitude)
            }.map { (office, venue) -> office to VenueGate.evaluateAttendance(fix, venue, now) }
            val match = candidates.firstOrNull { (_, decision) -> decision.allowed }
            acceptedOffice = match?.first
            match?.second ?: candidates.first().second
        }
        return location to checkNotNull(acceptedOffice)
    }

    private suspend fun observeOfficeWifi(office: JSONObject): AttendanceWifi.Connection? {
        val required = office.optBoolean("requireWifi", true)
        val bssids = office.getJSONArray("bssids").strings().toSet()
        if (bssids.isEmpty()) {
            check(!required) { "Office Wi-Fi is required, but HR has not added the office Wi-Fi yet. Ask HR to add it in Settings." }
            return null
        }
        feedback = if (required) "Checking office Wi-Fi..." else "Checking for optional office Wi-Fi..."
        home()
        return try { AttendanceWifi.awaitConnected(activity, bssids, attempts = if (required) 11 else 3) }
        catch (cancelled: CancellationException) { throw cancelled }
        catch (error: Exception) { if (required) throw error else null }
    }
    private fun isModifiedDevice() = Build.TAGS?.contains("test-keys") == true ||
        listOf("/system/bin/su", "/system/xbin/su", "/sbin/su", "/sbin/.magisk").any { File(it).exists() }

    fun pauseCapture() { captureJob?.cancel() }
    fun resumeFromWifiSettings() {
        val kind = retryAfterWifiSettings ?: return
        retryAfterWifiSettings = null
        if (root.isAttachedToWindow) root.post { requestMark(kind) }
    }

    private fun capture(kind: String, confirmed: Boolean) {
        if (working || FirebaseAuth.getInstance().currentUser?.uid != uid) return
        captureJob = scope.launch {
            working = true; markSuccess = false; feedback = "Checking location..."; home()
            try {
                val date = today.getString("date")
                check(date == localDate()) { "The date changed. Refresh attendance before trying again." }
                if (isModifiedDevice()) {
                    reportSignal("modified-device")
                    error("This phone shows signs of device modification. Attendance was blocked.")
                }
                val offices = offices()
                check(offices.isNotEmpty()) { "HR must configure an office geofence before attendance can be marked." }
                val (location, office) = checkOffice(offices)
                if (legacy != null) {
                    val event = today.opt("eventId") as? String
                        ?: error("Check-in hasn’t opened for today. Contact HR to open today’s session.")
                    feedback = "Checking office Wi-Fi..."; home()
                    AttendanceWifi.awaitConnected(activity)
                    feedback = "Confirm your fingerprint to check in."; home()
                    val receipt = legacy.mark(event) {
                        check(FirebaseAuth.getInstance().currentUser?.uid == uid) { "Your account changed. Try again." }
                        LocationAccess.point(checkOffice(offices).first)
                    }
                    passkeyStatusJob?.cancel()
                    savePasskeyStatus(PasskeySetupState.READY)
                    today.put("record", receipt)
                    showReceipt()
                    return@launch
                }
                val requiresWifi = office.optBoolean("requireWifi", true)
                val wifi = observeOfficeWifi(office)
                check(FirebaseAuth.getInstance().currentUser?.uid == uid) { "Your account changed. Try again." }
                val request = JSONObject().put("date", date).put("kind", kind).put("attemptId", UUID.randomUUID().toString())
                    .put("confirmedEarly", confirmed).put("requireWifi", requiresWifi).put("location", LocationAccess.point(location))
                if (wifi != null) request.put("wifi", wifi.observation())
                val network = if (requiresWifi) wifi?.network else null
                if (kind == "in") {
                    feedback = "Confirm your fingerprint to check in."; home()
                    request.put("biometricProof", verifyCheckIn(request, network))
                    passkeyStatusJob?.cancel()
                    savePasskeyStatus(PasskeySetupState.READY)
                }
                request.put("verificationVersion", ATTENDANCE_VERIFICATION_VERSION)
                store.put(pendingKey, request.toString())
                PendingWorkdaySync.schedule(activity, uid)
                feedback = "Saving attendance..."; home()
                submit(request, network)
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (error: SimulatedLocationException) { reportSignal("mock-location"); feedback = error.message.orEmpty() }
            catch (error: Exception) {
                if (error is ApiException && error.requiresBiometricSetup()) {
                    passkeyStatusJob?.cancel()
                    savePasskeyStatus(PasskeySetupState.NEEDED)
                }
                feedback = when (error) {
                    is androidx.credentials.exceptions.GetCredentialCancellationException -> "Biometric verification was cancelled. Try again when you’re ready."
                    is IOException, is FirebaseNetworkException -> "Connect to the internet and try again. Attendance could not be verified."
                    else -> error.message ?: "Attendance could not be verified. Please retry."
                }
            }
            finally { AttendanceWifi.stopObserving(); working = false; home() }
        }
    }

    private suspend fun reportSignal(signal: String) {
        if (legacy != null) return
        try { api.workday("/integrity", "POST", JSONObject().put("signal", signal)); store.put("flag-$uid", null) }
        catch (cancelled: CancellationException) { throw cancelled }
        catch (_: Exception) { store.put("flag-$uid", signal) }
    }
    private fun showReceipt() {
        preferences.edit().putString("marked_date", today.getString("date")).apply()
        markSuccess = true; feedback = ""
        // The tick animation takes ~0.4 s; give people 2 more seconds to enjoy it before anything else appears.
        root.postDelayed({ if (root.isAttachedToWindow && !attendanceBusy) activity.onAttendanceCelebrated() }, 2420)
        runCatching {
            activity.getSystemService(android.os.Vibrator::class.java)?.vibrate(
                android.os.VibrationEffect.createOneShot(100, android.os.VibrationEffect.DEFAULT_AMPLITUDE))
        }
        if (preferences.getBoolean("sound", true)) runCatching {
            val sound = ToneGenerator(AudioManager.STREAM_NOTIFICATION, 35)
            sound.startTone(ToneGenerator.TONE_PROP_ACK, 130)
            root.postDelayed({ sound.release() }, 200)
        }
    }
    private suspend fun submit(request: JSONObject, network: android.net.Network? = null) {
        try {
            val result = api.workday("/mark", "POST", request, network)
            val record = result.getJSONObject("record")
            today.put("record", record).put("serverTime", result.getLong("serverTime")).put("receivedAt", System.currentTimeMillis())
            offset = today.getLong("serverTime") - today.getLong("receivedAt")
            store.put(todayKey, today.toString())
            store.put(pendingKey, null)
            PendingWorkdaySync.cancel(activity, uid)
            showReceipt()
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (error: Exception) {
            if (error is IOException || error is FirebaseNetworkException || error is ApiException && (error.status >= 500 || error.status == 429)) { feedback = ""; return }
            store.put(pendingKey, null)
            feedback = error.message ?: "Attendance could not be saved. Please try again."
            if (error is ApiException && error.code == "EARLY_CHECK_OUT") root.post { requestMark("out", true) }
        }
    }
    private suspend fun sync() {
        val request = store.get(pendingKey)?.let(::JSONObject) ?: return
        if (request.optInt("verificationVersion") != ATTENDANCE_VERIFICATION_VERSION) {
            store.put(pendingKey, null); feedback = "Mark attendance again to complete the updated office checks."; home(); return
        }
        val capturedAt = request.optJSONObject("location")?.optLong("capturedAt") ?: 0L
        if (request.optString("date") != localDate() || serverTime() - capturedAt > 300000) {
            store.put(pendingKey, null); feedback = "Your saved office checks expired. Mark attendance again or request a correction."; home(); return
        }
        working = true
        syncingAttendance = true
        try {
            val network = if (request.optBoolean("requireWifi", true)) {
                AttendanceWifi.awaitConnected(activity, setOf(request.getJSONObject("wifi").getString("bssid").lowercase())).network
            } else null
            submit(request, network)
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (_: Exception) { /* Keep the verified attempt while the office network reconnects. */ }
        finally { AttendanceWifi.stopObserving(); syncingAttendance = false; working = false; home() }
    }
    private fun refresh() {
        if (working) return
        scope.launch {
            working = true; feedback = "Refreshing attendance…"; home()
            try {
                if (legacy != null) { today = legacy.today(); feedback = ""; return@launch }
                api.workday("/phone", "POST", JSONObject())
                phoneIssue = null
                val response = api.workday("/today").put("receivedAt", System.currentTimeMillis())
                today = response; offset = response.getLong("serverTime") - response.getLong("receivedAt")
                store.put(todayKey, today.toString()); feedback = ""
                if (record()?.let { displayTimestamp(it, "checkIn") } != null) preferences.edit().putString("marked_date", today.getString("date")).apply()
                store.get("flag-$uid")?.let { api.workday("/integrity", "POST", JSONObject().put("signal", it)); store.put("flag-$uid", null) }
                registerForHrMessages()
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (error: Exception) { feedback = error.message ?: "Could not refresh attendance." }
            finally { working = false; home() }
        }
    }
    private fun settings() {
        val sounds = preferences.getBoolean("sound", true)
        val reminder = preferences.getString("reminder", null)
        val options = buildList<Pair<String, () -> Unit>> {
            add("Change profile photo" to ::openProfilePhoto)
            add("Set up biometrics" to ::enrollPasskey)
            add("Success sound ${if (sounds) "on" else "off"}" to { preferences.edit().putBoolean("sound", !sounds).apply() })
            add((if (reminder == null) "Set daily reminder" else "Reminder at $reminder IST") to {
                android.app.TimePickerDialog(activity, { _, hour, minute -> WorkdayReminder.schedule(activity, hour, minute) }, 11, 15, false).show()
            })
            add("Turn off reminder" to { WorkdayReminder.cancel(activity) })
            add(activity.updateSettingsLabel() to activity::showUpdateSettings)
            add(activity.whatsNewLabel() to activity::showWhatsNew)
            add("Replay tour" to { guidedTour.open(replay = true) })
            onHrControl?.let { open -> add("Replay HR tour" to { open(true) }) }
            add("Log out" to onSignOut)
        }
        val menu = AlertDialog.Builder(activity).setTitle("Profile and settings")
            .setItems((options.map { it.first } + "Exit app").toTypedArray(), null).show()
        menu.listView.setOnItemClickListener { _, _, index, _ ->
            if (index == options.size) onExit(menu::dismiss)
            else { menu.dismiss(); options[index].second() }
        }
    }

    private fun savePasskeyStatus(state: PasskeySetupState) {
        passkeyState = state
        if (state == PasskeySetupState.READY) preferences.edit().putBoolean(passkeyReadyKey, true).apply()
        else if (state == PasskeySetupState.NEEDED || state == PasskeySetupState.UNAVAILABLE) preferences.edit().remove(passkeyReadyKey).apply()
    }

    private fun loadPasskeyStatus(confirmEnrollment: Boolean = false) {
        if (passkeyStatusJob?.isActive == true || !root.isAttachedToWindow) return
        if (passkeyState == PasskeySetupState.RETRY || passkeyState == PasskeySetupState.UNAVAILABLE) {
            passkeyState = PasskeySetupState.CHECKING
            renderPasskeySetup()
        }
        passkeyStatusJob = scope.launch {
            val state = try {
                val result = api.json("/biometrics")
                PasskeySetupState.confirmed(result.opt("configured") as? Boolean, result.opt("registered") as? Boolean)
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) { PasskeySetupState.RETRY }
            if (FirebaseAuth.getInstance().currentUser?.uid != uid || !root.isAttachedToWindow) return@launch
            if (state == PasskeySetupState.RETRY && passkeyState == PasskeySetupState.READY) return@launch
            savePasskeyStatus(state)
            if (confirmEnrollment && state == PasskeySetupState.READY && !working) {
                feedback = passkeyReadyMessage
                home()
            } else if (!onHistory) renderPasskeySetup()
        }
    }

    private fun renderPasskeySetup() {
        val panel = passkeyPanel ?: return
        panel.removeAllViews()
        panel.visibility = if (passkeyState == PasskeySetupState.READY) View.GONE else View.VISIBLE
        if (passkeyState == PasskeySetupState.READY) return
        val card = ui.card(panel)
        val title = ui.text("Set up attendance biometrics", 19f, AttendanceUi.HEADING, true)
        title.isAccessibilityHeading = true
        card.addView(title)
        fun step(text: String) = card.addView(ui.text(text).apply { setPadding(0, dp(7), 0, 0) })
        when (passkeyState) {
            PasskeySetupState.CHECKING -> step("Checking biometric status for this phone…")
            PasskeySetupState.NEEDED -> {
                step("At the office, tap Mark attendance and use a fingerprint already saved on this phone. Follow any security prompt Android shows.")
                ui.button(card, "Set up biometrics now", action = ::enrollPasskey).isEnabled = !working
            }
            PasskeySetupState.RETRY, PasskeySetupState.UNAVAILABLE -> {
                step(if (passkeyState == PasskeySetupState.UNAVAILABLE) "Biometric setup is unavailable. Ask HR to check the attendance service."
                    else "Connect to the internet and check your biometric status again.")
                ui.button(card, "Check biometric status") { loadPasskeyStatus() }.isEnabled = !working
            }
            PasskeySetupState.READY -> Unit
        }
    }

    private fun enrollPasskey() {
        if (working) return
        passkeyStatusJob?.cancel()
        scope.launch {
            var confirmEnrollment = false
            working = true; feedback = "Setting up biometrics…"; home()
            try {
                setUpPasskey()
                savePasskeyStatus(PasskeySetupState.READY)
                feedback = passkeyReadyMessage
            }
            catch (cancelled: CancellationException) { throw cancelled }
            catch (error: Exception) {
                if (passkeyState == PasskeySetupState.CHECKING) passkeyState = PasskeySetupState.RETRY
                feedback = when (error) {
                    is CreateCredentialCancellationException -> "Biometric setup was cancelled. Try again when you’re ready."
                    is CreateCredentialNoCreateOptionException -> "Android couldn’t finish biometric setup. Check your phone’s security settings and try again."
                    is IOException, is FirebaseNetworkException -> {
                        confirmEnrollment = true
                        "Connect to the internet and check your biometric status before trying again."
                    }
                    else -> error.message ?: "Biometric setup did not finish. Please try again."
                }
            }
            finally { working = false; home() }
            if (confirmEnrollment) loadPasskeyStatus(confirmEnrollment = true)
        }
    }
    fun locationPermissionDenied() {
        feedback = LocationAccess.PRECISE_LOCATION_REQUIRED
        home()
    }
    private fun openProfilePhoto() {
        if (uploadingPhoto || working) return
        guidedTour.interrupt()
        choosePhoto(currentPhoto() != null) { image -> if (root.isAttachedToWindow) uploadPhoto(image) }
    }

    private fun uploadPhoto(image: String?) {
        if (uploadingPhoto || working) return
        uploadingPhoto = true
        retryPhoto = null
        feedback = ""
        home()
        scope.launch {
            try {
                api.workday("/photo", "PUT", JSONObject().put("photo", image ?: JSONObject.NULL))
                today.put("photo", image ?: JSONObject.NULL)
                store.put(todayKey, today.toString())
                store.put(localPhotoKey, null)
                localPhoto = null
                feedback = if (image == null) "Profile picture removed." else "Profile picture updated ✓"
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) { feedback = "Upload failed. Try again."; retryPhoto = { uploadPhoto(image) } }
            finally { uploadingPhoto = false; home() }
        }
    }
    private fun currentHistoryMonth() = YearMonth.from(Instant.ofEpochMilli(serverTime()).atZone(Workday.zone))

    private fun loadHistory() {
        historyJob?.cancel()
        anchors.clear()
        area.removeAllViews(); clockView = null; dayView = null
        photoBitmap(currentPhoto())?.let { bitmap ->
            area.addView(ImageView(activity).apply {
                background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(canvas) }
                clipToOutline = true
                scaleType = ImageView.ScaleType.CENTER_CROP
                setImageBitmap(bitmap)
            }, LinearLayout.LayoutParams(dp(52), dp(52)))
        }
        add("Attendance history", 24f, true)
        button("Back to today") { guidedTour.interrupt(); showTourView(false) }
        add(month.toString(), 18f, true)
        button("Previous month") { month = month.minusMonths(1); loadHistory() }
        if (month < currentHistoryMonth()) button("This month") { month = currentHistoryMonth(); loadHistory() }
        button(if (calendar) "Show list" else "Show calendar") { calendar = !calendar; loadHistory() }
        if (legacy == null) button("Request a correction") { guidedTour.interrupt(); correctionDialog() }.also { anchors["correction"] = it }
        val current = month
        val loading = add("Loading attendance history…").apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
        historyJob = scope.launch {
            try {
                val history = legacy?.history(current) ?: api.workday("/history?month=$current")
                if (!onHistory || month != current) return@launch
                val days = history.getJSONArray("days").objects()
                val hasAttendanceData = history.opt("hasAttendanceData") as? Boolean ?: days.any { day ->
                    day.opt("checkIn") is String || day.opt("checkOut") is String ||
                        day.optString("status") in listOf("Present", "Late", "Half Day", "Leave")
                }
                if (!hasAttendanceData) {
                    loading.text = "No data"
                    return@launch
                }
                val summary = history.getJSONObject("summary")
                area.removeView(loading)
                if (legacy == null) {
                    add("${summary.getInt("present")} present · ${summary.getInt("late")} late · ${summary.getInt("absent")} absent")
                    add("Average check-in: ${summary.opt("averageCheckIn") as? String ?: "—"} IST")
                } else add("${summary.getInt("present")} days with check-ins")
                val recordedDays = days.filter { it.optString("status").isNotEmpty() }
                val rows = listOf(listOf("Date", "Check-in (IST)", "Check-out (IST)", "Worked", "Status")) + recordedDays.map { day ->
                    listOf(day.getString("date"), displayTimestamp(day, "checkIn")?.let(timeFormat::format) ?: "—",
                        displayTimestamp(day, "checkOut")?.let(timeFormat::format) ?: "—", workDuration(day), statusLabel(day))
                }
                button("Download CSV") {
                    val headings = rows.first() + listOf("Check-in verification", "Check-out verification")
                    val details = rows.drop(1).zip(recordedDays) { row, day ->
                        row + listOf(day.opt("checkInVerification") as? String ?: "", day.opt("checkOutVerification") as? String ?: "")
                    }
                    export(current.toString(), listOf(headings) + details, false)
                }
                button("Download PDF") { export(current.toString(), rows, true) }
                if (calendar) drawCalendar(current, days)
                else rows.drop(1).zip(recordedDays).forEach { (row, day) ->
                    val proof = listOfNotNull(
                        (day.opt("checkInVerification") as? String)?.let { "Check-in: $it" },
                        (day.opt("checkOutVerification") as? String)?.let { "Check-out: $it" },
                    )
                    add((listOf("${row[0]} · ${row[4]}", "In ${row[1]} · Out ${row[2]} · ${row[3]}") + proof).joinToString("\n"))
                }
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (error: Exception) { if (onHistory && month == current) { loading.text = error.message ?: "Could not load history."; button("Retry history") { loadHistory() } } }
        }
    }
    private fun drawCalendar(month: YearMonth, days: List<JSONObject>) {
        val cells = List(month.atDay(1).dayOfWeek.value % 7) { null } + days
        add("Sun     Mon     Tue     Wed     Thu     Fri     Sat", 13f, true)
        cells.chunked(7).forEach { week ->
            val row = ui.row(); area.addView(row, LinearLayout.LayoutParams(-1, -2))
            (week + List(7 - week.size) { null }).forEach { day ->
                val status = if (day?.opt("halfDayLeave") is String) "Half Day" else day?.optString("status")
                val tile = label(if (day == null) "" else day.getString("date").takeLast(2) + "\n" + statusLabel(day), 9f, true)
                if (!status.isNullOrEmpty()) {
                    val shade = when (status) { "Present" -> AttendanceUi.SUCCESS_BG; "Late", "Half Day" -> AttendanceUi.WARNING_BG; "Absent" -> AttendanceUi.DANGER_BG; else -> AttendanceUi.SURFACE }
                    tile.background = ui.rounded(shade); tile.setTextColor(ink)
                }
                row.addView(tile, LinearLayout.LayoutParams(0, dp(52), 1f).apply { setMargins(dp(1), dp(1), dp(1), dp(1)) })
            }
        }
    }
    private fun correctionDialog() {
        val form = ui.column().apply { setPadding(dp(15), dp(10), dp(15), 0) }
        val date = android.widget.EditText(activity).apply { hint = "YYYY-MM-DD"; setText(localDate()) }; form.addView(date)
        val reason = android.widget.EditText(activity).apply { hint = "What needs correcting?" }; form.addView(reason)
        AlertDialog.Builder(activity).setTitle("Request a correction").setView(form).setNegativeButton("Cancel", null)
            .setPositiveButton("Send to HR") { _, _ -> scope.launch {
                try { api.workday("/corrections", "POST", JSONObject().put("date", date.text.toString()).put("reason", reason.text.toString())); add("Correction sent to HR.") }
                catch (cancelled: CancellationException) { throw cancelled }
                catch (error: Exception) { add(error.message ?: "Could not send correction.") }
            } }.show()
    }
    private fun JSONArray.objects() = (0 until length()).map(::getJSONObject)
    private fun JSONArray.strings() = (0 until length()).map(::getString)
    private fun statusLabel(record: JSONObject): String = record.getString("status") + when (record.opt("halfDayLeave")) {
        "morning" -> " · AM leave"
        "afternoon" -> " · PM leave"
        else -> ""
    }
    private fun workDuration(record: JSONObject): String {
        val seconds = record.optLong("workedSeconds", -1)
        return if (seconds < 0) "—" else "${seconds / 3600}h ${seconds % 3600 / 60}m"
    }
}
