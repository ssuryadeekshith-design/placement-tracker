package `in`.shikshavertex.attendance

import org.json.JSONArray
import org.json.JSONObject
import java.time.YearMonth

/** Presents authorized session records in the daily screen while the server still uses sessions. */
class LegacyDailyAttendance(
    private val api: ApiClient,
    private val uid: String,
    private val venue: JSONObject,
    private val passkey: suspend (String) -> String,
) {
    private data class Records(val events: List<JSONObject>, val logs: List<JSONObject>)

    private suspend fun load(): Records {
        val events = api.array("/events")
        val logs = api.json("/attendance-summary").getJSONArray("logs")
        return Records((0 until events.length()).map(events::getJSONObject),
            (0 until logs.length()).map(logs::getJSONObject).filter { it.optString("uid") == uid })
    }

    suspend fun today(): JSONObject {
        val records = load()
        val profile = try { api.json("/workday/photo") }
        catch (error: ApiException) { if (error.status == 404) JSONObject() else throw error }
        val now = System.currentTimeMillis()
        val date = Workday.date(now)
        val events = records.events.filter { it.optString("date") == date }
        val ids = events.map { it.getString("id") }.toSet()
        val receipt = records.logs.filter { it.optString("eventId") in ids }.minByOrNull { it.getString("timestamp") }
        val event = events.firstOrNull { it.optBoolean("checkInOpen") }
        val offices = JSONArray()
        if (venue.optBoolean("configured")) offices.put(JSONObject(venue.toString()).put("requireWifi", true))
        return JSONObject().put("date", date).put("serverTime", now).put("receivedAt", now)
            .apply { if (profile.optBoolean("configured")) put("photo", profile.opt("photo") ?: JSONObject.NULL) }
            .put("offices", offices).put("eventId", event?.getString("id") ?: JSONObject.NULL)
            .put("record", receipt?.let { record(it, date) } ?: JSONObject.NULL)
    }

    suspend fun mark(eventId: String, freshLocation: suspend () -> JSONObject): JSONObject {
        val proof = passkey(eventId)
        val body = JSONObject().put("eventId", eventId).put("location", freshLocation()).put("biometricProof", proof)
        val result = api.json("/attendance", "POST", body).getJSONObject("attendance")
        check(result.getString("uid") == uid && result.getString("eventId") == eventId) { "Could not confirm this check-in. Refresh attendance." }
        return record(result, Workday.date())
    }

    suspend fun history(month: YearMonth): JSONObject {
        val records = load()
        val eventDates = records.events.associate { it.getString("id") to it.getString("date") }
        val logsByDate = records.logs.groupBy { eventDates[it.optString("eventId")] }
        val days = (1..month.lengthOfMonth()).map { index ->
            val date = month.atDay(index).toString()
            val log = logsByDate[date]?.minByOrNull { it.getString("timestamp") }
            if (log == null) JSONObject().put("date", date).put("status", "") else record(log, date)
        }
        val present = days.count { it.optString("status") == "Present" }
        return JSONObject().put("days", JSONArray(days)).put("summary", JSONObject().put("present", present))
    }

    private fun record(log: JSONObject, date: String): JSONObject = JSONObject().put("date", date)
        .put("checkIn", log.getString("timestamp")).put("checkOut", log.opt("departureTime") ?: JSONObject.NULL)
        .put("halfDayLeave", log.opt("halfDayLeave") ?: JSONObject.NULL)
        .put("status", "Present")
        .put("checkInVerification", if (log.optBoolean("locationVerified")) {
            if (log.optJSONObject("wifi") != null) "Verified via Location + Wi-Fi" else "Verified via Location"
        } else JSONObject.NULL)
}
