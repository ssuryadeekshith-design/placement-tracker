package `in`.shikshavertex.attendance

import android.animation.ValueAnimator
import android.app.Dialog
import android.content.Context
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.animation.DecelerateInterpolator
import android.view.animation.LinearInterpolator
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.random.Random

/** Colours and motion settings shared by the update card, its progress and the celebration. */
internal class UpdatePalette(context: Context) {
    val dark = context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    val blue = if (dark) Color.rgb(96, 165, 250) else Color.rgb(37, 99, 235)
    val blueDeep = if (dark) Color.rgb(59, 130, 246) else Color.rgb(29, 78, 216)
    val onBlue = if (dark) Color.rgb(10, 20, 40) else Color.WHITE
    val sheet = if (dark) Color.rgb(24, 24, 27) else Color.WHITE
    val card = if (dark) Color.rgb(39, 39, 42) else Color.rgb(239, 246, 255)
    val ink = if (dark) Color.rgb(244, 244, 245) else AttendanceUi.INK
    val muted = if (dark) Color.rgb(161, 161, 170) else AttendanceUi.MUTED
    val track = if (dark) Color.rgb(63, 63, 70) else Color.rgb(226, 232, 240)
    /** Respects Android's "Remove animations" accessibility setting. */
    val motion = ValueAnimator.areAnimatorsEnabled()
}

/** A bottom sheet that slides up smoothly (or simply appears when motion is off). */
internal class UpdateSheet(private val context: Context, private val palette: UpdatePalette, cancelable: Boolean, onDismiss: () -> Unit) {
    private val ui = AttendanceUi(context)
    val body: LinearLayout = ui.column().apply {
        setPadding(ui.dp(22), ui.dp(10), ui.dp(22), ui.dp(22))
        background = GradientDrawable().apply {
            setColor(palette.sheet)
            cornerRadii = FloatArray(8) { if (it < 4) ui.dp(26).toFloat() else 0f }
        }
        addView(View(context).apply { background = ui.rounded(palette.track, palette.track, 3) },
            LinearLayout.LayoutParams(ui.dp(40), ui.dp(5)).apply { gravity = Gravity.CENTER_HORIZONTAL; bottomMargin = ui.dp(8) })
    }
    val dialog = Dialog(context).apply {
        setContentView(FrameLayout(context).apply { addView(body, FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM)) })
        setCancelable(cancelable)
        setCanceledOnTouchOutside(cancelable)
        setOnDismissListener { onDismiss() }
        window?.apply {
            setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
            setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            setGravity(Gravity.BOTTOM)
            addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
            setDimAmount(.45f)
        }
    }

    fun show() {
        dialog.show()
        if (palette.motion) {
            body.translationY = ui.dp(420).toFloat()
            body.animate().translationY(0f).setDuration(320).setInterpolator(DecelerateInterpolator(2f)).start()
        }
    }
}

/** A small blue rocket that lifts off once with a puff of sparkles, then hovers still. */
internal class RocketView(context: Context, private val palette: UpdatePalette) : View(context) {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private var lift = if (palette.motion) 0f else 1f
    private var flame = 1f
    private var animator: ValueAnimator? = null
    private val sparkles = List(9) { Triple(Random.nextFloat() * 2 * PI.toFloat(), .55f + Random.nextFloat() * .45f, Random.nextInt(3)) }

