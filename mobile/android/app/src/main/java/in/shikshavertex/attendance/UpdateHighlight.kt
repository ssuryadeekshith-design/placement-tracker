package `in`.shikshavertex.attendance

import org.json.JSONObject

/** One "What's new" card: an icon and a single benefit line, optionally tied to a screen area for the tour. */
/** Who is signed in, for "Hey Ravi" and employee-vs-HR highlights. */
internal data class UpdateIdentity(val fullName: String, val hr: Boolean)

internal data class UpdateHighlight(val icon: String, val text: String, val tourTarget: String? = null)

internal object UpdateHighlights {
    /** Reads GET /app-updates/highlights; the server already filtered by employee/HR and language. */
    fun parse(json: JSONObject?): List<UpdateHighlight> {
        val list = json?.optJSONArray("highlights") ?: return emptyList()
        return (0 until list.length()).mapNotNull { index ->
            val item = list.optJSONObject(index) ?: return@mapNotNull null
            val text = item.optString("text").trim()
            if (text.isEmpty()) null else UpdateHighlight(item.optString("icon").trim().ifEmpty { "✨" }, text,
                item.optString("tourTarget").takeIf { it.isNotBlank() && it != "null" })
        }.take(4)
    }

    /** When HR wrote nothing for this release, fall back to the release notes (English only) or one friendly line. */
    fun fallback(notes: List<String>, english: Boolean, defaultLine: String): List<UpdateHighlight> {
        val lines = notes.filter(String::isNotBlank).takeIf { english && it.isNotEmpty() } ?: listOf(defaultLine)
        return lines.take(4).map { UpdateHighlight("✨", it) }
    }

    fun toJson(items: List<UpdateHighlight>): JSONObject = JSONObject().put("highlights", org.json.JSONArray().apply {
        items.forEach { put(JSONObject().put("icon", it.icon).put("text", it.text).put("tourTarget", it.tourTarget ?: JSONObject.NULL)) }
    })
}
