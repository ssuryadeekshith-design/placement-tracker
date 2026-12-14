package `in`.shikshavertex.attendance

import java.io.OutputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/** A small Office Open XML workbook for deployments that predate the server's history export. */
internal object AttendanceHistoryWorkbook {
    private const val SHEET = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    private const val REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    private const val PACKAGE_REL = "http://schemas.openxmlformats.org/package/2006/relationships"
    private val columns = listOf("Date", "Employee ID", "Employee", "Email", "Status", "Check-in (IST)", "Check-out (IST)",
        "Sign-in timestamp (IST)", "Original check-in (IST)", "Hours worked", "Half-day leave", "Session", "Verification", "Edited by HR", "Note")
    private val widths = listOf(14, 16, 27, 39, 18, 18, 18, 25, 24, 15, 16, 25, 22, 23, 45)

    fun write(output: OutputStream, rows: List<List<String>>) {
        ZipOutputStream(output).use { zip ->
            fun part(path: String, xml: String) {
                zip.putNextEntry(ZipEntry(path))
                zip.write(xml.toByteArray(Charsets.UTF_8))
                zip.closeEntry()
            }
            part("[Content_Types].xml", """
                <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
                  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
                  <Default Extension="xml" ContentType="application/xml"/>
                  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
                  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
                </Types>
            """.trimIndent())
            part("_rels/.rels", """
                <Relationships xmlns="$PACKAGE_REL"><Relationship Id="rId1" Type="$REL/officeDocument" Target="xl/workbook.xml"/></Relationships>
            """.trimIndent())
            part("xl/workbook.xml", """
                <workbook xmlns="$SHEET" xmlns:r="$REL"><sheets><sheet name="Attendance History" sheetId="1" r:id="rId1"/></sheets></workbook>
            """.trimIndent())
            part("xl/_rels/workbook.xml.rels", """
                <Relationships xmlns="$PACKAGE_REL"><Relationship Id="rId1" Type="$REL/worksheet" Target="worksheets/sheet1.xml"/></Relationships>
            """.trimIndent())
            zip.putNextEntry(ZipEntry("xl/worksheets/sheet1.xml"))
            val writer = zip.bufferedWriter(Charsets.UTF_8)
            writer.write("""<worksheet xmlns="$SHEET"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>""")
            widths.forEachIndexed { index, width ->
                writer.write("""<col min="${index + 1}" max="${index + 1}" width="$width" customWidth="1"/>""")
            }
            writer.write("</cols><sheetData>")
            fun row(number: Int, values: List<String>) {
                writer.write("""<row r="$number">""")
                values.forEachIndexed { index, value ->
                    val coordinate = "${'A' + index}$number"
                    if (number > 1 && index == 9 && value.toDoubleOrNull()?.isFinite() == true) {
                        writer.write("""<c r="$coordinate"><v>$value</v></c>""")
                    } else {
                        writer.write("""<c r="$coordinate" t="inlineStr"><is><t xml:space="preserve">${xmlText(value)}</t></is></c>""")
                    }
                }
                writer.write("</row>")
            }
            row(1, columns)
            rows.forEachIndexed { index, values -> row(index + 2, values) }
            writer.write("""</sheetData><autoFilter ref="A1:O${rows.size + 1}"/></worksheet>""")
            writer.flush()
            zip.closeEntry()
        }
    }

    private fun xmlText(value: String): String = buildString {
        for (char in value) when (char) {
            '&' -> append("&amp;")
            '<' -> append("&lt;")
            '>' -> append("&gt;")
            '\t', '\n', '\r' -> append(char)
            in '\u0020'..'\uFFFD' -> append(char)
        }
    }
}
