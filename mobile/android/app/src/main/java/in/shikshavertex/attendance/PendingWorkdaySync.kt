package `in`.shikshavertex.attendance

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import com.google.firebase.FirebaseNetworkException
import com.google.firebase.auth.FirebaseAuth
import kotlinx.coroutines.CancellationException
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit

internal const val ATTENDANCE_VERIFICATION_VERSION = 2

/** Retries saved proofs without requesting a fresh location or reading BSSIDs in the background. */
class PendingWorkdaySync(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result {
        val uid = inputData.getString("uid") ?: return Result.success()
        if (FirebaseAuth.getInstance().currentUser?.uid != uid) return Result.success()
        val store = SecureWorkdayStore(applicationContext)
        val key = "pending-$uid"
        val attempt = store.get(key)?.let(::JSONObject) ?: return Result.success()
        val id = attempt.optString("attemptId")
        fun clear(message: String? = null) {
            if (store.get(key)?.let(::JSONObject)?.optString("attemptId") != id) return
            if (message != null) store.put("sync-message-$uid", message)
            store.put(key, null)
        }
        if (attempt.optInt("verificationVersion") != ATTENDANCE_VERIFICATION_VERSION) {
            clear("Mark attendance again to complete the updated office checks.")
            return Result.success()
        }
        val capturedAt = attempt.optJSONObject("location")?.optLong("capturedAt") ?: 0L
        if (attempt.optString("date") != Workday.date() || System.currentTimeMillis() - capturedAt > 300000) {
            clear("The saved checks expired. Mark attendance again or request a correction.")
            return Result.success()
        }
        val wifi = if (attempt.optBoolean("requireWifi", true)) {
            val manager = applicationContext.getSystemService(ConnectivityManager::class.java)
            manager.activeNetwork?.takeIf { network ->
                val capabilities = manager.getNetworkCapabilities(network)
                capabilities?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true && !capabilities.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
            } ?: return Result.retry()
        } else null
        return try {
            val response = ApiClient(applicationContext).workday("/mark", "POST", attempt, wifi)
            val cacheKey = "today-$uid"
            store.get(cacheKey)?.let(::JSONObject)?.let { today ->
                if (today.optString("date") == attempt.optString("date")) {
                    today.put("record", response.getJSONObject("record")).put("serverTime", response.getLong("serverTime")).put("receivedAt", System.currentTimeMillis())
                    store.put(cacheKey, today.toString())
                }
            }
            applicationContext.getSharedPreferences("workday_settings", 0).edit().putString("marked_date", attempt.getString("date")).apply()
            clear("Pending attendance synced.")
            Result.success()
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (error: Exception) {
            if (error is IOException || error is FirebaseNetworkException || error is ApiException && (error.status >= 500 || error.status == 429)) Result.retry()
            else { clear(error.message ?: "The pending attendance could not be saved. Please try again."); Result.success() }
        }
    }

    companion object {
        fun schedule(context: Context, uid: String) {
            val work = OneTimeWorkRequestBuilder<PendingWorkdaySync>().setInputData(workDataOf("uid" to uid))
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setInitialDelay(15, TimeUnit.SECONDS).setBackoffCriteria(BackoffPolicy.LINEAR, 15, TimeUnit.SECONDS).build()
            WorkManager.getInstance(context).enqueueUniqueWork("workday-$uid", ExistingWorkPolicy.REPLACE, work)
        }
        fun cancel(context: Context, uid: String) { WorkManager.getInstance(context).cancelUniqueWork("workday-$uid") }
    }
}
