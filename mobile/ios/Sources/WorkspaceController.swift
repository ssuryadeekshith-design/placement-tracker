import UIKit
import WebKit
import NetworkExtension
import AudioToolbox
import CoreLocation
import UserNotifications

private final class AttendanceHandler: NSObject, WKScriptMessageHandlerWithReply {
    weak var owner: WorkspaceController?
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard let owner = owner else { replyHandler(nil, "The app is closing."); return }
        owner.receive(message, reply: replyHandler)
    }
}

final class WorkspaceController: UIViewController, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, URLSessionTaskDelegate {
    private var web: WKWebView!
    private let location = OfficeLocation()
    private var checking = false
    private let status = UILabel()
    private let retry = UIButton(type: .system)
    private var exports: [ObjectIdentifier: URL] = [:]

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    override func viewDidLoad() {
        super.viewDidLoad()
        // Maroon behind the web page (and under the status bar) so loading never flashes white.
        view.backgroundColor = UIColor(red: 61/255, green: 10/255, blue: 24/255, alpha: 1)
        let handler = AttendanceHandler(); handler.owner = self
        let configuration = WKWebViewConfiguration()
        WorkdayPhone.prepareInstallation()
        configuration.websiteDataStore = .default()
        configuration.userContentController.addUserScript(WKUserScript(source: "window.shikshavertexKeychainAuth = true;", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        configuration.limitsNavigationsToAppBoundDomains = true
        configuration.userContentController.addScriptMessageHandler(handler, contentWorld: .page, name: "attendance")
        web = WKWebView(frame: .zero, configuration: configuration)
        web.isOpaque = false
        web.backgroundColor = view.backgroundColor
        web.scrollView.backgroundColor = view.backgroundColor
        web.navigationDelegate = self; web.uiDelegate = self
        web.translatesAutoresizingMaskIntoConstraints = false
        web.allowsBackForwardNavigationGestures = true
        status.text = "Connecting to the server. Please wait a moment..."
        status.numberOfLines = 0; status.textAlignment = .center
        status.font = .preferredFont(forTextStyle: .body)
        status.textColor = .secondaryLabel; status.translatesAutoresizingMaskIntoConstraints = false
        retry.setTitle("Try again", for: .normal); retry.isHidden = true
        retry.translatesAutoresizingMaskIntoConstraints = false
        retry.addTarget(self, action: #selector(loadWorkspace), for: .touchUpInside)
        view.addSubview(web); view.addSubview(status); view.addSubview(retry)
        NSLayoutConstraint.activate([
            web.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor), web.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            web.leadingAnchor.constraint(equalTo: view.leadingAnchor), web.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            status.centerYAnchor.constraint(equalTo: view.centerYAnchor), status.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 30),
            status.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -30),
            retry.topAnchor.constraint(equalTo: status.bottomAnchor, constant: 20), retry.centerXAnchor.constraint(equalTo: view.centerXAnchor)
        ])
        NotificationCenter.default.addObserver(self, selector: #selector(backgrounded), name: UIApplication.didEnterBackgroundNotification, object: nil)
        loadWorkspace()
    }

    @objc private func loadWorkspace() {
        status.text = "Connecting to the server. Please wait a moment..."
        status.isHidden = false; retry.isHidden = true; web.isHidden = true
        var request = URLRequest(url: OfficePolicy.origin); request.timeoutInterval = 120
        web.load(request)
    }
    @objc private func backgrounded() { location.cancel() }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard OfficePolicy.trusted(webView.url) else { return }
        web.isHidden = false; status.isHidden = true; retry.isHidden = true
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failed(error) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(error) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { failed(OfficeFailure.message("The workspace needs to reload.")) }
    private func failed(_ error: Error) {
        if (error as NSError).code == NSURLErrorCancelled { return }
        status.text = "The workspace could not connect. Check your internet connection, then try again."
        status.isHidden = false; retry.isHidden = false; web.isHidden = true
    }
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = navigationAction.request.url
        if navigationAction.shouldPerformDownload, OfficePolicy.trusted(navigationAction.sourceFrame.request.url),
           OfficePolicy.trusted(url) || url?.absoluteString.hasPrefix("blob:\(OfficePolicy.origin.absoluteString)/") == true {
            decisionHandler(.download); return
        }
        if OfficePolicy.trusted(url) { decisionHandler(.allow); return }
        if navigationAction.targetFrame?.isMainFrame == false, url?.scheme == "https",
           url?.host == "placementtracker-a1a87.firebaseapp.com" { decisionHandler(.allow); return }
        if navigationAction.navigationType == .linkActivated, let url = url, ["https", "mailto"].contains(url.scheme ?? "") { UIApplication.shared.open(url) }
        decisionHandler(.cancel)
    }
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        guard ["csv", "xlsx"].contains((suggestedFilename as NSString).pathExtension.lowercased()) else { completionHandler(nil); return }
        do {
            let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            let file = directory.appendingPathComponent((suggestedFilename as NSString).lastPathComponent)
            exports[ObjectIdentifier(download)] = file; completionHandler(file)
        } catch { completionHandler(nil) }
    }
    func downloadDidFinish(_ download: WKDownload) {
        guard let file = exports.removeValue(forKey: ObjectIdentifier(download)) else { return }
        let share = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        share.popoverPresentationController?.sourceView = view
        share.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
        share.completionWithItemsHandler = { _, _, _, _ in try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
        present(share, animated: true)
    }
    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if let file = exports.removeValue(forKey: ObjectIdentifier(download)) { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
        let alert = UIAlertController(title: "Export unavailable", message: "The report could not be downloaded. Refresh the report and try again.", preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default)); present(alert, animated: true)
    }
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url, url.scheme == "https" { UIApplication.shared.open(url) }
        return nil
    }

    func receive(_ message: WKScriptMessage, reply: @escaping (Any?, String?) -> Void) {
        if message.frameInfo.isMainFrame, OfficePolicy.trusted(message.frameInfo.request.url), OfficePolicy.trusted(web.url),
           let body = message.body as? [String: Any], let action = body["action"] as? String, action != "markAttendance" {
            receiveWorkday(action, body: body, reply: reply)
            return
        }
        guard message.frameInfo.isMainFrame, OfficePolicy.trusted(message.frameInfo.request.url), OfficePolicy.trusted(web.url),
              let body = message.body as? [String: Any], body["action"] as? String == "markAttendance",
              let eventId = body["eventId"] as? String, OfficePolicy.validEvent(eventId),
              let token = body["idToken"] as? String, token.count >= 20, token.count < 16000,
              !token.contains("\n"), !token.contains("\r"),
              let proof = body["biometricProof"] as? String, !proof.isEmpty, proof.count < 16000 else {
            reply(nil, "This attendance request was not accepted."); return
        }
        guard !checking, UIApplication.shared.applicationState == .active else { reply(nil, "Open the app and wait for the current check-in to finish."); return }
        checking = true
        Task { @MainActor in
            defer { checking = false }
            do {
                let fix = try await location.capture()
                let network = await NEHotspotNetwork.fetchCurrent()
                guard let network = network, network.ssid == OfficePolicy.ssid else {
                    throw OfficeFailure.message("You are not connected to the office. Connect to Shikshavertex_5G and enable precise location, then retry. Attendance was not marked.")
                }
                guard UIApplication.shared.applicationState == .active, OfficePolicy.trusted(web.url), OfficePolicy.fresh(fix) else {
                    throw OfficeFailure.message("The office check expired. Keep the app open and try again.")
                }
                let cookies = await web.configuration.websiteDataStore.httpCookieStore.allCookies()
                guard let device = cookies.first(where: { $0.name == "placement_device" && $0.domain.trimmingCharacters(in: CharacterSet(charactersIn: ".")) == OfficePolicy.origin.host && $0.isSecure }) else {
                    throw OfficeFailure.message("Your account session needs to refresh. Sign in again before checking in.")
                }
                var request = URLRequest(url: OfficePolicy.origin.appendingPathComponent("api/attendance"))
                request.httpMethod = "POST"; request.timeoutInterval = 30
                request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                request.setValue("\(device.name)=\(device.value)", forHTTPHeaderField: "Cookie")
                request.httpBody = try JSONSerialization.data(withJSONObject: [
                    "eventId": eventId, "biometricProof": proof,
                    "location": ["latitude": fix.coordinate.latitude, "longitude": fix.coordinate.longitude,
                                 "accuracyMeters": fix.horizontalAccuracy, "capturedAt": fix.timestamp.timeIntervalSince1970 * 1000],
                    "wifi": ["transport": "wifi", "ssid": network.ssid, "bssid": network.bssid,
                             "observedAt": Date().timeIntervalSince1970 * 1000]
                ])
                let configuration = URLSessionConfiguration.ephemeral
                configuration.allowsCellularAccess = false; configuration.waitsForConnectivity = false
                configuration.httpCookieStorage = nil; configuration.httpShouldSetCookies = false
                let session = URLSession(configuration: configuration, delegate: self, delegateQueue: .main)
                defer { session.finishTasksAndInvalidate() }
                // A write is never retried automatically; an uncertain receipt
                // must be refreshed before the employee makes another attempt.
                let (data, response) = try await session.data(for: request)
                guard let http = response as? HTTPURLResponse, OfficePolicy.trusted(http.url),
                      let result = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                    throw OfficeFailure.message("The attendance result could not be confirmed. Refresh attendance before retrying.")
                }
                reply(["status": http.statusCode, "data": result], nil)
            } catch { reply(nil, error.localizedDescription) }
        }
    }

    // Never forward a token/cookie or replay a check-in through redirects.
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}

