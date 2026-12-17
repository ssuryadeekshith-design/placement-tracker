package `in`.shikshavertex.attendance

import android.animation.ValueAnimator
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Point
import android.graphics.Rect
import android.graphics.RectF
import android.os.SystemClock
import android.view.Gravity
import android.view.View
import android.view.ViewTreeObserver
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import androidx.activity.OnBackPressedCallback
import androidx.lifecycle.lifecycleScope
import com.google.firebase.auth.FirebaseAuth
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import org.json.JSONObject

private data class TourLesson(val id: String, val target: String? = id, val history: Boolean = false,
    val title: String? = null, val body: String? = null)

/** One step of the post-update "What's new" tour: a highlight shown next to the screen area it changed. */
internal data class WhatsNewStep(val target: String, val title: String, val body: String)
internal data class WhatsNewLabels(val guide: String, val next: String, val done: String, val skip: String, val step: (Int, Int) -> String)
private data class TourRun(val lessons: List<TourLesson>, val index: Int, val track: Boolean, val optional: Boolean = false,
    val whatsNew: WhatsNewLabels? = null) {
    val current get() = lessons.getOrNull(index)
}

/** The employee workday is native on Android, so highlight its real views. */
internal class GuidedTour(
    private val activity: MainActivity,
    private val api: ApiClient,
    private val uid: String,
    private val host: FrameLayout,
    private val findAnchor: (String) -> View?,
    private val navigate: (history: Boolean) -> Unit,
    private val wifiRequired: () -> Boolean,
    private val hasReceipt: () -> Boolean,
    private val canStart: () -> Boolean,
    private val workday: Boolean = true,
    private val role: String = "employee",
    private val legacyService: Boolean = false,
    private val onStep: (String?) -> Unit = {},
) {
    private val ui = AttendanceUi(activity)
    private val store = SecureWorkdayStore(activity)
    private val prefs = activity.getSharedPreferences("guided_tour", 0)
    private val cacheKey = "guided-tour-$uid"
    private val pendingKey = "guided-tour-pending-$uid"
    private val hiddenKey = "hide-$uid"
    private val ink = AttendanceUi.INK
    private val paper = AttendanceUi.SURFACE_SOLID
    private val soft = Color.rgb(100, 24, 48)
    private val line = AttendanceUi.BORDER
    private val bundled = activity.assets.open("attendance-guide.json").bufferedReader().use { JSONObject(it.readText()).getJSONObject(role) }
    private val extras = if (workday && role == "employee") buildList {
        add(TourLesson("office-help", "profile"))
        if (!legacyService) {
            add(TourLesson("check-out"))
            add(TourLesson("correction", history = true))
        }
    } else emptyList()
    private var data = localJson(cacheKey)?.takeIf { it.optString("role") == role }
    private var queued = localJson(pendingKey)
    private var loading: Job? = null
    private var writing: Job? = null
    private var retryAfter = 0L
    private var run: TourRun? = null
    private var attempted = false
    private var engaged = false
    private var fresh = false
    private var lastWrite: JSONObject? = null
    private var launcherDay = ""
    private var origin: View? = null
    private var anchor: View? = null
    private val dockRow = ui.row().apply { gravity = Gravity.CENTER_VERTICAL; setPadding(ui.dp(7), ui.dp(2), ui.dp(7), ui.dp(2)) }
    val dock: View get() = dockRow
    private val shade = TourShade(activity, paper)
    private val panel = object : ScrollView(activity) {
        var heightLimit = 0
        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            val heightSpec = if (heightLimit > 0) MeasureSpec.makeMeasureSpec(heightLimit, MeasureSpec.AT_MOST) else heightMeasureSpec
            super.onMeasure(widthMeasureSpec, heightSpec)
        }
    }
    private val layer = FrameLayout(activity).apply {
        visibility = View.GONE
        addView(shade, FrameLayout.LayoutParams(-1, -1))
        addView(panel, FrameLayout.LayoutParams(ui.dp(350), -2))
    }
    private var scrolledAnchor: View? = null
    private val position = ViewTreeObserver.OnPreDrawListener { if (run != null) placePanel(); true }
    private val back = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() { pause() }
    }

    init {
        host.addView(layer, FrameLayout.LayoutParams(-1, -1))
        renderDock()
        host.addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
            override fun onViewAttachedToWindow(view: View) {
                activity.onBackPressedDispatcher.addCallback(activity, back)
                host.viewTreeObserver.addOnPreDrawListener(position)
                refresh()
            }
            override fun onViewDetachedFromWindow(view: View) {
                if (host.viewTreeObserver.isAlive) host.viewTreeObserver.removeOnPreDrawListener(position)
                back.remove()
            }
        })
    }

    private fun localJson(key: String) = store.get(key)?.let { runCatching { JSONObject(it) }.getOrNull() }
    private fun content(id: String): JSONObject = data?.optJSONObject("steps")?.optJSONObject(id)
        ?.takeIf { it.optString("title").isNotBlank() && it.optString("text").isNotBlank() }
        ?: bundled.optJSONObject(id) ?: bundled.getJSONObject(if (role == "hr") "today" else "help")
    private fun dockEnabled() = data?.optBoolean("bottomTab", true) != false
    private fun status(): String {
        val server = data?.optJSONObject("progress")?.optString("status") ?: "new"
        if (server == "completed" || server == "skipped") return server
        val pending = queued?.optString("action") ?: return server
        return if (pending == "progress") "in-progress" else pending
    }
    private fun action(action: String, step: String?) = JSONObject().put("account", uid).put("action", action).put("step", step ?: JSONObject.NULL)
    private fun available() = host.isAttachedToWindow && FirebaseAuth.getInstance().currentUser?.uid == uid

    fun refresh() {
        if (!available() || loading?.isActive == true) return
        loading = activity.lifecycleScope.launch {
            try {
                val priorWrite = lastWrite
                val current = api.json("/tour")
                if (!available()) return@launch
                if (lastWrite !== priorWrite) current.put("progress", lastWrite)
                data = current.takeIf { it.optString("role") == role }
                store.put(cacheKey, data?.toString())
                fresh = data != null
                renderDock()
                tryAutomatic()
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (error: Exception) {
                if (error is ApiException && error.status in listOf(401, 403)) {
                    data = null; fresh = false; store.put(cacheKey, null); renderDock()
                }
            } finally { flush() }
        }
    }

    fun tryAutomatic() {
        if (!fresh || attempted || engaged || status() != "new" || !canStart() || !available()) return
        attempted = true
        activity.lifecycleScope.launch {
            try {
                val initial = api.json("/tour/progress", "POST", action("start", lessons().first().id))
                if (!available()) return@launch
                accept(initial.getJSONObject("progress"))
                if (initial.optBoolean("started") && !engaged && canStart()) {
                    run = TourRun(lessons(), 0, track = true)
                    present()
                }
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) { /* The launcher remains available for a manual start. */ }
        }
    }

    private fun accept(progress: JSONObject) {
        lastWrite = progress
        data?.put("progress", progress)
        store.put(cacheKey, data?.toString())
        renderDock()
    }

    private fun save(action: String, step: String?) {
        val entry = action(action, step)
        queued = entry
        store.put(pendingKey, entry.toString())
        renderDock()
        flush()
    }

    private fun flush() {
        if (data == null || !available() || queued == null || writing?.isActive == true || SystemClock.elapsedRealtime() < retryAfter) return
        writing = activity.lifecycleScope.launch {
            try {
                while (FirebaseAuth.getInstance().currentUser?.uid == uid) {
                    val entry = queued ?: break
                    val progress = api.json("/tour/progress", "POST", entry).getJSONObject("progress")
                    if (queued === entry || progress.optString("status") in listOf("completed", "skipped")) {
                        queued = null
                        store.put(pendingKey, null)
                    }
                    accept(progress)
                }
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (error: Exception) {
                if (error is ApiException && error.status in listOf(400, 403)) {
                    queued = null
                    store.put(pendingKey, null)
                } else retryAfter = SystemClock.elapsedRealtime() + 15000
            }
        }
    }

    fun tick() {
        if (launcherDay != Workday.date()) renderDock()
        flush()
    }

    private fun lessons() = buildList {
        when {
            role == "hr" -> addAll(listOf(TourLesson("session-reports", "reports"), TourLesson("session-controls", "approvals"), TourLesson("approvals", "approvals")))
            workday -> addAll(listOf(TourLesson("profile"), TourLesson("profile-photo", "profile-settings"), TourLesson("passkey", "profile-settings"), TourLesson("check-in"), TourLesson("confirmation"), TourLesson("history")))
            else -> addAll(listOf(TourLesson("profile"), TourLesson("session-check-in", "check-in"), TourLesson("session-history", "history")))
        }
        if (dockEnabled() && role != "hr") add(TourLesson("help"))
    }

    fun open(replay: Boolean = false) {
        engaged = true
        origin = activity.currentFocus
        val items = lessons()
        val track = !replay && status() in listOf("new", "in-progress")
        val lastStep = queued?.optString("step") ?: data?.optJSONObject("progress")?.optString("step")
        val index = if (!track) 0 else items.indexOfFirst { it.id == lastStep }.coerceAtLeast(0)
        run = TourRun(items, index, track)
        if (track) save("progress", items[index].id)
        present()
    }

    /** Mini tour after an update. Untracked: it never changes the onboarding tour's saved progress. */
    fun openWhatsNew(steps: List<WhatsNewStep>, labels: WhatsNewLabels): Boolean {
        val lessons = steps.mapIndexed { index, step -> TourLesson("whats-new-$index", step.target, title = step.title, body = step.body) }
            .filter { lesson -> lesson.target?.let(findAnchor)?.isShown == true }
        if (lessons.isEmpty() || run != null) return false
        engaged = true
        origin = activity.currentFocus
        run = TourRun(lessons, 0, track = false, optional = true, whatsNew = labels)
        present()
        return true
    }

    fun interrupt() {
        engaged = true
        pause(false)
    }

    private fun pause(restoreFocus: Boolean = true) {
        if (run == null) return
        run = null
        anchor = null
        scrolledAnchor = null
        onStep(null)
        back.isEnabled = false
        layer.visibility = View.GONE
        if (restoreFocus) {
            val launcher = (0 until dockRow.childCount).map(dockRow::getChildAt).firstOrNull { it is Button && it.isShown }
            (origin?.takeIf { it.isAttachedToWindow } ?: launcher)?.requestFocus()
        }
    }

    private fun move(delta: Int) {
        val current = run ?: return
        val next = current.copy(index = (current.index + delta).coerceIn(0, current.lessons.size))
        if (current.whatsNew != null && next.index >= current.lessons.size) { pause(); navigate(false); return }
        if (next.track) next.current?.let { save("progress", it.id) }
        run = next
        present()
    }

    private fun finish(status: String, extra: TourLesson? = null) {
        val current = run ?: return
        if (current.track) save(status, (current.current ?: current.lessons.lastOrNull())?.id)
        if (extra == null) pause()
        else { run = TourRun(listOf(extra), 0, track = false, optional = true); present() }
    }

    private fun renderDock() {
        launcherDay = Workday.date()
        dockRow.removeAllViews()
        dockRow.visibility = if (dockEnabled()) View.VISIBLE else View.GONE
        if (dockRow.visibility != View.VISIBLE) return
        if (prefs.getString(hiddenKey, null) == launcherDay) {
            dockRow.setBackgroundColor(Color.TRANSPARENT)
            dockRow.addView(button("?") { open() }.apply { contentDescription = "Open guided tour" })
            return
        }
        dockRow.setBackgroundColor(soft)
        val message = ui.text(if (role == "hr") "HR guide" else "Attendance guide", 12f, ink, true)
        dockRow.addView(message, LinearLayout.LayoutParams(0, -2, 1f))
        dockRow.addView(button(if (status() == "in-progress") "Resume tour" else "Show me", primary = true) { open() })
        dockRow.addView(button("✕") {
            prefs.edit().putString(hiddenKey, Workday.date()).apply()
            renderDock()
        }.apply { contentDescription = "Hide for today" })
    }

    private fun present() {
        var current = run ?: return
        val step = current.current
        scrolledAnchor = null
        if (step != null) {
            navigate(step.history)
            onStep(step.id)
            anchor = target(step)
            if (anchor == null) {
                current = current.copy(lessons = current.lessons.toMutableList().apply { removeAt(current.index) })
                run = current
                present()
                return
            }
        } else {
            anchor = null
            onStep(null)
        }

        val card = ui.column().apply {
            setPadding(ui.dp(14), ui.dp(7), ui.dp(14), ui.dp(12))
            background = ui.rounded(paper, line, 14)
        }
        val top = ui.row().apply { gravity = Gravity.CENTER_VERTICAL }
        val labels = current.whatsNew
        val guideName = labels?.guide ?: if (role == "hr") "HR guide" else "Attendance guide"
        val count = if (step == null) guideName else "$guideName · ${labels?.step?.invoke(current.index + 1, current.lessons.size) ?: "${current.index + 1} of ${current.lessons.size}"}"
        top.addView(ui.text(count, 12f, ink, true), LinearLayout.LayoutParams(0, -2, 1f))
        top.addView(button("✕") { pause() }.apply { contentDescription = "Pause tour" })
        card.addView(top)
        val title = if (step == null) "Guide complete" else step.title ?: content(step.id).getString("title")
        val heading = ui.text(title, 19f, ink, true).apply { isFocusableInTouchMode = true; setAccessibilityHeading(true) }
        card.addView(heading)
        if (step?.body != null) {
            card.addView(ui.text(step.body, 14f, ink).apply { setPadding(0, ui.dp(7), 0, ui.dp(9)) })
        } else if (step != null) {
            val copy = when {
                step.id == "check-in" && legacyService -> "check-in-legacy"
                step.id == "check-in" && wifiRequired() -> "check-in-wifi"
                step.id == "office-help" && !wifiRequired() -> "location-help"
                else -> step.id
            }
            card.addView(ui.text(content(copy).getString("text"), 14f, ink).apply {
                setPadding(0, ui.dp(7), 0, ui.dp(9))
            })
            if (step.id == "confirmation" && !hasReceipt()) card.addView(ui.text("✓  Example · Attendance marked\n    4 Nov · 9:02 AM IST", 13f, ink, true).apply {
                background = ui.rounded(soft, line, 10)
                setPadding(ui.dp(9), ui.dp(6), ui.dp(9), ui.dp(6))
            })
        } else if (!current.optional) extras.forEach { extra ->
            card.addView(button(content(extra.id).getString("title")) { finish("completed", extra) })
        }

        val controls = ui.row().apply { gravity = Gravity.CENTER_VERTICAL }
        if (labels != null) {
            controls.addView(button(labels.skip) { pause(); navigate(false) }, LinearLayout.LayoutParams(0, -2, 1f))
            val last = current.index >= current.lessons.size - 1
            controls.addView(button(if (last) labels.done else labels.next, true) { move(1) }, LinearLayout.LayoutParams(0, -2, 1f))
        } else {
        controls.addView(button("Back") { move(-1) }.apply { isEnabled = current.index > 0 }, LinearLayout.LayoutParams(0, -2, 1f))
        if (step != null) controls.addView(button("Skip tour") { finish("skipped") }, LinearLayout.LayoutParams(0, -2, 1.35f))
        controls.addView(if (step == null) button("Finish", true) { finish("completed") } else button("Next", true) { move(1) }, LinearLayout.LayoutParams(0, -2, 1f))
        }
        card.addView(controls)
        panel.removeAllViews()
        panel.addView(card)
        panel.scrollTo(0, 0)
        layer.visibility = View.VISIBLE
        back.isEnabled = true
        if (ValueAnimator.areAnimatorsEnabled()) {
            panel.alpha = .7f
            panel.animate().alpha(1f).setDuration(160).start()
        }
        heading.requestFocus()
        val announcement = listOf(count, title, if (step == null) "" else step.body ?: content(step.id).getString("text"))
            .filter { it.isNotBlank() }.joinToString(". ")
        panel.announceForAccessibility(announcement)
    }

    private fun target(step: TourLesson): View? = when (step.id) {
        "help" -> if (dockRow.isShown) (0 until dockRow.childCount).map(dockRow::getChildAt).firstOrNull { it is Button } else null
        "check-out" -> findAnchor("check-out") ?: findAnchor("profile")
        else -> step.target?.let(findAnchor)?.takeIf { it.isShown }
    }

    private fun placePanel() {
        if (layer.width == 0 || layer.height == 0) return
        val margin = ui.dp(12)
        val gap = ui.dp(12)
        val width = minOf(ui.dp(368), layer.width - margin * 2)
        if (width < ui.dp(44)) return
        val step = run?.current
        val nextAnchor = step?.let(::target)
        if (nextAnchor !== anchor) anchor = nextAnchor
        if (nextAnchor != null && nextAnchor !== scrolledAnchor && nextAnchor.isLaidOut && nextAnchor.height > 0) {
            scrolledAnchor = nextAnchor
            nextAnchor.requestRectangleOnScreen(Rect(0, 0, nextAnchor.width, nextAnchor.height), true)
        }
        val rectangle = Rect()
        val hole = if (anchor?.getGlobalVisibleRect(rectangle) == true && !rectangle.isEmpty) {
            val offset = Point()
            layer.getGlobalVisibleRect(Rect(), offset)
            rectangle.offset(-offset.x, -offset.y)
            RectF(rectangle).apply { inset(-ui.dp(4).toFloat(), -ui.dp(4).toFloat()) }
        } else null
        val above = (hole?.top?.toInt() ?: 0) - gap - margin
        val below = layer.height - (hole?.bottom?.toInt() ?: layer.height) - gap - margin
        val underneath = below >= ui.dp(235) || below >= above
        val available = if (underneath) below else above
        val anchored = hole != null && available >= ui.dp(132)
        val height = (if (anchored) available else layer.height - margin * 2).coerceAtLeast(1)
        if (panel.layoutParams.width != width || panel.heightLimit != height) {
            panel.heightLimit = height
            panel.layoutParams = FrameLayout.LayoutParams(width, -2)
        }
        panel.translationX = ((hole?.centerX() ?: layer.width / 2f) - width / 2f).coerceIn(margin.toFloat(), (layer.width - width - margin).toFloat())
        panel.translationY = if (anchored) {
            if (underneath) hole!!.bottom + gap else hole!!.top - gap - panel.height
        } else maxOf(margin.toFloat(), (layer.height - panel.height) / 2f)
        shade.update(hole, step?.id == "confirmation", RectF(panel.translationX, panel.translationY,
            panel.translationX + width, panel.translationY + panel.height), if (anchored) underneath else null)
    }

    private fun button(text: String, primary: Boolean = false, onClick: () -> Unit) = Button(activity).apply {
        this.text = text
        isAllCaps = false
        minWidth = ui.dp(44); minHeight = ui.dp(44)
        minimumWidth = ui.dp(44); minimumHeight = ui.dp(44)
        setTextColor(ink)
        textSize = 13f
        setPadding(ui.dp(5), ui.dp(4), ui.dp(5), ui.dp(4))
        background = ui.rounded(paper, if (primary) AttendanceUi.ACCENT else line, 8)
        setOnClickListener { onClick() }
    }
}

private class TourShade(context: android.content.Context, private val paper: Int) : View(context) {
    private val ink = Paint(Paint.ANTI_ALIAS_FLAG)
    private val path = Path()
    private val arrow = resources.displayMetrics.density * 8
    private var hole: RectF? = null
    private var circle = false
    private var panel = RectF()
    private var underneath: Boolean? = null

    init { importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO }

    fun update(target: RectF?, round: Boolean, card: RectF, below: Boolean?) {
        if (hole == target && circle == round && panel == card && underneath == below) return
        hole = target; circle = round; panel = card; underneath = below
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val target = hole
        val radius = if (circle && target != null) target.width() / 2 else arrow
        ink.style = Paint.Style.FILL
        ink.color = 0xc4171717.toInt()
        path.reset()
        path.fillType = Path.FillType.EVEN_ODD
        path.addRect(0f, 0f, width.toFloat(), height.toFloat(), Path.Direction.CW)
        if (target != null) path.addRoundRect(target, radius, radius, Path.Direction.CW)
        canvas.drawPath(path, ink)
        if (target == null) return
        ink.style = Paint.Style.STROKE
        ink.strokeWidth = arrow * .55f
        ink.color = 0x70b0b0b0
        canvas.drawRoundRect(target, radius, radius, ink)
        ink.strokeWidth = arrow * .25f
        ink.color = Color.WHITE
        canvas.drawRoundRect(target, radius, radius, ink)

        val below = underneath ?: return
        val x = target.centerX().coerceIn(panel.left + arrow * 2, panel.right - arrow * 2)
        val y = if (below) panel.top + 1 else panel.bottom - 1
        path.reset()
        path.moveTo(x - arrow, y)
        path.lineTo(x, y + if (below) -arrow else arrow)
        path.lineTo(x + arrow, y)
        path.close()
        ink.style = Paint.Style.FILL
        ink.color = paper
        canvas.drawPath(path, ink)
    }
}