    init {
        contentDescription = null
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        if (!palette.motion || animator != null) return
        animator = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 1500; interpolator = DecelerateInterpolator(1.6f)
            addUpdateListener { lift = it.animatedValue as Float; flame = .7f + .3f * sin(it.animatedFraction * 40f); invalidate() }
            start()
        }
    }

    override fun onDetachedFromWindow() { animator?.cancel(); super.onDetachedFromWindow() }

    override fun onDraw(canvas: Canvas) {
        val w = width.toFloat(); val h = height.toFloat()
        val size = min(w, h) * .5f
        val cx = w / 2
        val cy = h * .62f - (h * .22f) * lift
        // Sparkles burst out as the rocket leaves the ground.
        val burst = if (palette.motion) ((lift - .15f) / .85f).coerceIn(0f, 1f) else .85f
        if (burst > 0f) sparkles.forEach { (angle, reach, tint) ->
            val distance = size * (.5f + 1.1f * reach * burst)
            paint.color = listOf(palette.blue, Color.rgb(250, 204, 21), Color.rgb(244, 114, 182))[tint]
            paint.alpha = (255 * (1f - burst * .65f)).roundToInt()
            val sx = cx + cos(angle) * distance; val sy = h * .6f + sin(angle) * distance * .55f
            drawStar(canvas, sx, sy, size * .07f)
        }
        paint.alpha = 255
        // Flame.
        paint.color = Color.rgb(251, 146, 60)
        val flameLength = size * (.35f + .25f * flame) * (if (lift < 1f || !palette.motion) 1f else .6f)
        canvas.drawPath(Path().apply {
            moveTo(cx - size * .14f, cy + size * .42f); quadTo(cx, cy + size * .42f + flameLength * 1.4f, cx + size * .14f, cy + size * .42f); close()
        }, paint)
        paint.color = Color.rgb(250, 204, 21)
        canvas.drawPath(Path().apply {
            moveTo(cx - size * .07f, cy + size * .42f); quadTo(cx, cy + size * .42f + flameLength * .9f, cx + size * .07f, cy + size * .42f); close()
        }, paint)
        // Fins.
        paint.color = palette.blueDeep
        canvas.drawPath(Path().apply {
            moveTo(cx - size * .2f, cy + size * .1f); lineTo(cx - size * .42f, cy + size * .48f); lineTo(cx - size * .2f, cy + size * .4f); close()
            moveTo(cx + size * .2f, cy + size * .1f); lineTo(cx + size * .42f, cy + size * .48f); lineTo(cx + size * .2f, cy + size * .4f); close()
        }, paint)
        // Body.
        paint.color = palette.blue
        canvas.drawPath(Path().apply {
            moveTo(cx, cy - size * .62f)
            cubicTo(cx + size * .3f, cy - size * .35f, cx + size * .24f, cy + size * .2f, cx + size * .2f, cy + size * .44f)
            lineTo(cx - size * .2f, cy + size * .44f)
            cubicTo(cx - size * .24f, cy + size * .2f, cx - size * .3f, cy - size * .35f, cx, cy - size * .62f); close()
        }, paint)
        // Window.
        paint.color = Color.WHITE
        canvas.drawCircle(cx, cy - size * .12f, size * .12f, paint)
        paint.color = palette.blueDeep
        canvas.drawCircle(cx, cy - size * .12f, size * .07f, paint)
    }

    private fun drawStar(canvas: Canvas, x: Float, y: Float, r: Float) {
        canvas.drawPath(Path().apply {
            moveTo(x, y - r * 2); quadTo(x, y, x + r * 2, y); quadTo(x, y, x, y + r * 2); quadTo(x, y, x - r * 2, y); quadTo(x, y, x, y - r * 2); close()
        }, paint)
    }
}

/** Large blue "Update now ✨" button with a gentle light sweep a few times, then still. */
internal class ShineButton(context: Context, private val palette: UpdatePalette, label: String) : TextView(context) {
    private val ui = AttendanceUi(context)
    private var sweep = -1f
    private var animator: ValueAnimator? = null
    private val shine = Paint(Paint.ANTI_ALIAS_FLAG)
    private val clip = Path()

    init {
        text = label
        gravity = Gravity.CENTER
        textSize = 17f
        setTypeface(typeface, Typeface.BOLD)
        setTextColor(palette.onBlue)
        minHeight = ui.dp(54)
        background = ui.rounded(palette.blue, palette.blue, 16)
        isClickable = true; isFocusable = true
        foreground = android.graphics.drawable.RippleDrawable(android.content.res.ColorStateList.valueOf(Color.argb(60, 255, 255, 255)), null, ui.rounded(Color.WHITE, Color.WHITE, 16))
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        if (!palette.motion || animator != null) return
        animator = ValueAnimator.ofFloat(-.4f, 1.4f).apply {
            duration = 1300; startDelay = 900; repeatCount = 2; interpolator = LinearInterpolator()
            addUpdateListener { sweep = it.animatedValue as Float; invalidate() }
            addListener(object : android.animation.AnimatorListenerAdapter() {
                override fun onAnimationRepeat(animation: android.animation.Animator) {
                    animate().scaleX(1.025f).scaleY(1.025f).setDuration(220).withEndAction { animate().scaleX(1f).scaleY(1f).setDuration(260).start() }.start()
                }
                override fun onAnimationEnd(animation: android.animation.Animator) { sweep = -1f; invalidate() }
            })
            start()
        }
    }

