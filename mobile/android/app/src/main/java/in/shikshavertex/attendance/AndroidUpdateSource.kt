package `in`.shikshavertex.attendance

import android.content.Context
import android.content.pm.PackageManager
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.security.MessageDigest
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import org.json.JSONObject

internal object AndroidUpdateSource {
    private const val metadataLimit = 8192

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
            )
        } finally { connection.disconnect() }
    }

    suspend fun download(context: Context, release: AttendanceRelease): File = withContext(Dispatchers.IO) {
        val directory = File(context.cacheDir, "attendance-updates")
        if (!directory.exists() && !directory.mkdirs()) throw IOException("Could not prepare storage for the update.")
        // A cache file survives permission and Activity changes. Its contents
        // are revalidated before use.
        val target = File(directory, "attendance-${release.versionCode}.apk")
        if (target.isFile && target.length() == release.size && checksum(target) == release.sha256) {
            verifyPackage(context, target, release)
            return@withContext target
        }
        val partial = File.createTempFile("download-", ".part", directory)
        try {
            val connection = connect(release.apk)
            try {
                if (connection.responseCode != 200) throw IOException("Could not download the update.")
                val digest = MessageDigest.getInstance("SHA-256")
                connection.inputStream.use { input ->
                    partial.outputStream().use { output ->
                        val buffer = ByteArray(32768)
                        var total = 0L
                        while (true) {
                            ensureActive()
                            val count = input.read(buffer)
                            if (count == -1) break
                            total += count
                            if (total > release.size) throw IOException("The update download is larger than expected.")
                            digest.update(buffer, 0, count)
                            output.write(buffer, 0, count)
                        }
                        if (total != release.size || digest.digest().hex() != release.sha256) {
                            throw IOException("The update download could not be verified. Try downloading it again.")
                        }
                    }
                }
            } finally { connection.disconnect() }
            // Android's archive reader identifies the base APK by its extension.
            if (!partial.renameTo(target)) throw IOException("Could not save the update installer.")
            try { verifyPackage(context, target, release) }
            catch (error: Exception) { target.delete(); throw error }
            target
        } finally { partial.delete() }
    }

    private fun connect(initial: URI): HttpURLConnection {
        var destination = initial
        repeat(6) {
            if (!AttendanceRelease.allowedDownloadHost(destination)) throw IOException("Unexpected update download site.")
            val connection = destination.toURL().openConnection() as HttpURLConnection
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 7000
            connection.readTimeout = 20000
            connection.useCaches = false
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
