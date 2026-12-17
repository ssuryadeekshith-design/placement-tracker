package `in`.shikshavertex.attendance

import java.time.ZoneId
import java.time.ZonedDateTime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UpdatePromptTest {
    private val zone = ZoneId.of("Asia/Kolkata")
    private fun at(hour: Int, minute: Int = 0, day: Int = 17) = ZonedDateTime.of(2026, 12, day, hour, minute, 0, 0, zone).toInstant().toEpochMilli()
    private val today = "2026-12-17"
    private fun decide(trigger: PromptTrigger, memory: PromptMemory = PromptMemory(), required: Boolean = false, attending: Boolean = false, now: Long = at(10)) =
        UpdatePrompt.decide(true, required, attending, trigger, today, now, memory)

    @Test fun cardOnlyAfterAttendanceSuccessAndOncePerDay() {
        assertEquals(PromptAction.BADGE, decide(PromptTrigger.APP_OPEN))
        assertEquals(PromptAction.BADGE, decide(PromptTrigger.RESUME))
        assertEquals(PromptAction.CARD, decide(PromptTrigger.ATTENDANCE_SUCCESS))
        assertEquals(PromptAction.BADGE, decide(PromptTrigger.ATTENDANCE_SUCCESS, PromptMemory(lastCardDay = today)))
        assertEquals(PromptAction.CARD, decide(PromptTrigger.ATTENDANCE_SUCCESS, PromptMemory(lastCardDay = "2026-12-16")))
        assertEquals(PromptAction.NONE, UpdatePrompt.decide(false, false, false, PromptTrigger.ATTENDANCE_SUCCESS, today, at(10), PromptMemory()))
    }

    @Test fun neverDuringAttendanceMarkingEvenWhenRequired() {
        assertEquals(PromptAction.BADGE, decide(PromptTrigger.ATTENDANCE_SUCCESS, attending = true))
        assertEquals(PromptAction.BADGE, decide(PromptTrigger.APP_OPEN, required = true, attending = true))
    }

    @Test fun requiredUpdateMayOpenRightAfterTheAppOpens() {
        assertEquals(PromptAction.CARD, decide(PromptTrigger.APP_OPEN, required = true))
        assertEquals(PromptAction.CARD, decide(PromptTrigger.ATTENDANCE_SUCCESS, PromptMemory(lastCardDay = today), required = true))
        assertEquals(PromptAction.BADGE, decide(PromptTrigger.RESUME, required = true))
    }

    @Test fun remindLaterWaitsForTheChosenTimeThenShowsTheWaitingBanner() {
        val tonight = UpdatePrompt.remindAt(RemindChoice.TONIGHT, at(10), zone)
        assertEquals(at(19), tonight)
        val memory = PromptMemory(remindAt = tonight, postponed = 1)
        assertEquals(PromptAction.BADGE, decide(PromptTrigger.APP_OPEN, memory, now = at(18)))
        assertEquals(PromptAction.BADGE, decide(PromptTrigger.ATTENDANCE_SUCCESS, memory, now = at(18)))
        assertEquals(PromptAction.WAITING_BANNER, decide(PromptTrigger.APP_OPEN, memory, now = at(19, 5)))
        assertEquals(PromptAction.CARD, decide(PromptTrigger.ATTENDANCE_SUCCESS, memory, now = at(19, 5)))
        assertEquals(PromptAction.WAITING_BANNER, decide(PromptTrigger.ATTENDANCE_SUCCESS, memory.copy(lastCardDay = today), now = at(19, 5)))
    }

    @Test fun reminderTimesAreSensible() {
        assertEquals(at(21, 30), UpdatePrompt.remindAt(RemindChoice.TONIGHT, at(20), zone))
        assertEquals(at(0, day = 18), UpdatePrompt.remindAt(RemindChoice.TONIGHT, at(22), zone))
        assertEquals(at(9, day = 18), UpdatePrompt.remindAt(RemindChoice.MORNING, at(10), zone))
        assertEquals(at(9), UpdatePrompt.remindAt(RemindChoice.MORNING, at(0, 30), zone))
    }

    @Test fun postponedNoteAfterThreeLaters() {
        assertFalse(UpdatePrompt.showPostponedNote(PromptMemory(postponed = 2)))
        assertTrue(UpdatePrompt.showPostponedNote(PromptMemory(postponed = 3)))
    }

    @Test fun sizeTimeAndNameHelpers() {
        assertEquals(30, UpdatePrompt.estimateSeconds(12_000_000))
        assertEquals(0, UpdatePrompt.estimateSeconds(0))
        assertEquals(180, UpdatePrompt.estimateSeconds(900_000_000))
        assertEquals("12", UpdatePrompt.megabytes(12_400_000))
        assertEquals("8.6", UpdatePrompt.megabytes(8_600_000))
        assertEquals("Ravi", UpdatePrompt.firstName("  Ravi   Kumar "))
        assertEquals("", UpdatePrompt.firstName(""))
        assertEquals("", UpdatePrompt.firstName("R"))
    }
}
