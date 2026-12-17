package `in`.shikshavertex.attendance

import android.annotation.SuppressLint
import android.content.Intent
import android.net.Uri
import android.webkit.CookieManager
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.lifecycle.lifecycleScope
import com.google.firebase.auth.FirebaseAuth
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import org.json.JSONObject
import java.net.URI

/** Hosts the same HR workspace as the website using the app's existing Firebase session. */
@SuppressLint("SetJavaScriptEnabled")
class HrWorkspace(
    private val activity: MainActivity,
    private val api: ApiClient,
    private val uid: String,
    private val chooseFile: (Intent, ValueCallback<Array<Uri>>) -> Boolean,
    private val saveExport: (ApiClient.ExcelDownload) -> Unit,
    private val personal: () -> Unit,
    private val signOut: () -> Unit,
    replayTour: Boolean = false,
) {
    private val service = URI(BuildConfig.API_BASE_URL)
    private val origin = "${service.scheme}://${service.rawAuthority}"
    private val address = "$origin/hr-mobile" + if (replayTour) "?tour=replay" else ""
    private val cookies = CookieManager.getInstance()
    private var port: WebMessagePort? = null
    private var closed = false
    private var handlingBack = false
    val view = WebView(activity)

    init {
        view.settings.javaScriptEnabled = true
        view.settings.domStorageEnabled = true
        view.settings.allowFileAccess = false
        view.settings.allowContentAccess = false
        cookies.setAcceptThirdPartyCookies(view, false)
        view.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                !request.isForMainFrame || request.url.toString() != address

            override fun onPageFinished(view: WebView, url: String) {
                if (closed || url != address || view.url != address) return
                port?.close()
                val channel = view.createWebMessageChannel()
                port = channel[0]
                channel[0].setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
                    override fun onMessage(source: WebMessagePort, message: WebMessage) = handle(source, message)
                })
                view.postWebMessage(WebMessage("shikshavertex-hr", arrayOf(channel[1])), Uri.parse(origin))
            }
        }
        view.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean =
                view.url == address && chooseFile(params.createIntent(), callback)
        }
        val binding = SecureWorkdayStore(activity).get("placement_device") ?: error("Open your signed-in workspace again.")
        val secure = if (service.scheme == "https") "; Secure" else ""
        cookies.setCookie(origin, "$binding; Path=/; HttpOnly; SameSite=Lax$secure") { ok ->
            if (!closed && ok) view.loadUrl(address)
        }
    }

    /** For HR at the office: the name and router address (BSSID) of the Wi-Fi this phone is on. */
    private suspend fun currentOfficeWifi(): JSONObject {
        check(LocationAccess.precisePermission(activity)) { "Allow precise location for this app first. Android shares the Wi-Fi router address only with location access." }
        try {
            val connection = AttendanceWifi.awaitConnected(activity, attempts = 6)
            val bssid = connection.bssid ?: error("Android did not share this Wi-Fi router’s address. Turn on Location and try again.")
            return JSONObject().put("ssid", connection.ssid).put("bssid", bssid.lowercase())
        } finally { AttendanceWifi.stopObserving() }
    }

    private fun handle(source: WebMessagePort, message: WebMessage) {
        val request = runCatching { JSONObject(message.data ?: "") }.getOrNull() ?: return
        if (closed || view.url != address || source != port) return
        activity.lifecycleScope.launch {
            val result = JSONObject().put("id", request.optInt("id"))
            try {
                val user = FirebaseAuth.getInstance().currentUser?.takeIf { it.uid == uid && it.isEmailVerified }
                    ?: error("Sign in to continue.")
                when (request.optString("action")) {
                    "token" -> result.put("value", user.getIdToken(false).await().token ?: error("The account session expired."))
                    "export", "historyExport" -> {
                        val file = if (request.optString("action") == "historyExport") api.attendanceHistoryExcel()
                            else api.excel(request.getString("path"))
                        if (!closed && view.url == address && FirebaseAuth.getInstance().currentUser?.uid == uid) saveExport(file)
                        else file.file.delete()
                    }
                    "officeWifi" -> result.put("value", currentOfficeWifi())
                    "personal" -> { personal(); return@launch }
                    "signOut" -> { signOut(); return@launch }
                    else -> error("Unknown workspace action.")
                }
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (error: Exception) { result.put("error", error.message ?: "The workspace action could not be completed.") }
            if (!closed && view.url == address && source == port) source.postMessage(WebMessage(result.toString()))
        }
    }

    fun goBack(toPersonalAttendance: () -> Unit) {
        if (closed || handlingBack) return
        if (view.url != address) { toPersonalAttendance(); return }
        handlingBack = true
        view.evaluateJavascript("window.dispatchEvent(new Event('attendance-native-back', { cancelable: true }))") { proceed ->
            handlingBack = false
            if (!closed && proceed != "false") toPersonalAttendance()
        }
    }

    fun close() {
        closed = true
        port?.close()
        port = null
        view.stopLoading()
        (view.parent as? android.view.ViewGroup)?.removeView(view)
        view.destroy()
    }
}