private extension WKHTTPCookieStore {
    func allCookies() async -> [HTTPCookie] { await withCheckedContinuation { continuation in getAllCookies { continuation.resume(returning: $0) } } }
}

private extension WorkspaceController {
    func receiveWorkday(_ action: String, body: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        if action == "appUpdateInfo" {
            let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
            let previous = UserDefaults.standard.string(forKey: "attendance-last-app-version")
            UserDefaults.standard.set(version, forKey: "attendance-last-app-version")
            let upgraded = previous.map { version.compare($0, options: .numeric) == .orderedDescending } ?? false
            reply(["version": version, "language": Locale.preferredLanguages.first ?? "en", "upgraded": upgraded], nil)
            return
        }
        if action == "openAppStore" {
            guard !checking, UIApplication.shared.applicationState == .active,
                  let id = body["appId"] as? String, id.range(of: #"^[0-9]{5,20}$"#, options: .regularExpression) != nil,
                  let url = URL(string: "https://apps.apple.com/app/id\(id)") else {
                reply(nil, "The App Store link is unavailable right now."); return
            }
            UIApplication.shared.open(url, options: [:]) { opened in
                if opened { reply(NSNull(), nil) }
                else { reply(nil, "The App Store could not be opened.") }
            }
            return
        }

        if action == "authVault" {
            guard let key = body["key"] as? String, key.hasPrefix("firebase:"), key.count <= 256 else { reply(nil, "Invalid authentication storage key."); return }
            do {
                let account = "auth-\(key)"
                switch body["operation"] as? String {
                case "get":
                    if let bytes = WorkdayPhone.read(account) { reply(try JSONSerialization.jsonObject(with: bytes, options: .fragmentsAllowed), nil) }
                    else { reply(NSNull(), nil) }
                case "set":
                    guard let value = body["value"] else { reply(nil, "Invalid authentication state."); return }
                    let bytes = try JSONSerialization.data(withJSONObject: value, options: .fragmentsAllowed)
                    guard bytes.count < 65536 else { reply(nil, "Authentication state exceeds the storage limit."); return }
                    try WorkdayPhone.save(account, bytes); reply(NSNull(), nil)
                case "remove": try WorkdayPhone.save(account, nil); reply(NSNull(), nil)
                default: reply(nil, "Invalid authentication storage operation.")
                }
            } catch { reply(nil, "The phone could not access secure authentication storage.") }
            return
        }
        if action == "clearWorkdayLocal" {
            if let uid = body["uid"] as? String, OfficePolicy.validEvent(uid) {
                try? WorkdayPhone.save("pending-\(uid)", nil)
                try? WorkdayPhone.save("flag-\(uid)", nil)
            }
            Task { try? await configureReminder(nil) }
            reply(NSNull(), nil); return
        }
        if action == "pushToken" {
            Task { @MainActor in
                do { reply(["token": try await PushDelegate.token(), "environment": PushDelegate.environment], nil) }
                catch { reply(nil, error.localizedDescription) }
            }
            return
        }
        if action == "officeSettings" {
            UIApplication.shared.open(URL(string: UIApplication.openSettingsURLString)!)
            reply(["status": 200], nil); return
        }
        if action == "checkoutAlert" {
            AudioServicesPlaySystemSound(kSystemSoundID_Vibrate)
            reply(["status": 200], nil); return
        }
        if action == "printWorkday" {
            let controller = UIPrintInteractionController.shared
            controller.printFormatter = web.viewPrintFormatter()
            if UIDevice.current.userInterfaceIdiom == .pad { controller.present(from: web.bounds, in: web, animated: true, completionHandler: nil) }
            else { controller.present(animated: true, completionHandler: nil) }
            reply(["status": 200], nil); return
        }
        if action == "workdayReminder" {
            let time = body["time"] as? String
            Task { @MainActor in
                do { try await configureReminder(time); reply(["status": 200], nil) }
                catch { reply(nil, error.localizedDescription) }
            }
            return
        }
        guard ["markWorkday", "syncWorkday"].contains(action), !checking,
              UIApplication.shared.applicationState == .active,
              let token = body["idToken"] as? String, token.count >= 20, token.count < 16000,
              !token.contains("\r"), !token.contains("\n"), let uid = body["uid"] as? String, OfficePolicy.validEvent(uid) else {
            reply(nil, "Open the app and wait for the current attendance check to finish."); return
        }
        checking = true
        Task { @MainActor in
            defer { checking = false }
            let pendingKey = "pending-\(uid)"
            do {
                let credential = try WorkdayPhone.credential()
                if action == "syncWorkday" {
                    if let signal = WorkdayPhone.read("flag-\(uid)"), let type = String(data: signal, encoding: .utf8) {
                        await reportIntegrity(type, uid: uid, token: token, credential: credential)
                    }
                    guard let pending = WorkdayPhone.read(pendingKey), let request = try JSONSerialization.jsonObject(with: pending) as? [String: Any] else {
                        reply(["status": 200, "data": ["pending": false]], nil); return
                    }
                    let fix = request["location"] as? [String: Any]
                    let captured = fix?["capturedAt"] as? Double ?? 0
                    if Date().timeIntervalSince1970 * 1000 - captured > 300000 {
                        try WorkdayPhone.save(pendingKey, nil)
                        reply(["status": 409, "data": ["error": "Your saved office checks expired. Try again or request a correction."]], nil); return
                    }
                    let requiresWifi = request["requireWifi"] as? Bool ?? true
                    if requiresWifi {
                        let savedWifi = request["wifi"] as? [String: Any]
                        guard let network = await NEHotspotNetwork.fetchCurrent(), network.bssid.lowercased() == (savedWifi?["bssid"] as? String)?.lowercased() else {
                            reply(["status": 200, "data": ["pending": true]], nil); return
                        }
                    }
                    let result = try await sendWorkday(pending: pending, key: pendingKey, token: token, credential: credential, officeOnly: requiresWifi)
                    reply(result, nil); return
                }
                guard let day = body["date"] as? String, day.range(of: "^\\d{4}-\\d{2}-\\d{2}$", options: .regularExpression) != nil,
                      let kind = body["kind"] as? String, ["in", "out"].contains(kind),
                      let offices = body["offices"] as? [[String: Any]], offices.count <= 20 else {
                    throw OfficeFailure.message("Refresh today’s attendance and try again.")
                }
                let enrollKey = "enrolled-\(uid)"
                if WorkdayPhone.read(enrollKey) == nil {
                    let (status, result) = try await workdayRequest("phone", body: Data("{}".utf8), token: token, credential: credential, officeOnly: false)
                    guard status == 200 else { reply(["status": status, "data": result], nil); return }
                    try WorkdayPhone.save(enrollKey, Data([1]))
                }
                if WorkdayPhone.modified {
                    await reportIntegrity("modified-device", uid: uid, token: token, credential: credential)
                    throw OfficeFailure.message("This phone shows signs of device modification. Attendance was blocked.")
                }
                guard !offices.isEmpty else { throw OfficeFailure.message("HR must configure an office geofence before attendance can be marked.") }
                try await location.ensurePermission()
                workdayProgress("Checking location...")
                let fix: CLLocation
                do {
                    fix = try await location.capture { point in
                        _ = try OfficePolicy.locateOffice(at: point, offices: offices)
                    }
                }
                catch OfficeFailure.simulated {
                    await reportIntegrity("mock-location", uid: uid, token: token, credential: credential)
                    throw OfficeFailure.simulated
                }
                let office = try OfficePolicy.locateOffice(at: fix, offices: offices)
                var wifi: [String: Any]?
                if !office.bssids.isEmpty {
                    workdayProgress(office.requireWifi ? "Checking office Wi-Fi..." : "Checking for optional office Wi-Fi...")
                    if let current = await NEHotspotNetwork.fetchCurrent(), office.bssids.contains(current.bssid.lowercased()) {
                        wifi = ["transport": "wifi", "bssid": current.bssid, "observedAt": Date().timeIntervalSince1970 * 1000]
                    }
                } else if office.requireWifi {
                    throw OfficeFailure.message("HR must configure approved Wi-Fi BSSIDs for this office.")
                }
                if office.requireWifi && wifi == nil {
                    throw OfficeFailure.message("You’re not connected to the office Wi-Fi. Open Settings → Wi-Fi, connect, then try again.")
                }
                guard UIApplication.shared.applicationState == .active, OfficePolicy.trusted(web.url) else {
                    throw OfficeFailure.message("Attendance was interrupted. Open the app and try again.")
                }
                var payload: [String: Any] = [
                    "date": day, "kind": kind, "attemptId": UUID().uuidString, "confirmedEarly": body["confirmedEarly"] as? Bool ?? false,
                    "requireWifi": office.requireWifi,
                    "location": ["latitude": fix.coordinate.latitude, "longitude": fix.coordinate.longitude,
                                 "accuracyMeters": fix.horizontalAccuracy, "capturedAt": fix.timestamp.timeIntervalSince1970 * 1000]
                ]
                if let wifi = wifi { payload["wifi"] = wifi }
                if kind == "in" {
                    let evidence = try JSONSerialization.data(withJSONObject: payload)
                    let (optionStatus, challenge) = try await workdayRequest("passkey/options", body: evidence, token: token,
                                                                             credential: credential, officeOnly: office.requireWifi)
                    guard optionStatus == 200, let options = challenge["options"] as? [String: Any],
                          let challengeId = challenge["challengeId"] as? String else {
                        reply(["status": optionStatus == 200 ? 503 : optionStatus, "data": challenge], nil); return
                    }
                    guard OfficePolicy.trusted(web.url) else { throw OfficeFailure.message("Open the attendance workspace and try again.") }
                    workdayProgress("Verify your passkey...")
                    let result = try await web.callAsyncJavaScript("return await window.shikshavertexPasskey(options);",
                                                                  arguments: ["options": options], in: nil, contentWorld: .page)
                    guard let assertion = result as? [String: Any], OfficePolicy.trusted(web.url) else {
                        throw OfficeFailure.message("Passkey verification did not finish. Try again from the attendance workspace.")
                    }
                    let response = try JSONSerialization.data(withJSONObject: ["challengeId": challengeId, "response": assertion])
                    let (verifyStatus, verified) = try await workdayRequest("passkey/verify", body: response, token: token,
                                                                           credential: credential, officeOnly: office.requireWifi)
                    guard verifyStatus == 200, let proof = verified["proof"] as? String else {
                        reply(["status": verifyStatus == 200 ? 503 : verifyStatus, "data": verified], nil); return
                    }
                    payload["biometricProof"] = proof
                }
                let request = try JSONSerialization.data(withJSONObject: payload)
                try WorkdayPhone.save(pendingKey, request)
                workdayProgress("Saving attendance...")
                let result = try await sendWorkday(pending: request, key: pendingKey, token: token, credential: credential, officeOnly: office.requireWifi)
                if let payload = result["data"] as? [String: Any], payload["record"] != nil {
                    UINotificationFeedbackGenerator().notificationOccurred(.success)
                    if body["sound"] as? Bool == true { AudioServicesPlaySystemSound(1057) }
                    UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: ["workday-\(day)"])
                    UserDefaults.standard.set(day, forKey: "markedWorkday")
                }
                reply(result, nil)
            } catch { reply(nil, error.localizedDescription) }
        }
    }

