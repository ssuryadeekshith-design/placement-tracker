package `in`.shikshavertex.attendance

import android.app.Activity
import android.app.AlertDialog
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.drawable.RippleDrawable
import android.view.Gravity
import android.view.View
import android.widget.ImageView
import android.widget.LinearLayout

internal fun showExitConfirmation(activity: Activity, markingAttendance: Boolean, exit: () -> Unit) {
    if (markingAttendance) {
        AlertDialog.Builder(activity)
            .setMessage("Your attendance is being marked. Please wait a moment before exiting.")
            .setPositiveButton("OK", null)
            .show()
        return
    }

    val ui = AttendanceUi(activity)
    val content = ui.column().apply {
        gravity = Gravity.CENTER_HORIZONTAL
        setPadding(ui.dp(24), ui.dp(22), ui.dp(24), ui.dp(18))
    }
    content.addView(ImageView(activity).apply {
        setImageResource(R.drawable.ic_exit)
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }, LinearLayout.LayoutParams(ui.dp(28), ui.dp(28)))
    ui.space(content, 10)
    content.addView(ui.text("Exit app?", 21f, AttendanceUi.HEADING, true).apply {
        gravity = Gravity.CENTER
        isAccessibilityHeading = true
    })
    ui.space(content, 8)
    content.addView(ui.text("Do you really want to exit the application?").apply { gravity = Gravity.CENTER })
    ui.space(content, 12)

    val actions = ui.row()
    content.addView(actions, LinearLayout.LayoutParams(-1, -2))
    val dialog = AlertDialog.Builder(activity).setView(content).create().apply {
        setCanceledOnTouchOutside(true)
    }
    ui.button(actions, "No") { dialog.dismiss() }.layoutParams =
        LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = ui.dp(8) }
    val blue = Color.rgb(37, 99, 235)
    ui.button(actions, "Yes, exit", primary = true) { dialog.dismiss(); exit() }.apply {
        layoutParams = LinearLayout.LayoutParams(0, -2, 1f)
        setTextColor(Color.WHITE)
        background = RippleDrawable(ColorStateList.valueOf(0x33FFFFFF), ui.rounded(blue, blue), null)
    }
    dialog.show()
}
