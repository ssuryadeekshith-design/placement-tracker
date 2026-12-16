package `in`.shikshavertex.attendance

import android.content.Context
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.SystemClock
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.security.MessageDigest
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONObject

internal fun updateInternetAvailable(context: Context): Boolean {
    val connectivity = context.getSystemService(ConnectivityManager::class.java)
    val network = connectivity.activeNetwork ?: return false
    return connectivity.getNetworkCapabilities(network)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true
}

internal object AndroidUpdateSource {
    private const val metadataLimit = 8192
    private val transfers = Mutex()
    private class InvalidDownload : IOException()

    fun matchesRange(header: String?, start: Long, size: Long): Boolean =
        start in 1 until size && header == "bytes $start-${size - 1}/$size"


    suspend fun latest(): AttendanceRelease? = withContext(Dispatchers.IO) {
        val connection = connect(AttendanceRelease.latestMetadata)
        try {
            if (connection.responseCode == 404) return@withContext null
            if (connection.responseCode != 200) throw IOException("Could not check for updates.")
            val data = connection.inputStream.use { input ->
                val output = ByteArrayOutputStream()
                val buffer = ByteArray(2048)
                while (true) {
                    val count = input.read(buffer)
                    if (count == -1) break
                    if (output.size() + count > metadataLimit) throw IOException("Invalid update information.")
                    output.write(buffer, 0, count)
                }
                JSONObject(output.toString(Charsets.UTF_8.name()))
            }
            AttendanceRelease.validate(
                data.getString("packageName"), data.getLong("versionCode"), data.getString("versionName"),
                data.getString("apkUrl"), data.getString("sha256"), data.getLong("size"), BuildConfig.VERSION_CODE,
            )?.copy(
                notes = data.optJSONArray("notes")?.let { entries ->
                    (0 until minOf(entries.length(), 8)).mapNotNull { index ->
                        (entries.opt(index) as? String)?.trim()?.take(180)?.takeIf(String::isNotEmpty)
                    }
                }.orEmpty(),
                required = data.optBoolean("required", false),
            )
        } finally { connection.disconnect() }
    }

    suspend fun download(context: Context, release: AttendanceRelease, progress: suspend (Long, Boolean) -> Unit): File =
        transfers.withLock {
            withContext(Dispatchers.IO) {
                val directory = File(context.cacheDir, "attendance-updates")
                if (!directory.isDirectory && !directory.mkdirs()) throw IOException("Could not prepare storage for the update.")
                val target = File(directory, "attendance-${release.versionCode}.apk")
                if (target.isFile && target.length() == release.size && checksum(target) == release.sha256) {
                    verifyPackage(context, target, release)
                    return@withContext target
                }
                target.delete()
                val partial = File(directory, "${release.versionCode}-${release.sha256}.part")
                var failures = 0
                while (partial.length() != release.size) {
                    ensureActive()
                    if (!updateInternetAvailable(context)) {
                        progress(partial.length(), true)
                        delay(1500)
                        failures = 0
                        continue
                    }
                    try {
                        val start = partial.length()
                        fetchPart(partial, release, progress)
                        if (partial.length() == start && partial.length() != release.size) throw IOException("Incomplete update")
                        failures = 0
                    } catch (error: InvalidDownload) {
                        partial.delete()
                        throw error
                    } catch (error: IOException) {
                        if (updateInternetAvailable(context) && ++failures >= 3) throw error
                        progress(partial.length(), true)
                        delay(1500)
                    }
                }
                if (checksum(partial) != release.sha256) { partial.delete(); throw InvalidDownload() }
                if (!partial.renameTo(target)) throw IOException("Could not save the update installer.")
                try { verifyPackage(context, target, release) }
                catch (error: Exception) { target.delete(); throw error }
                target
            }
        }

    private suspend fun fetchPart(partial: File, release: AttendanceRelease, progress: suspend (Long, Boolean) -> Unit) =
        withContext(Dispatchers.IO) {
            val start = partial.length()
            val connection = connect(release.apk, start)
            try {
                val append = when (connection.responseCode) {
                    200 -> false
                    206 -> {
                        if (!matchesRange(connection.getHeaderField("Content-Range"), start, release.size)) throw InvalidDownload()
                        true
                    }
                    416 -> { partial.delete(); throw IOException("Download range expired") }
                    else -> throw IOException("Could not download update")
                }
                var total = if (append) start else 0L
                progress(total, false)
                val buffer = ByteArray(32768)
                var lastReported = 0L
                connection.inputStream.use { input ->
                    java.io.FileOutputStream(partial, append).use { output ->
                        while (true) {
                            ensureActive()
                            val count = input.read(buffer)
                            if (count < 0) break
                            total += count
                            if (total > release.size) throw InvalidDownload()
                            output.write(buffer, 0, count)
                            val now = SystemClock.elapsedRealtime()
                            if (now - lastReported >= 150 || total == release.size) {
                                lastReported = now
                                progress(total, false)
                            }
                        }
                    }
                }
                if (total != release.size) throw IOException("Incomplete update")
            } finally { connection.disconnect() }
        }

    private fun connect(initial: URI, start: Long = 0): HttpURLConnection {
        var destination = initial
        repeat(6) {
            if (!AttendanceRelease.allowedDownloadHost(destination)) throw IOException("Unexpected update download site.")
            val connection = destination.toURL().openConnection() as HttpURLConnection
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 7000
            connection.readTimeout = 20000
            connection.useCaches = false
            connection.setRequestProperty("Accept-Encoding", "identity")
            if (start > 0) connection.setRequestProperty("Range", "bytes=$start-")
            try {
                val status = connection.responseCode
                if (status !in listOf(301, 302, 303, 307, 308)) return connection
                val redirect = connection.getHeaderField("Location") ?: throw IOException("Missing update redirect.")
                destination = destination.resolve(redirect)
            } catch (error: Exception) {
                connection.disconnect()
                throw error
            }
            connection.disconnect()
        }
        throw IOException("Too many update redirects.")
    }

    @Suppress("DEPRECATION")
    private fun verifyPackage(context: Context, apk: File, release: AttendanceRelease) {
        val manager = context.packageManager
        val flag = PackageManager.GET_SIGNING_CERTIFICATES
        val incoming = manager.getPackageArchiveInfo(apk.absolutePath, flag)
            ?: throw IOException("Android could not read the downloaded installer.")
        val installed = manager.getPackageInfo(context.packageName, flag)
        val before = installed.signingInfo?.apkContentsSigners?.toSet().orEmpty()
        val after = incoming.signingInfo?.apkContentsSigners?.toSet().orEmpty()
        if (incoming.packageName != context.packageName || incoming.longVersionCode != release.versionCode.toLong() ||
            before.isEmpty() || before != after) {
            throw IOException("This installer does not match the signing identity of your installed app.")
        }
    }

    private fun checksum(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(32768)
            while (true) {
                val count = input.read(buffer)
                if (count == -1) break
                digest.update(buffer, 0, count)
            }
        }
        return digest.digest().hex()
    }

    private fun ByteArray.hex() = joinToString("") { "%02x".format(it) }
}
