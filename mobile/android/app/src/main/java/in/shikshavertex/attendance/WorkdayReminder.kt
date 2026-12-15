package `in`.shikshavertex.attendance

import android.Manifest
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.ActivityCompat
import java.time.ZonedDateTime
import java.util.Locale

class WorkdayReminder : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val settings = context.getSharedPreferences("workday_settings", 0)
        if (intent.action == Intent.ACTION_BOOT_COMPLETED) {
            settings.getString("reminder", null)?.split(':')?.let { schedule(context, it[0].toInt(), it[1].toInt()) }
            return
        }
        if (settings.getString("reminder", null) == null || settings.getString("marked_date", null) == Workday.date()) return
        if (com.google.firebase.auth.FirebaseAuth.getInstance().currentUser == null) return
        if (Build.VERSION.SDK_INT >= 33 && ActivityCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel("daily_workday", "Attendance reminder", NotificationManager.IMPORTANCE_DEFAULT))
        manager.notify(112, Notification.Builder(context, "daily_workday").setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("Mark your attendance").setContentText("Open ${context.getString(R.string.app_name)} when you’re at the office.")
            .setContentIntent(PendingIntent.getActivity(context, 113, Intent(context, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE))
            .setAutoCancel(true).build())
    }
    companion object {
        private fun alarm(context: Context) = PendingIntent.getBroadcast(context, 112, Intent(context, WorkdayReminder::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        fun schedule(context: Context, hour: Int, minute: Int) {
            val now = ZonedDateTime.now(Workday.zone)
            val today = now.withHour(hour).withMinute(minute).withSecond(0).withNano(0)
            val first = if (today.isAfter(now)) today else today.plusDays(1)
            context.getSharedPreferences("workday_settings", 0).edit().putString("reminder", String.format(Locale.ROOT, "%02d:%02d", hour, minute)).apply()
            context.getSystemService(AlarmManager::class.java).setInexactRepeating(AlarmManager.RTC_WAKEUP, first.toInstant().toEpochMilli(), AlarmManager.INTERVAL_DAY, alarm(context))
            if (context is MainActivity && Build.VERSION.SDK_INT >= 33 && ActivityCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(context, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 112)
            }
        }
        fun cancel(context: Context) {
            context.getSharedPreferences("workday_settings", 0).edit().remove("reminder").apply()
            context.getSystemService(AlarmManager::class.java).cancel(alarm(context))
        }
    }
}
