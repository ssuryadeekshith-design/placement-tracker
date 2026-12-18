package `in`.shikshavertex.attendance

import android.Manifest
import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlinx.coroutines.tasks.await
import org.json.JSONObject

/** Receives "Messages from HR" pushed by the server and shows them as notifications, even when the app is closed. */
class HrMessageService : FirebaseMessagingService() {
    override fun onNewToken(token: String) {
        // Uploaded with the account on the next app start (HrPush.register).
        HrPush.forgetUpload(this)
    }

    override fun onMessageReceived(message: RemoteMessage) {
        val data = message.data
        if (data["type"] != "hr-message") return
        HrPush.show(this, data["id"].orEmpty(), data["heading"] ?: "Message from HR", data["title"].orEmpty(), data["body"].orEmpty())
    }
}

object HrPush {
    private const val CHANNEL = "hr_messages"
    private const val PREFERENCES = "hr_push"
    private const val PERMISSION_REQUEST = 113

    fun show(context: Context, id: String, heading: String, title: String, body: String) {
        if (title.isBlank()) return
        val notifications = context.getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
        notifications.createNotificationChannel(NotificationChannel(CHANNEL, "Messages from HR", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Holidays, announcements and reminders from HR"
        })
        val launch = Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val notificationId = 3000 + (id.hashCode() and 0xFFFF)
        try {
            notifications.notify(notificationId, Notification.Builder(context, CHANNEL)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setSubText(heading)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(Notification.BigTextStyle().bigText(body))
                .setCategory(Notification.CATEGORY_MESSAGE)
                .setContentIntent(PendingIntent.getActivity(context, notificationId, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
                .setAutoCancel(true).build())
        } catch (_: SecurityException) { /* Notifications were turned off meanwhile. */ }
    }

    /** Asks once (Android 13+) so HR messages can appear as notifications. */
    fun askPermissionOnce(activity: Activity) {
        if (Build.VERSION.SDK_INT < 33) return
        if (ContextCompat.checkSelfPermission(activity, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return
        val preferences = activity.getSharedPreferences(PREFERENCES, 0)
        if (preferences.getBoolean("asked", false)) return
        preferences.edit().putBoolean("asked", true).apply()
        ActivityCompat.requestPermissions(activity, arrayOf(Manifest.permission.POST_NOTIFICATIONS), PERMISSION_REQUEST)
    }

    /** Links this phone's notification token to the signed-in account; skipped when already done. */
    suspend fun register(context: Context, api: ApiClient, uid: String) {
        val token = FirebaseMessaging.getInstance().token.await()
        val preferences = context.getSharedPreferences(PREFERENCES, 0)
        if (preferences.getString("uploaded", null) == "$uid:$token") return
        api.json("/messages/devices", "POST", JSONObject().put("token", token).put("platform", "android"))
        preferences.edit().putString("uploaded", "$uid:$token").putString("token", token).apply()
    }

    /** On log out: this phone stops receiving the account's HR messages. */
    suspend fun unregister(context: Context, api: ApiClient) {
        val preferences = context.getSharedPreferences(PREFERENCES, 0)
        val token = preferences.getString("token", null) ?: return
        try { api.json("/messages/devices/remove", "POST", JSONObject().put("token", token)) }
        finally { preferences.edit().remove("uploaded").remove("token").apply() }
    }

    fun forgetUpload(context: Context) {
        context.getSharedPreferences(PREFERENCES, 0).edit().remove("uploaded").apply()
    }
}
