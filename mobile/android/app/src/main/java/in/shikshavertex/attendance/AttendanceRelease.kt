package `in`.shikshavertex.attendance

import java.net.URI

internal data class AttendanceRelease(
    val versionCode: Int,
    val versionName: String,
    val apk: URI,
    val sha256: String,
    val size: Long,
    val notes: List<String> = emptyList(),
    val required: Boolean = false,
) {
    companion object {
        // The repository is being renamed. GitHub redirects the original path, and phones on 1.40 or
        // older only accept links on it, so release metadata keeps using it; newer apps accept both.
        private const val legacyRepository = "ssuryadeekshith-design/placement-tracker"
        private const val repository = "ssuryadeekshith-design/shikshavertex-employee-login"
        private const val packageId = "in.shikshavertex.attendance"
        val latestMetadata = URI("https://github.com/$legacyRepository/releases/latest/download/attendance-update.json")
        private val versionPattern = Regex("[0-9]+(?:[.][0-9]+){1,2}")
        private val hashPattern = Regex("[a-f0-9]{64}")
        const val maxApkBytes = 100L * 1024 * 1024

        fun validate(
            packageName: String, versionCode: Long, versionName: String,
            url: String, sha256: String, size: Long, installedVersion: Int,
        ): AttendanceRelease? {
            if (packageName != packageId || versionCode <= installedVersion || versionCode > Int.MAX_VALUE ||
                versionName.length > 24 || !versionPattern.matches(versionName) ||
                !hashPattern.matches(sha256) || size !in 1..maxApkBytes) return null
            val releasePath = Regex("https://github[.]com/(?:${Regex.escape(legacyRepository)}|${Regex.escape(repository)})/releases/download/attendance-v${Regex.escape(versionName)}-[a-f0-9]{7}/attendance[.]apk")
            if (!releasePath.matches(url)) return null
            return AttendanceRelease(versionCode.toInt(), versionName, URI(url), sha256, size)
        }

        fun allowedDownloadHost(uri: URI): Boolean =
            uri.scheme == "https" && uri.userInfo == null && uri.fragment == null && uri.port in listOf(-1, 443) &&
                uri.host in setOf("github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com")
    }
}
