package `in`.shikshavertex.attendance

import java.time.Instant
import java.util.Locale

data class ReceiptRecord(val uid: String, val eventId: String, val timestamp: String, val mode: String,
                         val phoneVerified: Boolean, val venueWifiObserved: Boolean, val venueLocationVerified: Boolean = false, val departureTime: String = "", val halfDayLeave: String = "",
                         val fullName: String = "", val signedInAt: String = "")

enum class CheckInGate { RECORDED, REFRESH_REQUIRED, NO_SESSIONS, PASSKEY_SETUP, PASSKEY_ENROLLMENT,
    NO_SELECTION, SESSION_CLOSED, STATEMENT_REQUIRED, READY }

object EmployeePresentation {
    fun nameFromEmail(email: String, fallback: String): String {
        val name = email.substringBefore('@', "").substringBefore('+')
            .split(Regex("[^\\p{L}\\p{M}\\p{N}]+"))
            .filter { word -> word.any(Char::isLetter) }
            .joinToString(" ") { word -> word.lowercase(Locale.ROOT).replaceFirstChar { it.titlecase(Locale.ROOT) } }
        return name.ifBlank { fallback.trim().ifBlank { "Employee" } }
    }

    /** These UI prerequisites supplement, and never replace, fresh native and server checks. */
    fun checkInGate(model: EmployeeDashboardModel, sessionId: String?, consent: Boolean,
                    refreshRequired: Boolean = model.refreshRequired, today: String = Workday.date()): CheckInGate {
        val selected = model.events.find { it.id == sessionId }
        return when {
            selected != null && model.receipts.containsKey(selected.id) -> CheckInGate.RECORDED
            refreshRequired || model.loadedDate != today || (selected != null && selected.date != today) -> CheckInGate.REFRESH_REQUIRED
            model.events.isEmpty() -> CheckInGate.NO_SESSIONS
            !model.passkeyConfigured -> CheckInGate.PASSKEY_SETUP
            !model.passkeyRegistered -> CheckInGate.PASSKEY_ENROLLMENT
            selected == null -> CheckInGate.NO_SELECTION
            !selected.checkInOpen -> CheckInGate.SESSION_CLOSED
            !consent -> CheckInGate.STATEMENT_REQUIRED
            else -> CheckInGate.READY
        }
    }

    /** Admin summaries may include other employees. Keep only this account's first record per session. */
    fun receipts(uid: String, todaySessions: Set<String>, records: List<ReceiptRecord>): Map<String, DashboardReceipt> =
        records.filter { it.uid == uid && it.eventId in todaySessions }.groupBy { it.eventId }.mapValues { (_, entries) ->
            val first = entries.minBy { runCatching { Instant.parse(it.timestamp) }.getOrDefault(Instant.MAX) }
            DashboardReceipt(first.timestamp, first.mode, phoneVerified = first.phoneVerified, venueWifiObserved = first.venueWifiObserved, venueLocationVerified = first.venueLocationVerified, departureTime = first.departureTime, halfDayLeave = first.halfDayLeave,
                fullName = first.fullName, signedInAt = first.signedInAt)
        }
}
