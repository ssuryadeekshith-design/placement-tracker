package `in`.shikshavertex.attendance

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class UpdateHighlightsTest {
    @Test fun parsesServerHighlightsAndKeepsAtMostFour() {
        val json = JSONObject("""{"highlights":[{"icon":"⚡","text":"Mark attendance 2x faster","tourTarget":"check-in"},
            {"icon":"","text":"Fixed the location issue","tourTarget":null},{"icon":"📅","text":"  "},
            {"icon":"1","text":"a"},{"icon":"2","text":"b"},{"icon":"3","text":"c"}]}""")
        val items = UpdateHighlights.parse(json)
        assertEquals(4, items.size)
        assertEquals(UpdateHighlight("⚡", "Mark attendance 2x faster", "check-in"), items[0])
        assertEquals("✨", items[1].icon)
        assertNull(items[1].tourTarget)
        assertEquals(items, UpdateHighlights.parse(UpdateHighlights.toJson(items)))
    }

    @Test fun fallsBackToReleaseNotesOrOneFriendlyLine() {
        assertEquals(listOf("A", "B"), UpdateHighlights.fallback(listOf("A", "", "B"), true, "default").map { it.text })
        assertEquals(listOf("default"), UpdateHighlights.fallback(listOf("A"), false, "default").map { it.text })
        assertEquals(listOf("default"), UpdateHighlights.fallback(emptyList(), true, "default").map { it.text })
    }
}
