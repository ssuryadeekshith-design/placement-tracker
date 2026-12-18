import SwiftUI
import UserNotifications

@main
struct ShikshavertexApp: App {
    @UIApplicationDelegateAdaptor(PushDelegate.self) private var pushDelegate
    var body: some Scene { WindowGroup { Workspace().ignoresSafeArea(edges: .bottom) } }
}

private struct Workspace: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> WorkspaceController { WorkspaceController() }
    func updateUIViewController(_ controller: WorkspaceController, context: Context) {}
}

/// Gets this iPhone's Apple push address so HR messages arrive as notifications, and shows them while the app is open.
final class PushDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    private static var waiting: [CheckedContinuation<String, Error>] = []

    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        let token = deviceToken.map { String(format: "%02x", $0) }.joined()
        let continuations = Self.waiting; Self.waiting = []
        continuations.forEach { $0.resume(returning: token) }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        let continuations = Self.waiting; Self.waiting = []
        continuations.forEach { $0.resume(throwing: error) }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .list, .sound]
    }

    /// Asks for notification permission (once; iOS remembers the answer) and returns the push token.
    @MainActor static func token() async throws -> String {
        let center = UNUserNotificationCenter.current()
        guard try await center.requestAuthorization(options: [.alert, .sound, .badge]) else {
            throw OfficeFailure.message("Notifications are off for this app. Turn them on in iPhone Settings to get HR messages.")
        }
        return try await withCheckedThrowingContinuation { continuation in
            waiting.append(continuation)
            UIApplication.shared.registerForRemoteNotifications()
        }
    }

    /// Debug builds talk to Apple's sandbox; TestFlight and App Store builds use production.
    static var environment: String {
        #if DEBUG
        return "sandbox"
        #else
        return "production"
        #endif
    }
}
