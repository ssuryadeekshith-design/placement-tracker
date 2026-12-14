package `in`.shikshavertex.attendance

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.time.Instant
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale

internal data class AttendanceHistoryRow(
    val name: String,
    val email: String,
    val employeeId: String,
    val status: String,
    val checkIn: Instant?,
    val checkOut: Instant?,
    val arrival: Instant?
) {
    val employeeKey get() = email.lowercase(Locale.ROOT).ifEmpty { employeeId.ifEmpty { name } }
}

internal fun attendanceArrivals(rows: List<AttendanceHistoryRow>): List<AttendanceHistoryRow> =
    rows.filter { it.arrival != null }
        .sortedWith(compareBy({ it.arrival }, { it.name.lowercase(Locale.ROOT) }, { it.employeeKey }))
        .distinctBy { it.employeeKey }

internal class AttendanceHistory(private val api: ApiClient, private val cacheDir: File) {
    private var legacy = false

    suspend fun day(date: String): List<AttendanceHistoryRow> {
        if (!legacy) try {
            val payload = api.json("/attendance-history?date=$date")
            check(payload.getString("date") == date) { "The selected date could not be verified." }
            return payload.getJSONArray("rows").objects().map { row ->
                identity(row, row.string("name"), row.getString("status"), row.instant("checkIn"),
                    row.instant("checkOut"), row.instant("arrivedAt"))
            }
        } catch (error: ApiException) {
            if (error.status != 404) throw error
            legacy = true
        }
        val report = api.json("/attendance-report?date=$date")
        ViewerReportValidator.validate(report, date, "")
        return report.getJSONArray("rows").objects().flatMap { row ->
            val name = row.string("name")
            val entries = row.getJSONArray("checkIns").objects()
            if (entries.isEmpty()) listOf(identity(row, name, "Not marked yet", null, null, null))
            else entries.map { log ->
                val checkIn = log.instant("timestamp")
                identity(row, log.string("fullName").ifEmpty { name }, status(log), checkIn, log.instant("departureTime"),
                    log.instant("originalCheckIn") ?: checkIn?.takeUnless { log.string("method") == "committee" })
            }
        }
    }

    suspend fun excel(): ApiClient.ExcelDownload {
        if (!legacy) try {
            return api.attendanceHistoryExcel()
        } catch (error: ApiException) {
            if (error.status != 404) throw error
        }
        // The older service already protects the organization-wide log and directory with the HR claim.
        val logs = api.json("/attendance-summary").getJSONArray("logs")
        val directory = api.array("/students")
        val events = api.array("/events")
        return withContext(Dispatchers.IO) {
            val users = directory.objects().associateBy { it.string("uid") }
            val sessions = events.objects().associateBy { it.string("id") }
            val records = logs.objects().mapNotNull { log ->
                val uid = log.string("uid").ifEmpty { return@mapNotNull null }
                val user = users[uid]
                val session = sessions[log.string("eventId")]
                val date = sequenceOf(log.string("workDate"), session?.string("date"), log.instant("timestamp")?.let { Workday.date(it.toEpochMilli()) })
                    .filterNotNull().firstOrNull { candidate -> runCatching { LocalDate.parse(candidate) }.isSuccess }
                    ?: return@mapNotNull null
                val email = log.string("email").ifEmpty { user?.string("email").orEmpty() }
                val name = log.string("fullName").ifEmpty { user?.string("fullName").orEmpty() }.ifEmpty { nameFromEmail(email) }
                val checkIn = log.instant("timestamp")
                val signedInAt = log.instant("signedInAt")
                val departure = log.instant("departureTime")
                val hours = log.optLong("workedSeconds", -1L).takeIf { it >= 0 } ?: if (checkIn != null && departure != null) {
                    (departure.epochSecond - checkIn.epochSecond).takeIf { it >= 0 }
                } else null
                val verification = if (log.optBoolean("locationVerified")) {
                    if (log.optJSONObject("wifi")?.string("verification") == "approved-bssid") "Location + Wi-Fi" else "Location"
                } else ""
                listOf(date, log.string("employeeId").ifEmpty { user?.string("employeeId").orEmpty() }, name, email, status(log),
                    historyTime(checkIn), historyTime(departure), signedInAt?.let { "${Workday.date(it.toEpochMilli())} ${historyTime(it)}" }.orEmpty(),
                    historyTime(log.instant("originalCheckIn") ?: checkIn), hours?.let { String.format(Locale.ROOT, "%.2f", it / 3600.0) }.orEmpty(),
                    log.string("halfDayLeave"), session?.string("title").orEmpty(), verification,
                    log.string("hrEditedBy"), log.string("hrEditNote").ifEmpty { log.string("reason") })
            }.sortedWith(compareByDescending<List<String>> { it[0] }.thenBy { it[2].lowercase(Locale.ROOT) }.thenBy { it[5] })
            val download = File.createTempFile("attendance-history-", ".xlsx", cacheDir)
            try {
                download.outputStream().use { AttendanceHistoryWorkbook.write(it, records) }
                ApiClient.ExcelDownload(download, "Shikshavertex_Attendance_History.xlsx")
            } catch (error: Exception) {
                download.delete()
                throw error
            }
        }
    }

    private fun identity(row: JSONObject, name: String, status: String, checkIn: Instant?, checkOut: Instant?, arrival: Instant?): AttendanceHistoryRow =
        AttendanceHistoryRow(name.ifEmpty { nameFromEmail(row.string("email")) }, row.string("email"), row.string("employeeId"), status, checkIn, checkOut, arrival)

    private fun status(log: JSONObject) = if (log.string("halfDayLeave").isNotEmpty()) "Half Day"
        else log.string("dayStatus").ifEmpty { if (log.instant("timestamp") != null) "Present" else "Not marked yet" }

    private fun JSONObject.string(key: String) = if (isNull(key)) "" else optString(key)
    private fun JSONObject.instant(key: String): Instant? = runCatching { Instant.parse(string(key)) }.getOrNull()
    private fun JSONArray.objects() = List(length()) { getJSONObject(it) }
    private fun nameFromEmail(email: String): String = email.substringBefore('@').split(Regex("[^a-zA-Z0-9]+"))
        .filter(String::isNotBlank).joinToString(" ") { it.replaceFirstChar(Char::uppercaseChar) }.ifEmpty { "Name unavailable" }
}

private val historyClock = DateTimeFormatter.ofPattern("HH:mm:ss").withZone(Workday.zone)
internal fun historyTime(value: Instant?): String = value?.let(historyClock::format).orEmpty()
