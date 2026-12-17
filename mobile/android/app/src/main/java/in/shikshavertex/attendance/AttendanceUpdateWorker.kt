package `in`.shikshavertex.attendance

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.ContextCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException

class AttendanceUpdateWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result {
        val context = applicationContext
        if (playManagesUpdates(context)) return Result.success()
        val notifications = context.getSystemService(NotificationManager::class.java)
        if (!notifications.areNotificationsEnabled() ||
            Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return Result.success()
        val release = try { AndroidUpdateSource.latest() }
        catch (cancelled: CancellationException) { throw cancelled }
        catch (_: Exception) { return Result.success() } ?: return Result.success()
        val preferences = context.getSharedPreferences("attendance_updates", 0)
        if (preferences.getInt("notified_version", 0) >= release.versionCode) return Result.success()
        notifications.createNotificationChannel(NotificationChannel(channel, "App updates", NotificationManager.IMPORTANCE_DEFAULT))
        val launch = Intent(context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra(notificationVersion, release.versionCode)
        val copy = runCatching {
            val all = org.json.JSONObject(context.assets.open("updates.json").bufferedReader().use { it.readText() })
            all.optJSONObject(context.resources.configuration.locales[0].language) ?: all.getJSONObject("en")
        }.getOrNull()
        val title = copy?.optString("pushTitle")?.takeIf(String::isNotBlank) ?: "New features are ready in the attendance app ✨"
        val summary = copy?.optString("version")?.takeIf(String::isNotBlank)?.replace("{version}", release.versionName) ?: "Version ${release.versionName}"
        val english = context.resources.configuration.locales[0].language == "en"
        val features = release.notes.filter(String::isNotBlank).takeIf { english }.orEmpty().take(6)
        try {
            notifications.notify(notificationId, Notification.Builder(context, channel)
                .setSmallIcon(R.mipmap.ic_launcher)
                // Sent once per version only ("notified_version" below).
                .setContentTitle(title)
                .setContentText(summary)
                .apply {
                    // Expanded notification lists what's new, so employees know why to update.
                    if (features.isNotEmpty()) setStyle(Notification.BigTextStyle().bigText(
                        "$summary\n\n" + (copy?.optString("whatsNew")?.ifBlank { null } ?: "What's new") + ":\n" + features.joinToString("\n") { "• $it" }))
                }
                .setContentIntent(PendingIntent.getActivity(context, notificationId, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
                .setAutoCancel(true).build())
            preferences.edit().putInt("notified_version", release.versionCode).apply()
        } catch (_: SecurityException) { /* Permission may have changed while checking. */ }
        return Result.success()
    }

    companion object {
        internal const val notificationVersion = "attendance_update_version"
        private const val channel = "attendance_app_updates"
        private const val notificationId = 221
        internal fun schedule(context: Context) {
            if (BuildConfig.DEBUG) return
            val preferences = context.getSharedPreferences("attendance_updates", 0)
            if (preferences.getInt("notified_version", 0) <= BuildConfig.VERSION_CODE) {
                context.getSystemService(NotificationManager::class.java).cancel(notificationId)
            }
            val work = PeriodicWorkRequestBuilder<AttendanceUpdateWorker>(4, TimeUnit.HOURS)
                .setInitialDelay(1, TimeUnit.HOURS)
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(channel, ExistingPeriodicWorkPolicy.KEEP, work)
        }
    }
}
