# Android installer and app updates

The signed Android installer has one public link. Share it for first installs and for the one-time manual upgrade from version 1.13 to the first release with an in-app updater.

[Download Shikhavertex employee workspace for Android](https://github.com/ssuryadeekshith-design/shikshavertex-employee-login/releases/latest/download/Shikhavertex-employee-workspace.apk)

## What employees see

Open the downloaded APK on Android 9 or later. For an existing copy signed with the same key, choose **Update** to keep its app data. Confirm the installation in Android. If Android asks, allow installation from the app that opened the APK.

Once the update-enabled version is installed, the app checks for a newer official release when it opens or returns to the foreground. **Update** downloads and checks the signed installer inside Shikshavertex, then opens Android’s confirmation. The first in-app update may ask for permission to install from Shikshavertex. **Later** dismisses that version’s prompt for 24 hours. When Android allows notifications, periodic background checks can notify employees before they reopen the app. Android schedules those checks based on the device’s network and battery settings.

## How a release reaches the phones

For each release, increase `versionCode` and set the new `versionName` in `mobile/android/app/build.gradle.kts`. The **Build attendance APK** workflow on `main` builds, tests, signs using the existing pinned key, and verifies the package and version. It publishes `attendance.apk`, its integrity metadata and the release information together. The metadata points to that specific signed release. Phones offer an update only for a newer build and check its package, version, signing identity and checksum before handing it to Android.

Review builds are available as Actions artifacts. To provide a direct test download, run **Build attendance APK** with **publish_preview** enabled. This creates a tagged prerelease for testing. Set **preview_run_id** to reuse a successful signed build from the same Android source. The public employee download and app prompts follow the latest verified production release. A release cannot promote a build with the same or an older version code. The same public link can be shared over WhatsApp. Attaching the APK as a document shares a fixed version instead.

See the [Android signing setup](android-signing-setup.md) if a signing key needs to be restored. The Android package uses a separate distribution channel from the [iPhone app](../mobile/ios/README.md).
