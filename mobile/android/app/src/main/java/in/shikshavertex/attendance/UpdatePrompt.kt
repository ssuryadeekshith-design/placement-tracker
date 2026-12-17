package `in`.shikshavertex.attendance

import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import kotlin.math.ceil

/** When the update card may open. Attendance always comes first. */
internal enum class PromptTrigger { APP_OPEN, ATTENDANCE_SUCCESS, RESUME }

/** What the app shows for an available update right now. */
internal enum class PromptAction {
    /** The full "something new is ready" card. */
    CARD,
    /** Soft "Your update is still waiting 🎁" banner at the time the user chose. */
    WAITING_BANNER,
    /** Only the blue dot on Profile and settings and the slim banner. */
    BADGE,
    NONE,
}

internal enum class RemindChoice(val event: String) { TONIGHT("later_tonight"), MORNING("later_morning") }

internal data class PromptMemory(
    /** Workday date (yyyy-MM-dd) the card last opened for this version, or null. */
    val lastCardDay: String? = null,
    /** When the user asked to be reminded (epoch millis), or 0. */
    val remindAt: Long = 0,
    val postponed: Int = 0,
)

internal object UpdatePrompt {
    private val tonight = LocalTime.of(19, 0)
    private val lateTonight = LocalTime.of(21, 30)
    private val morning = LocalTime.of(9, 0)

    fun decide(
        available: Boolean,
        required: Boolean,
        attending: Boolean,
        trigger: PromptTrigger,
        today: String,
        now: Long,
        memory: PromptMemory,
    ): PromptAction {
        if (!available) return PromptAction.NONE
        // Never interrupt someone who is marking attendance.
        if (attending) return PromptAction.BADGE
        if (required) return if (trigger == PromptTrigger.RESUME) PromptAction.BADGE else PromptAction.CARD
        val remindDue = memory.remindAt > 0 && now >= memory.remindAt
        val cardToday = memory.lastCardDay == today
        if (trigger == PromptTrigger.ATTENDANCE_SUCCESS && !cardToday && (memory.remindAt == 0L || remindDue)) return PromptAction.CARD
        if (remindDue) return PromptAction.WAITING_BANNER
        return PromptAction.BADGE
    }

    /** "Tonight" is 7 PM, 9:30 PM when it's already evening, or two hours from now when it's later than that. */
    fun remindAt(choice: RemindChoice, now: Long, zone: ZoneId): Long {
        val current = Instant.ofEpochMilli(now).atZone(zone)
        val at = when (choice) {
            RemindChoice.TONIGHT -> when {
                current.toLocalTime().isBefore(tonight) -> current.with(tonight)
                current.toLocalTime().isBefore(lateTonight) -> current.with(lateTonight)
                else -> current.plusHours(2)
            }
            // Just after midnight, "tomorrow morning" means this morning.
            RemindChoice.MORNING -> current.toLocalDate().plusDays(if (current.hour < 5) 0 else 1).atTime(morning).atZone(zone)
        }
        return at.toInstant().toEpochMilli()
    }

    /** After three "later"s, add one honest line about why updating helps. */
    fun showPostponedNote(memory: PromptMemory) = memory.postponed >= 3

    /** A rough, honest estimate for "takes about N seconds" (download plus install), rounded to 5 s. */
    fun estimateSeconds(bytes: Long): Int {
        if (bytes <= 0) return 0
        val seconds = bytes / 500_000.0 + 6
        return (ceil(seconds / 5) * 5).toInt().coerceIn(10, 180)
    }

    fun megabytes(bytes: Long): String = if (bytes <= 0) "" else
        if (bytes < 10_000_000) String.format(java.util.Locale.ROOT, "%.1f", bytes / 1_000_000.0) else (bytes / 1_000_000).toString()

    /** First word of the person's name, for "Hey Ravi". */
    fun firstName(fullName: String): String = fullName.trim().split(Regex("\\s+")).firstOrNull()
        ?.takeIf { it.length in 2..24 && it.any(Char::isLetter) }.orEmpty()
}