    override fun onDetachedFromWindow() { animator?.cancel(); super.onDetachedFromWindow() }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        if (sweep < -.3f || sweep > 1.3f) return
        val x = width * sweep
        shine.shader = LinearGradient(x - width * .18f, 0f, x + width * .18f, height.toFloat(),
            intArrayOf(Color.TRANSPARENT, Color.argb(90, 255, 255, 255), Color.TRANSPARENT), null, Shader.TileMode.CLAMP)
        clip.reset(); clip.addRoundRect(RectF(0f, 0f, width.toFloat(), height.toFloat()), ui.dp(16).toFloat(), ui.dp(16).toFloat(), Path.Direction.CW)
        canvas.save(); canvas.clipPath(clip); canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), shine); canvas.restore()
    }
}

/** "What's new" as small swipeable cards: an icon and one benefit line each. */
internal class HighlightStrip(context: Context, palette: UpdatePalette, items: List<UpdateHighlight>) : HorizontalScrollView(context) {
    private val ui = AttendanceUi(context)
    private val row = ui.row().apply { gravity = Gravity.TOP }

    init {
        isHorizontalScrollBarEnabled = false
        clipToPadding = false
        items.forEachIndexed { index, item ->
            val card = ui.column().apply {
                setPadding(ui.dp(14), ui.dp(12), ui.dp(14), ui.dp(14))
                background = ui.rounded(palette.card, palette.card, 16)
                contentDescription = item.text
                addView(TextView(context).apply { text = item.icon; textSize = 26f; importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO })
                addView(ui.text(item.text, 14f, palette.ink, true).apply { setPadding(0, ui.dp(6), 0, 0); maxLines = 4 })
            }
            val width = if (items.size == 1) LinearLayout.LayoutParams.MATCH_PARENT else ui.dp(196)
            row.addView(card, LinearLayout.LayoutParams(width, LinearLayout.LayoutParams.MATCH_PARENT).apply { if (index > 0) marginStart = ui.dp(10) })
        }
        addView(row, LayoutParams(if (items.size == 1) LayoutParams.MATCH_PARENT else LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
        isFillViewport = items.size == 1
    }

    // Settle on the nearest card after a swipe.
    override fun onTouchEvent(event: MotionEvent): Boolean {
        val handled = super.onTouchEvent(event)
        if (event.action == MotionEvent.ACTION_UP && row.childCount > 1) post {
            val target = (0 until row.childCount).map { row.getChildAt(it).left }.minByOrNull { abs(it - scrollX) } ?: 0
            smoothScrollTo(target, 0)
        }
        return handled
    }
}

/** Download progress as a little road, with the rocket travelling along it. */
internal class RoadProgressView(context: Context, private val palette: UpdatePalette) : View(context) {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val dashes = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; color = Color.WHITE; alpha = 170 }
    private var shown = 0f
    private var bob = 0f
    var indeterminate = false
        set(value) { field = value; if (value) startBob() else invalidate() }
    private var mover: ValueAnimator? = null
    private var bobber: ValueAnimator? = null

    fun setProgress(percent: Int) {
        val target = percent.coerceIn(0, 100) / 100f
        if (!palette.motion) { shown = target; invalidate(); return }
        mover?.cancel()
        mover = ValueAnimator.ofFloat(shown, target).apply { duration = 450; addUpdateListener { shown = it.animatedValue as Float; invalidate() }; start() }
    }

    private fun startBob() {
        if (!palette.motion || bobber != null) { invalidate(); return }
        bobber = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 1400; repeatCount = ValueAnimator.INFINITE; repeatMode = ValueAnimator.REVERSE
            addUpdateListener { bob = it.animatedValue as Float; invalidate() }; start()
        }
    }

