package `in`.shikshavertex.attendance

import org.junit.Assert.*
import org.junit.Test

class EmployeePresentationTest {
    @Test fun workEmailSuppliesTheEmployeeName() {
        assertEquals("Surya Deekshith", EmployeePresentation.nameFromEmail("surya_deekshith@shikshavertex.in", ""))
        assertEquals("Anna Maria Rao", EmployeePresentation.nameFromEmail("ANNA-maria.rao+login@example.com", "Account Holder"))
        assertEquals("Roster Name", EmployeePresentation.nameFromEmail("007@example.com", "Roster Name"))
    }

    private val today = "2026-11-09"
    private fun model() = EmployeeDashboardModel(
        employeeName = "Alex Example", email = "alex@example.com", department = "Operations", team = "Campus",
        venue = "Sample venue", onsite = true, passkeyRegistered = true,
        passkeyConfigured = true, events = listOf(DashboardSession("daily", "Daily attendance", today)),
        receipts = emptyMap(), gpsStatus = "Not required", wifiStatus = "Not required", trackingStatus = "Off",
        canViewAll = false, isHr = false, loadedDate = today)
    private fun gate(model: EmployeeDashboardModel, session: String? = "daily", consent: Boolean = true) =
        EmployeePresentation.checkInGate(model, session, consent, today = today)

    @Test fun identityAndConsentAreRequiredBeforeTheSubmissionChecks() {
        assertEquals(CheckInGate.READY, gate(model()))
        assertEquals(CheckInGate.STATEMENT_REQUIRED, gate(model(), consent = false))
        assertEquals(CheckInGate.PASSKEY_SETUP, gate(model().copy(passkeyConfigured = false)))
        assertEquals(CheckInGate.PASSKEY_ENROLLMENT, gate(model().copy(passkeyRegistered = false)))
    }

    @Test fun failedRefreshAndDateRolloverBlockNewCheckIns() {
        assertEquals(CheckInGate.REFRESH_REQUIRED, gate(model().copy(refreshRequired = true)))
        assertEquals(CheckInGate.REFRESH_REQUIRED, gate(model().copy(loadedDate = "2026-11-08")))
        assertEquals(CheckInGate.REFRESH_REQUIRED, gate(model().copy(events = listOf(DashboardSession("daily", "Yesterday", "2026-11-08")))))
    }

    @Test fun emptyMissingAndClosedSessionsNeverPermitSubmission() {
        assertEquals(CheckInGate.NO_SESSIONS, gate(model().copy(events = emptyList())))
        assertEquals(CheckInGate.NO_SELECTION, gate(model(), session = null))
        assertEquals(CheckInGate.NO_SELECTION, gate(model(), session = "missing"))
        assertEquals(CheckInGate.SESSION_CLOSED, gate(model().copy(events = listOf(DashboardSession("daily", "Closed", today, false)))))
    }

    @Test fun locationAndConnectionAreCheckedOnSubmitNotByLockingTheDashboard() {
        val pendingChecks = model().copy(gpsStatus = "Not confirmed", wifiStatus = "Not confirmed")
        assertEquals(CheckInGate.READY, gate(pendingChecks))
        assertEquals(CheckInGate.STATEMENT_REQUIRED, gate(pendingChecks, consent = false))
    }

    @Test fun aRecordedClosedSessionKeepsItsReceiptWhenRefreshIsUnavailable() {
        val receipt = DashboardReceipt("2026-11-09T05:14:00Z", "setup", phoneVerified = true)
        val fallback = model().copy(refreshRequired = true, receipts = mapOf("daily" to receipt),
            events = listOf(DashboardSession("daily", "Daily attendance", today, false), DashboardSession("other", "Another session", today)))
        assertEquals(CheckInGate.RECORDED, gate(fallback, consent = false))
        assertEquals(receipt.timestamp, fallback.receipts["daily"]!!.timestamp)
        assertEquals(CheckInGate.REFRESH_REQUIRED, gate(fallback, session = "other"))
    }

    @Test fun keepsOwnOriginalReceiptEvenForAnAlreadyClosedSession() {
        val first = ReceiptRecord("self", "closed-today", "2026-11-08T05:00:00Z", "setup", true, false)
        val repeated = first.copy(timestamp = "2026-11-08T06:00:00Z", mode = "onsite", venueWifiObserved = true)
        val map = EmployeePresentation.receipts("self", setOf("closed-today"), listOf(repeated, first, first.copy(uid = "other", timestamp = "2026-11-08T04:00:00Z"), first.copy(eventId = "yesterday")))
        assertEquals(1, map.size)
        assertEquals(first.timestamp, map["closed-today"]!!.timestamp)
        assertEquals("setup", map["closed-today"]!!.mode)
        assertTrue(map["closed-today"]!!.phoneVerified)
        assertFalse(map["closed-today"]!!.venueWifiObserved)
    }
    @Test fun invalidTimeNeverFabricatesATimeOrAllowsAnotherCheckIn() {
        val record = ReceiptRecord("self", "today", "invalid", "legacy", false, false)
        val receipt = EmployeePresentation.receipts("self", setOf("today"), listOf(record))["today"]!!
        assertEquals("invalid", receipt.timestamp)
        assertFalse(receipt.phoneVerified)
    }
}