    func workdayProgress(_ message: String) {
        guard let data = try? JSONSerialization.data(withJSONObject: [message]), let argument = String(data: data, encoding: .utf8) else { return }
        web.evaluateJavaScript("window.dispatchEvent(new CustomEvent('workday-progress', {detail: \(argument)[0]}))", completionHandler: nil)
    }

    func sendWorkday(pending: Data, key: String, token: String, credential: String, officeOnly: Bool) async throws -> [String: Any] {
        do {
            let (status, result) = try await workdayRequest("mark", body: pending, token: token, credential: credential, officeOnly: officeOnly)
            if status >= 500 || status == 429 { return ["status": 200, "data": ["pending": true]] }
            try WorkdayPhone.save(key, nil)
            return ["status": status, "data": result]
        } catch is URLError { return ["status": 200, "data": ["pending": true]] }
    }

    func reportIntegrity(_ signal: String, uid: String, token: String, credential: String) async {
        let key = "flag-\(uid)"
        do {
            let body = try JSONSerialization.data(withJSONObject: ["signal": signal])
            let (status, _) = try await workdayRequest("integrity", body: body, token: token, credential: credential, officeOnly: false)
            try WorkdayPhone.save(key, status == 200 ? nil : Data(signal.utf8))
        } catch { try? WorkdayPhone.save(key, Data(signal.utf8)) }
    }

