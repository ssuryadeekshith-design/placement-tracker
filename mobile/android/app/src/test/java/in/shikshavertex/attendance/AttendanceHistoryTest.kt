package `in`.shikshavertex.attendance

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.time.Instant
import java.util.zip.ZipInputStream
import javax.xml.parsers.DocumentBuilderFactory

class AttendanceHistoryTest {
    @Test fun arrivalsShowFirstEmployeeCheckInInIndiaTime() {
        fun row(name: String, email: String, time: String?) =
            AttendanceHistoryRow(name, email, "", "Present", time?.let(Instant::parse), null, time?.let(Instant::parse))
        val alex = row("Alex", "alex@example.org", "2026-12-14T05:35:42Z")
        val bea = row("Bea", "bea@example.org", "2026-12-14T05:31:00Z")
        val lateBea = row("Bea", "BEA@example.org", "2026-12-14T09:35:00Z")
        val noArrival = row("Charlie", "charlie@example.org", null)

        assertEquals(listOf(bea, alex), attendanceArrivals(listOf(lateBea, noArrival, alex, bea)))
        assertEquals("11:01:00", historyTime(bea.arrival))
    }

    @Test fun offlineWorkbookUsesSafeTextCellsAndPreservesNumericHours() {
        val output = ByteArrayOutputStream()
        AttendanceHistoryWorkbook.write(output, listOf(listOf("2026-12-14", "SV001", "=Asha & <B>", "asha@example.org",
            "Present", "11:00:00", "19:30:00", "", "11:00:00", "8.50", "", "", "", "", "")))

        val parts = mutableMapOf<String, ByteArray>()
        ZipInputStream(ByteArrayInputStream(output.toByteArray())).use { zip ->
            var entry = zip.nextEntry
            while (entry != null) {
                parts[entry.name] = zip.readBytes()
                entry = zip.nextEntry
            }
        }
        assertEquals(5, parts.size)
        val sheet = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(
            ByteArrayInputStream(parts.getValue("xl/worksheets/sheet1.xml")))
        assertEquals("=Asha & <B>", sheet.getElementsByTagName("t").item(17).textContent)
        assertEquals("8.50", sheet.getElementsByTagName("v").item(0).textContent)
        assertFalse(sheet.getElementsByTagName("f").length > 0)
        assertEquals("A1:O2", sheet.getElementsByTagName("autoFilter").item(0).attributes.getNamedItem("ref").nodeValue)
    }
}
