package `in`.shikshavertex.attendance

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.graphics.drawable.StateListDrawable
import android.view.View
import android.view.Gravity
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.ImageView
import androidx.core.content.res.ResourcesCompat

enum class Tone { NEUTRAL, SUCCESS, WARNING, DANGER }

/** Shared native design tokens. Views remain regular accessible Android controls. */
class AttendanceUi(private val context: Context) {
    companion object {
        // Maroon workspace: deep maroon backdrop, translucent glass cards, white text.
        val INK = Color.WHITE
        val MUTED = Color.rgb(240, 196, 210)
        val ACCENT = Color.rgb(190, 24, 93)
        val FOCUS = Color.rgb(249, 168, 212)
        val HEADING = Color.WHITE
        val GREEN = Color.rgb(110, 231, 183)
        val AMBER = Color.rgb(252, 211, 77)
        val RED = Color.rgb(253, 164, 175)
        val CANVAS = Color.rgb(61, 10, 24)
        val SURFACE = Color.argb(30, 255, 255, 255)
        val SURFACE_SOLID = Color.rgb(84, 18, 38)
        val BORDER = Color.argb(60, 255, 255, 255)
        val SUCCESS_BG = Color.argb(60, 16, 185, 129)
        val WARNING_BG = Color.argb(60, 245, 158, 11)
        val DANGER_BG = Color.argb(70, 239, 68, 68)
        fun backdrop() = GradientDrawable(GradientDrawable.Orientation.TL_BR,
            intArrayOf(Color.rgb(112, 17, 46), Color.rgb(74, 11, 30), Color.rgb(36, 5, 14)))
        private var font: Typeface? = null
    }
    fun dp(value: Int) = (value * context.resources.displayMetrics.density).toInt()
    private fun face(weight: Int): Typeface {
        if (font == null) font = runCatching { ResourcesCompat.getFont(context, R.font.inter) }.getOrNull() ?: Typeface.SANS_SERIF
        return Typeface.create(font, weight, false)
    }
    fun text(text: String, size: Float = 14f, color: Int = INK, bold: Boolean = false) = TextView(context).apply {
        this.text = text; textSize = size; setTextColor(color); typeface = face(if (bold) 650 else 400)
        setLineSpacing(dp(3).toFloat(), 1f); fontFeatureSettings = "tnum"
    }
    fun column() = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
    fun row() = LinearLayout(context).apply { orientation = LinearLayout.HORIZONTAL; gravity = android.view.Gravity.CENTER_VERTICAL }
    fun canvas() = column().apply {
        background = backdrop()
        setPadding(dp(18), dp(20), dp(18), dp(18))
        layoutParams = ViewGroup.LayoutParams(-1, -1)
    }
    fun rounded(color: Int = SURFACE, border: Int = BORDER, radius: Int = 12) = GradientDrawable().apply {
        setColor(color); cornerRadius = dp(radius).toFloat(); setStroke(dp(1).coerceAtLeast(1), border)
    }
    fun card(parent: LinearLayout): LinearLayout = column().apply {
        background = rounded(radius = 20); elevation = 0f; setPadding(dp(20), dp(20), dp(20), dp(20))
        parent.addView(this, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(16) })
    }
    private fun colors(tone: Tone): Pair<Int, Int> = when (tone) {
        Tone.SUCCESS -> SUCCESS_BG to GREEN
        Tone.WARNING -> WARNING_BG to AMBER
        Tone.DANGER -> DANGER_BG to RED
        Tone.NEUTRAL -> SURFACE to INK
    }
    fun chip(parent: LinearLayout, text: String, tone: Tone = Tone.NEUTRAL): TextView {
        val (bg, fg) = colors(tone)
        return text(text, 12f, fg, true).apply {
            background = rounded(bg, if (tone == Tone.NEUTRAL) BORDER else bg, 10); setPadding(dp(10), dp(6), dp(10), dp(6))
            parent.addView(this, LinearLayout.LayoutParams(-2, -2).apply { rightMargin = dp(6); bottomMargin = dp(6) })
        }
    }
    fun button(parent: LinearLayout, label: String, primary: Boolean = false, action: () -> Unit): Button = Button(context).apply {
        text = label; textSize = 14f; typeface = face(650); isAllCaps = false; minHeight = dp(52)
        setPadding(dp(16), dp(12), dp(16), dp(12))
        val states = arrayOf(intArrayOf(-android.R.attr.state_enabled), intArrayOf())
        setTextColor(ColorStateList(states, intArrayOf(Color.argb(150, 255, 255, 255), Color.WHITE)))
        background = RippleDrawable(ColorStateList.valueOf(Color.argb(70, 255, 255, 255)), surface(primary), null)
        stateListAnimator = null
        setOnClickListener { action() }
        parent.addView(this, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(8) })
    }
    /** Filled maroon for the main action, glass for the rest; both dim when disabled. */
    fun surface(primary: Boolean, radius: Int = 14) = StateListDrawable().apply {
        addState(intArrayOf(-android.R.attr.state_enabled), rounded(Color.argb(16, 255, 255, 255), Color.argb(30, 255, 255, 255), radius))
        addState(intArrayOf(), if (primary) GradientDrawable(GradientDrawable.Orientation.LEFT_RIGHT,
            intArrayOf(Color.rgb(184, 30, 76), Color.rgb(128, 18, 48))).apply {
            cornerRadius = dp(radius).toFloat(); setStroke(dp(1).coerceAtLeast(1), Color.argb(80, 255, 255, 255))
        } else rounded(SURFACE, BORDER, radius))
    }
    fun field(parent: LinearLayout, label: String, value: String = ""): EditText {
        parent.addView(text(label, 12f, MUTED, true), LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(7); topMargin = dp(10) })
        return EditText(context).apply {
            setText(value); hint = label; contentDescription = label; textSize = 14f; typeface = face(400)
            setTextColor(INK); setHintTextColor(MUTED); isSingleLine = true; minHeight = dp(52)
            setPadding(dp(14), dp(13), dp(14), dp(13))
            background = StateListDrawable().apply {
                addState(intArrayOf(android.R.attr.state_focused), rounded(Color.argb(40, 255, 255, 255), FOCUS, 12))
                addState(intArrayOf(), rounded(SURFACE, BORDER, 12))
            }
            parent.addView(this, LinearLayout.LayoutParams(-1, -2))
        }
    }
    fun section(parent: LinearLayout, title: String, description: String = "") {
        parent.addView(text(title, 19f, HEADING, true))
        if (description.isNotBlank()) parent.addView(text(description, 13f, MUTED), LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(7) })
    }
    fun brandHeader(subtitle: String = "Employee workspace"): LinearLayout = row().apply {
        setPadding(dp(16), dp(18), dp(16), dp(18))
        background = rounded(radius = 20)
        addView(ImageView(context).apply {
            setImageResource(R.drawable.shikshavertex_launcher)
            scaleType = ImageView.ScaleType.FIT_CENTER
            background = rounded(Color.WHITE, Color.WHITE, 13); clipToOutline = true // logo keeps its white tile
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }, LinearLayout.LayoutParams(dp(52), dp(52)).apply { marginEnd = dp(13) })
        addView(column().apply {
            addView(text(context.getString(R.string.app_name), 14f, HEADING, true))
            addView(text(subtitle, 12f, MUTED))
        }, LinearLayout.LayoutParams(0, -2, 1f))
    }
    fun disclosure(parent: LinearLayout, title: String, explanation: String) {
        val details = text(explanation, 12f, MUTED).apply { visibility = View.GONE }
        lateinit var toggle: Button
        toggle = button(parent, title) {
            val expanded = details.visibility != View.VISIBLE
            details.visibility = if (expanded) View.VISIBLE else View.GONE
            toggle.text = if (expanded) "Hide details" else title
            toggle.contentDescription = "$title, ${if (expanded) "expanded" else "collapsed"}"
        }.apply {
            minHeight = dp(48); textSize = 12f; gravity = Gravity.START or Gravity.CENTER_VERTICAL
            background = RippleDrawable(ColorStateList.valueOf(Color.argb(70, 255, 255, 255)), rounded(radius = 11), null)
            contentDescription = "$title, collapsed"
        }
        parent.addView(details, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(10) })
    }
    fun space(parent: LinearLayout, height: Int = 12) { parent.addView(android.view.View(context), LinearLayout.LayoutParams(1, dp(height))) }
    fun banner(parent: LinearLayout, title: String, body: String, tone: Tone) {
        val (bg, fg) = colors(tone)
        val panel = card(parent); panel.background = rounded(bg, bg); panel.elevation = 0f
        panel.addView(text(title, 13f, fg, true)); space(panel, 6); panel.addView(text(body, 12f, fg))
    }
}