    override fun onDetachedFromWindow() { mover?.cancel(); bobber?.cancel(); super.onDetachedFromWindow() }

    override fun onDraw(canvas: Canvas) {
        val h = height.toFloat(); val w = width.toFloat()
        val roadTop = h * .55f; val roadHeight = h * .3f; val radius = roadHeight / 2
        val start = radius; val end = w - radius
        paint.color = palette.track
        canvas.drawRoundRect(RectF(0f, roadTop, w, roadTop + roadHeight), radius, radius, paint)
        val fraction = if (indeterminate) 1f else shown
        paint.color = palette.blue
        canvas.drawRoundRect(RectF(0f, roadTop, (start + (end - start) * fraction + radius).coerceAtMost(w), roadTop + roadHeight), radius, radius, paint)
        dashes.strokeWidth = roadHeight * .12f
        dashes.pathEffect = DashPathEffect(floatArrayOf(roadHeight * .7f, roadHeight * .6f), 0f)
        canvas.drawLine(radius, roadTop + roadHeight / 2, w - radius, roadTop + roadHeight / 2, dashes)
        // Rocket on the road, pointing the way it travels.
        val x = if (indeterminate) start + (end - start) * (.15f + .7f * bob) else start + (end - start) * shown
        val size = h * .42f
        val y = roadTop - size * .55f
        canvas.save(); canvas.rotate(90f, x, y)
        paint.color = palette.blue
        canvas.drawPath(Path().apply {
            moveTo(x, y - size * .6f); cubicTo(x + size * .3f, y - size * .3f, x + size * .22f, y + size * .2f, x + size * .18f, y + size * .42f)
            lineTo(x - size * .18f, y + size * .42f); cubicTo(x - size * .22f, y + size * .2f, x - size * .3f, y - size * .3f, x, y - size * .6f); close()
        }, paint)
        paint.color = Color.rgb(251, 146, 60)
        canvas.drawPath(Path().apply { moveTo(x - size * .12f, y + size * .42f); lineTo(x, y + size * .75f); lineTo(x + size * .12f, y + size * .42f); close() }, paint)
        paint.color = Color.WHITE
        canvas.drawCircle(x, y - size * .1f, size * .1f, paint)
        canvas.restore()
    }
}

/** A short burst of confetti over the screen (1.6 s). Does nothing when motion is off. */
internal class ConfettiView(context: Context, private val palette: UpdatePalette) : View(context) {
    private data class Piece(val x: Float, val speed: Float, val drift: Float, val spin: Float, val color: Int, val size: Float)
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val colors = listOf(palette.blue, Color.rgb(250, 204, 21), Color.rgb(244, 114, 182), Color.rgb(52, 211, 153), Color.rgb(251, 146, 60))
    private val pieces = List(70) { Piece(Random.nextFloat(), .55f + Random.nextFloat() * .6f, (Random.nextFloat() - .5f) * .25f, Random.nextFloat() * 720f, colors[it % colors.size], 5f + Random.nextFloat() * 6f) }
    private var time = 0f

    init { importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO; isClickable = false }

    fun play(host: ViewGroup) {
        if (!palette.motion) return
        host.addView(this, ViewGroup.LayoutParams(-1, -1))
        ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 1600; interpolator = LinearInterpolator()
            addUpdateListener { time = it.animatedValue as Float; invalidate() }
            addListener(object : android.animation.AnimatorListenerAdapter() {
                override fun onAnimationEnd(animation: android.animation.Animator) { host.removeView(this@ConfettiView) }
            })
            start()
        }
    }

    override fun onDraw(canvas: Canvas) {
        val density = resources.displayMetrics.density
        pieces.forEach { piece ->
            val y = -40f + (height + 80f) * time * piece.speed * 1.3f
            val x = width * (piece.x + piece.drift * time)
            paint.color = piece.color
            paint.alpha = (255 * (1f - (time - .7f).coerceAtLeast(0f) / .3f)).roundToInt()
            canvas.save(); canvas.rotate(piece.spin * time, x, y)
            canvas.drawRect(x - piece.size * density / 2, y - piece.size * density / 4, x + piece.size * density / 2, y + piece.size * density / 4, paint)
            canvas.restore()
        }
    }
}
