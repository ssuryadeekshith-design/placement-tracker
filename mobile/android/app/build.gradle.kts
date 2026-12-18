import java.net.URI

plugins {
    id("com.android.application")
    id("com.google.gms.google-services")
    id("org.jetbrains.kotlin.android")
}

fun attendanceApiUrl(): String {
    // An empty property/environment variable must not erase the hosted default.
    val url = sequenceOf(providers.gradleProperty("ATTENDANCE_API_URL").orNull,
        providers.environmentVariable("ATTENDANCE_API_URL").orNull,
        "https://placement-tracker-lyjf.onrender.com/api")
        .first { !it.isNullOrBlank() }!!.trim().trimEnd('/')
    val uri = URI(url)
    val localDebugHost = uri.scheme == "http" && uri.host in setOf("localhost", "127.0.0.1", "10.0.2.2")
    require((uri.scheme == "https" || localDebugHost) && uri.host != null && uri.userInfo == null && uri.query == null && uri.fragment == null) {
        "ATTENDANCE_API_URL must be an HTTPS API address (HTTP is allowed only for a local debug host)."
    }
    return url
}
fun literal(value: String) = "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n").replace("\r", "") + "\""

val distribution = providers.gradleProperty("ATTENDANCE_DISTRIBUTION").orElse("direct").get()
require(distribution in setOf("direct", "play"))
val playBuild = distribution == "play"

android {
    namespace = "in.shikshavertex.attendance"
    compileSdk = 35
    buildToolsVersion = "35.0.0"
    defaultConfig {
        applicationId = "in.shikshavertex.attendance"
        minSdk = 28
        targetSdk = 35
        versionCode = 43
        versionName = "1.41"
        buildConfigField("String", "API_BASE_URL", literal(attendanceApiUrl()))
        buildConfigField("boolean", "PLAY_BUILD", playBuild.toString())
    }
    buildFeatures { buildConfig = true }
    sourceSets.getByName("main").assets.srcDir("../../../client/src/guide-content")
    sourceSets.getByName("main").assets.srcDir("../../../client/src/update-copy")
    if (playBuild) sourceSets.getByName("release").manifest.srcFile("src/play/AndroidManifest.xml")
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildTypes {
        release {
            isMinifyEnabled = false
            // Configure a private release signing key in Android Studio; never commit it.
        }
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.fragment:fragment-ktx:1.8.5")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("com.google.android.play:app-update:2.1.0")
    implementation("androidx.work:work-runtime-ktx:2.10.0")
    implementation("androidx.credentials:credentials:1.3.0")
    implementation("androidx.credentials:credentials-play-services-auth:1.3.0")
    implementation("com.google.firebase:firebase-auth:23.1.0")
    implementation("com.google.firebase:firebase-messaging:24.1.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-play-services:1.9.0")
    testImplementation("junit:junit:4.13.2")
    // Android unit tests only get empty org.json stubs; use the real library so JSON parsing can be tested.
    testImplementation("org.json:json:20240303")
}