    func workdayRequest(_ endpoint: String, body: Data, token: String, credential: String, officeOnly: Bool) async throws -> (Int, [String: Any]) {
        let cookies = await web.configuration.websiteDataStore.httpCookieStore.allCookies()
        guard OfficePolicy.trusted(web.url),
              let binding = cookies.first(where: { $0.name == "placement_device" && $0.domain.trimmingCharacters(in: CharacterSet(charactersIn: ".")) == OfficePolicy.origin.host && $0.isSecure }) else {
            throw OfficeFailure.message("Refresh your signed-in workspace and try again.")
        }
        var request = URLRequest(url: OfficePolicy.origin.appendingPathComponent("api/workday/\(endpoint)"))
        request.httpMethod = "POST"; request.timeoutInterval = 14; request.httpBody = body
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("\(binding.name)=\(binding.value)", forHTTPHeaderField: "Cookie")
        request.setValue(credential, forHTTPHeaderField: "X-Attendance-Phone")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let config = URLSessionConfiguration.ephemeral
        config.allowsCellularAccess = !officeOnly; config.httpCookieStorage = nil; config.httpShouldSetCookies = false
        let connection = URLSession(configuration: config, delegate: self, delegateQueue: .main)
        defer { connection.finishTasksAndInvalidate() }
        let (data, response) = try await connection.data(for: request)
        guard let http = response as? HTTPURLResponse, OfficePolicy.trusted(http.url) else { throw URLError(.badServerResponse) }
        let payload = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        return (http.statusCode, payload)
    }

