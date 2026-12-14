package `in`.shikshavertex.attendance

import android.app.DatePickerDialog
import android.view.View
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.ScrollView
import androidx.activity.OnBackPressedCallback
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale

internal class AttendanceHistoryScreen(
    private val activity: FragmentActivity,
    private val history: AttendanceHistory,
    private val onBack: () -> Unit,
    private val onDailyReport: (String) -> Unit,
    private val onDownload: () -> Unit
) {
    private val ui = AttendanceUi(activity)
    private val body = ui.canvas()
    val root = ScrollView(activity).apply { isFillViewport = true; addView(body) }
    private var selectedDate: String? = null
    private var visibleDate = Workday.date()
    private var rows: List<AttendanceHistoryRow>? = null
    private var refreshJob: Job? = null
    private var accessDenied = false
    private var exporting = false
    private val notice = ui.text("", 14f, AttendanceUi.MUTED)
    private val requestError = ui.text("", 14f, AttendanceUi.RED).apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
    private val exportError = ui.text("", 14f, AttendanceUi.RED).apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
    private val arrivals = ui.column()
    private val table = ui.column()
    private val label = DateTimeFormatter.ofPattern("EEE, d MMM yyyy", Locale.ENGLISH)
    private val dateButton: android.widget.Button
    private val downloadButton: android.widget.Button
    private val arrivalHeading = ui.text("Arrival order", 18f, AttendanceUi.HEADING, true).apply { isAccessibilityHeading = true }
    private val back = object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() = onBack()
    }

    init {
        body.addView(ui.brandHeader("HR attendance"))
        ui.button(body, "Back to HR workspace", action = onBack)
        val historyCard = ui.card(body)
        ui.section(historyCard, "Everyone’s attendance", "Choose a date to view attendance history. Times are in India Standard Time.")
        dateButton = ui.button(historyCard, formattedDate()) { chooseDate() }
        ui.button(historyCard, "Today") { select(null) }
        ui.button(historyCard, "Refresh attendance") { restart() }
        historyCard.addView(notice)
        historyCard.addView(requestError)
        historyCard.addView(HorizontalScrollView(activity).apply {
            isFillViewport = true
            contentDescription = "Attendance table. Scroll horizontally to see all columns."
            addView(table)
        })
        downloadButton = ui.button(historyCard, "Download this Excel sheet", true, onDownload)
        historyCard.addView(ui.text("Includes all recorded dates.", 13f, AttendanceUi.MUTED))
        historyCard.addView(exportError)

        val arrivalCard = ui.card(body)
        arrivalCard.addView(arrivalHeading)
        arrivalCard.addView(ui.text("First employee check-in, earliest first. Today’s list refreshes automatically.", 13f, AttendanceUi.MUTED))
        arrivalCard.addView(arrivals)
        ui.button(body, "Open detailed attendance report") { onDailyReport(visibleDate) }
        draw()

        root.addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
            override fun onViewAttachedToWindow(view: View) {
                activity.onBackPressedDispatcher.addCallback(activity, back)
                restart()
            }
            override fun onViewDetachedFromWindow(view: View) {
                back.remove()
                refreshJob?.cancel()
            }
        })
    }

    fun setBusy(busy: Boolean) {
        exporting = busy
        downloadButton.isEnabled = !exporting && !accessDenied
    }
    fun showMessage(message: String) { exportError.text = message; exportError.visibility = if (message.isBlank()) View.GONE else View.VISIBLE }

    private fun formattedDate(): String = LocalDate.parse(visibleDate).format(label)

    private fun chooseDate() {
        val date = LocalDate.parse(visibleDate)
        DatePickerDialog(activity, { _, year, month, day ->
            val chosen = LocalDate.of(year, month + 1, day).toString()
            select(chosen.takeUnless { it == Workday.date() })
        }, date.year, date.monthValue - 1, date.dayOfMonth).apply {
            datePicker.maxDate = LocalDate.parse(Workday.date()).atTime(12, 0)
                .atZone(java.time.ZoneId.systemDefault()).toInstant().toEpochMilli()
        }.show()
    }

    private fun select(date: String?) {
        selectedDate = date
        visibleDate = date ?: Workday.date()
        rows = null
        requestError.text = ""
        draw()
        restart()
    }

    private fun restart() {
        refreshJob?.cancel()
        refreshJob = activity.lifecycleScope.launch {
            activity.repeatOnLifecycle(Lifecycle.State.STARTED) {
                do {
                    val date = selectedDate ?: Workday.date()
                    if (date != visibleDate) {
                        visibleDate = date
                        rows = null
                        draw()
                    }
                    if (rows == null) notice.text = "Loading attendance…"
                    try {
                        val updated = history.day(date)
                        accessDenied = false
                        downloadButton.isEnabled = !exporting
                        requestError.text = ""
                        notice.text = ""
                        if (rows != updated) {
                            rows = updated
                            draw()
                        }
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (failure: Exception) {
                        accessDenied = failure is ApiException && (failure.status == 401 || failure.status == 403)
                        if (accessDenied) {
                            rows = null
                            downloadButton.isEnabled = false
                            draw()
                        }
                        notice.text = ""
                        requestError.text = when {
                            accessDenied -> "Your HR attendance access could not be verified. Open the workspace again."
                            rows != null -> "Attendance could not refresh. Showing the last loaded records."
                            else -> "Attendance could not load. Tap Refresh attendance to try again."
                        }
                    }
                    if (selectedDate == null) delay(30_000)
                } while (selectedDate == null && !accessDenied)
            }
        }
    }

    private fun draw() {
        dateButton.text = formattedDate()
        dateButton.contentDescription = "Attendance date, ${formattedDate()}. Choose another date."
        arrivalHeading.text = "Arrival order · ${formattedDate()}"
        table.removeAllViews()
        arrivals.removeAllViews()
        val records = rows ?: return
        val header = listOf("Employee", "Status", "Check-in", "Check-out")
        table.addView(tableRow(header, true))
        records.forEach { record ->
            table.addView(tableRow(listOf(record.name, record.status, historyTime(record.checkIn).ifEmpty { "—" },
                historyTime(record.checkOut).ifEmpty { "—" }), employeeId = record.employeeId))
        }
        if (records.isEmpty()) table.addView(ui.text("No attendance records for this date.", 14f, AttendanceUi.MUTED))
        val ordered = attendanceArrivals(records)
        if (ordered.isEmpty()) arrivals.addView(ui.text("No employee check-ins recorded for this date.", 14f, AttendanceUi.MUTED))
        ordered.forEach { row ->
            val entry = ui.row()
            entry.addView(ui.text(row.name, 15f, AttendanceUi.HEADING, true), LinearLayout.LayoutParams(0, -2, 1f))
            entry.addView(ui.text(historyTime(row.arrival), 15f))
            entry.setPadding(0, ui.dp(12), 0, ui.dp(12))
            arrivals.addView(entry)
        }
    }

    private fun tableRow(values: List<String>, header: Boolean = false, employeeId: String = "") = ui.row().apply {
        val widths = listOf(170, 118, 90, 95)
        values.forEachIndexed { index, text ->
            val caption = if (!header && index == 0 && employeeId.isNotBlank()) "$text\n$employeeId" else text
            val cell = ui.text(caption, 14f, if (index == 0 || header) AttendanceUi.HEADING else AttendanceUi.INK, header || index == 0)
            cell.setPadding(ui.dp(8), ui.dp(10), ui.dp(8), ui.dp(10))
            if (header) cell.isAccessibilityHeading = true
            if (!header && index != 0) cell.contentDescription = "${listOf("Employee", "Status", "Check-in", "Check-out")[index]}: $text"
            addView(cell, LinearLayout.LayoutParams(ui.dp(widths[index]), -2))
        }
    }
}
