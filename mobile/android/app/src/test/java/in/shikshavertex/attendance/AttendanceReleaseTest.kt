package `in`.shikshavertex.attendance

import java.net.URI
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AttendanceReleaseTest {
    private val installer = "https://github.com/ssuryadeekshith-design/placement-tracker/releases/download/attendance-v1.15-a1b2c3d/attendance.apk"

    private fun release(
        code: Long = 16, name: String = "1.15",
        url: String = installer, checksum: String = "a".repeat(64),
        size: Long = 12_000_000, pkg: String = "in.shikshavertex.attendance",
    ) = AttendanceRelease.validate(pkg, code, name, url, checksum, size, installedVersion = 15)

    @Test fun offersOnlyANewerBuildOfThisApp() {
        assertEquals(16, release()?.versionCode)
        assertNull(release(code = 15))
        assertNull(release(code = 14))
        assertNull(release(code = Long.MAX_VALUE))
        assertNull(release(pkg = "in.other.app"))
        assertNull(release(name = "1.14"))
    }

    @Test fun acceptsTheRenamedRepositoryAndKeepsTheOriginalUpdateAddress() {
        assertEquals(16, release(url = installer.replace("placement-tracker", "shikshavertex-employee-login"))?.versionCode)
        assertEquals("https://github.com/ssuryadeekshith-design/placement-tracker/releases/latest/download/attendance-update.json",
            AttendanceRelease.latestMetadata.toString())
    }

    @Test fun requiresTheExactInstallerAndIntegrityMetadata() {
        assertNull(release(url = installer.replace("github.com", "github.com.example.org")))
        assertNull(release(url = installer.replace("placement-tracker", "another-repo")))
        assertNull(release(url = installer.replace("ssuryadeekshith-design/placement-tracker", "someone-else/shikshavertex-employee-login")))
        assertNull(release(url = installer.replace("/attendance.apk", "/other.apk")))
        assertNull(release(url = "$installer?url=other"))
        assertNull(release(checksum = "a".repeat(63)))
        assertNull(release(size = 0))
        assertNull(release(size = AttendanceRelease.maxApkBytes + 1))
    }

    @Test fun onlyAppendsTheRequestedRangeOfTheSameSizedAPK() {
        assertTrue(AndroidUpdateSource.matchesRange("bytes 100-999/1000", 100, 1000))
        assertFalse(AndroidUpdateSource.matchesRange("bytes 99-999/1000", 100, 1000))
        assertFalse(AndroidUpdateSource.matchesRange("bytes 100-998/1000", 100, 1000))
        assertFalse(AndroidUpdateSource.matchesRange("bytes 100-999/1001", 100, 1000))
        assertFalse(AndroidUpdateSource.matchesRange(null, 100, 1000))
    }

    @Test fun permitsHttpsReleaseRedirectsWithoutExpandingTheTrustBoundary() {
        assertTrue(AttendanceRelease.allowedDownloadHost(URI("https://release-assets.githubusercontent.com/download?token=sample")))
        assertFalse(AttendanceRelease.allowedDownloadHost(URI("https://github.com@evil.example/install.apk")))
        assertFalse(AttendanceRelease.allowedDownloadHost(URI("http://github.com/download")))
        assertFalse(AttendanceRelease.allowedDownloadHost(URI("https://github.com:8443/download")))
    }
}