    func configureReminder(_ time: String?) async throws {
        let center = UNUserNotificationCenter.current()
        let pending = await center.pendingNotificationRequests()
        center.removePendingNotificationRequests(withIdentifiers: pending.map(\.identifier).filter { $0.hasPrefix("workday-") })
        guard let time = time, !time.isEmpty else { return }
        let hm = time.split(separator: ":").compactMap { Int($0) }
        guard hm.count == 2, (0...23).contains(hm[0]), (0...59).contains(hm[1]) else { throw OfficeFailure.message("Choose a valid reminder time.") }
        guard try await center.requestAuthorization(options: [.alert, .sound]) else { throw OfficeFailure.message("Allow attendance notifications in iPhone Settings.") }
        var india = Calendar(identifier: .gregorian)
        india.timeZone = TimeZone(identifier: "Asia/Kolkata")!
        let date = Date()
        for day in 0..<30 {
            guard let next = india.date(byAdding: .day, value: day, to: date),
                  let fire = india.date(bySettingHour: hm[0], minute: hm[1], second: 0, of: next), fire > date else { continue }
            var stamp = india.dateComponents([.year, .month, .day, .hour, .minute], from: fire)
            stamp.timeZone = india.timeZone
            let dayKey = String(format: "%04d-%02d-%02d", stamp.year ?? 0, stamp.month ?? 0, stamp.day ?? 0)
            if dayKey == UserDefaults.standard.string(forKey: "markedWorkday") { continue }
            let content = UNMutableNotificationContent(); content.title = "Mark your attendance"; content.body = "Open Shikhavertex employee workspace when you’re at the office."; content.sound = .default
            try await center.add(UNNotificationRequest(identifier: "workday-\(dayKey)", content: content, trigger: UNCalendarNotificationTrigger(dateMatching: stamp, repeats: false)))
        }
    }
}
