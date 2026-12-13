package `in`.shikshavertex.attendance

import android.animation.ValueAnimator
import android.content.res.Configuration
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

private data class TourLesson(val id: String, val target: String = id, val history: Boolean = false)
private data class TourRun(val lessons: List<TourLesson>, val index: Int, val track: Boolean, val optional: Boolean = false) {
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
    private val previewSteps: Map<String, Pair<String, String>>? = null,
) {
    private val ui = AttendanceUi(activity)
    private val store = SecureWorkdayStore(activity)
    private val prefs = activity.getSharedPreferences("guided_tour", 0)
    private val cacheKey = "guided-tour-$uid"
    private val pendingKey = "guided-tour-pending-$uid"
    private val hiddenKey = if (previewSteps == null) "hide-$uid" else "hide-preview-$uid"
    private val dark = activity.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    private val ink = if (dark) 0xffedf5ff.toInt() else 0xff152a4c.toInt()
    private val paper = if (dark) 0xff172641.toInt() else Color.WHITE
    private val soft = if (dark) 0xff1f3355.toInt() else 0xffedf4ff.toInt()
    private val line = if (dark) 0xff435f8b.toInt() else 0xffc9dcfa.toInt()
    private val blue = 0xff2355b5.toInt()
    private val extras = if (workday && previewSteps == null) listOf(TourLesson("office-help", "profile"), TourLesson("check-out"), TourLesson("correction", history = true)) else emptyList()
    private var data = if (previewSteps == null) localJson(cacheKey)?.takeIf { it.optString("role") == role } else null
    private var queued = if (previewSteps == null) localJson(pendingKey) else null
    private var loading: Job? = null
    private var writing: Job? = null
    private var retryAfter = 0L
    private var run: TourRun? = null
    private var attempted = false
    private var engaged = false
    private var waitingToOpen: Boolean? = null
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
    private fun content(id: String) = data?.optJSONObject("steps")?.optJSONObject(id)
    private fun lessonTitle(id: String) = previewSteps?.get(id)?.first ?: content(id)?.optString("title").orEmpty()
    private fun lessonCopy(id: String) = previewSteps?.get(id)?.second ?: content(id)?.optString("text").orEmpty()
    private fun dockEnabled() = previewSteps != null || data?.optBoolean("bottomTab") == true
    private fun status(): String {
        val server = data?.optJSONObject("progress")?.optString("status") ?: "new"
        if (server == "completed" || server == "skipped") return server
        val pending = queued?.optString("action") ?: return server
        return if (pending == "progress") "in-progress" else pending
    }
    private fun action(action: String, step: String?) = JSONObject().put("account", uid).put("action", action).put("step", step ?: JSONObject.NULL)
    private fun available() = host.isAttachedToWindow && FirebaseAuth.getInstance().currentUser?.uid == uid

    fun refresh() {
        if (previewSteps != null || !available() || loading?.isActive == true) return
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
                val requested = waitingToOpen
                waitingToOpen = null
                if (requested != null && data != null) open(requested) else tryAutomatic()
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (error: Exception) {
                if (waitingToOpen != null && available()) {
                    waitingToOpen = null
                    android.widget.Toast.makeText(activity, "Connect to the server and reopen the guide.", android.widget.Toast.LENGTH_SHORT).show()
                }
                if (error is ApiException && error.status in listOf(401, 403)) {
                    data = null; fresh = false; store.put(cacheKey, null); pause(false); renderDock()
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
        if (!available() || queued == null || writing?.isActive == true || SystemClock.elapsedRealtime() < retryAfter) return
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
            workday -> addAll(listOf(TourLesson("profile"), TourLesson("check-in"), TourLesson("confirmation"), TourLesson("history")))
            role == "hr" -> addAll(listOf(TourLesson("session-reports", "reports"), TourLesson("approvals")))
            else -> addAll(listOf(TourLesson("profile"), TourLesson("session-check-in", "check-in"), TourLesson("session-history", "history")))
        }
        if (dockEnabled()) add(TourLesson("help"))
    }

    fun open(replay: Boolean = false) {
        engaged = true
        origin = activity.currentFocus
        if (previewSteps == null && data == null) {
            waitingToOpen = replay
            refresh()
            return
        }
        val items = lessons()
        val track = previewSteps == null && status() in listOf("new", "in-progress")
        val lastStep = queued?.optString("step") ?: data?.optJSONObject("progress")?.optString("step")
        val index = if (replay || !track) 0 else items.indexOfFirst { it.id == lastStep }.coerceAtLeast(0)
        run = TourRun(items, index, track)
        if (track) save("progress", items[index].id)
        present()
    }

    fun interrupt() {
        engaged = true
        pause(false)
    }

    private fun pause(restoreFocus: Boolean = true) {
        if (run == null) return
        run = null
        anchor = null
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
        val message = ui.text("💡 Want to know how to use the application?", 12f, ink)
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
        if (step != null) {
            navigate(step.history)
            anchor = target(step)
            if (anchor == null) {
                current = current.copy(lessons = current.lessons.toMutableList().apply { removeAt(current.index) })
                run = current
                present()
                return
            }
            host.post {
                anchor?.let { view -> view.requestRectangleOnScreen(Rect(0, 0, view.width, view.height), true) }
            }
        } else anchor = null

        val card = ui.column().apply {
            setPadding(ui.dp(14), ui.dp(7), ui.dp(14), ui.dp(12))
            background = ui.rounded(paper, line, 14)
        }
        val top = ui.row().apply { gravity = Gravity.CENTER_VERTICAL }
        val count = if (step == null) "" else "${current.index + 1} of ${current.lessons.size}"
        top.addView(ui.text(count, 12f, ink, true), LinearLayout.LayoutParams(0, -2, 1f))
        top.addView(button("✕") { pause() }.apply { contentDescription = "Pause tour" })
        card.addView(top)
        val title = if (step == null) "You’re all set! 🎉" else lessonTitle(step.id)
        val heading = ui.text(title, 19f, ink, true).apply { isFocusableInTouchMode = true; setAccessibilityHeading(true) }
        card.addView(heading)
        if (step != null) {
            val copyKey = when {
                step.id == "check-in" && wifiRequired() -> "check-in-wifi"
                step.id == "office-help" && !wifiRequired() -> "location-help"
                else -> step.id
            }
            card.addView(ui.text(lessonCopy(copyKey), 14f, ink).apply {
                setPadding(0, ui.dp(7), 0, ui.dp(9))
            })
            if (step.id == "confirmation" && !hasReceipt()) card.addView(ui.text("✓  Example · Attendance marked\n    4 Nov · 9:02 AM IST", 13f, ink, true).apply {
                background = ui.rounded(soft, blue, 10)
                setPadding(ui.dp(9), ui.dp(6), ui.dp(9), ui.dp(6))
            })
        } else if (!current.optional) extras.forEach { extra ->
            card.addView(button(lessonTitle(extra.id)) { finish("completed", extra) })
        }

        val controls = ui.row().apply { gravity = Gravity.CENTER_VERTICAL }
        controls.addView(button("Back") { move(-1) }.apply { isEnabled = current.index > 0 }, LinearLayout.LayoutParams(0, -2, 1f))
        if (step != null) controls.addView(button("Skip tour") { finish("skipped") }, LinearLayout.LayoutParams(0, -2, 1.35f))
        controls.addView(if (step == null) button("Finish", true) { finish("completed") } else button("Next", true) { move(1) }, LinearLayout.LayoutParams(0, -2, 1f))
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
        val announcement = listOf(count, title, if (step == null) "" else lessonCopy(step.id))
            .filter { it.isNotBlank() }.joinToString(". ")
        panel.announceForAccessibility(announcement)
    }

    private fun target(step: TourLesson): View? = when (step.id) {
        "help" -> dockRow.takeIf { it.visibility == View.VISIBLE }
        "check-out" -> findAnchor(step.target) ?: findAnchor("profile")
        else -> findAnchor(step.target)?.takeIf { it.isShown }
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
        setTextColor(if (primary) Color.WHITE else ink)
        textSize = 13f
        setPadding(ui.dp(5), ui.dp(4), ui.dp(5), ui.dp(4))
        background = ui.rounded(if (primary) blue else paper, line, 8)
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
        ink.color = 0xc408172d.toInt()
        path.reset()
        path.fillType = Path.FillType.EVEN_ODD
        path.addRect(0f, 0f, width.toFloat(), height.toFloat(), Path.Direction.CW)
        if (target != null) path.addRoundRect(target, radius, radius, Path.Direction.CW)
        canvas.drawPath(path, ink)
        if (target == null) return
        ink.style = Paint.Style.STROKE
        ink.strokeWidth = arrow * .55f
        ink.color = 0x706bb3ff
        canvas.drawRoundRect(target, radius, radius, ink)
        ink.strokeWidth = arrow * .25f
        ink.color = 0xff9dceff.toInt()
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
