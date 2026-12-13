import Foundation
import Security

// ThisDeviceOnly prevents the attendance credential and queued fixes migrating
// to another phone through iCloud Keychain or a backup.
enum WorkdayPhone {
    private static let service = "in.shikshavertex.attendance.workday"
    private static let authService = "in.shikshavertex.attendance.firebase-auth"
    private static func query(_ name: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: name.hasPrefix("auth-") ? authService : service, kSecAttrAccount as String: name]
    }
    static func read(_ name: String) -> Data? {
        var request = query(name)
        request[kSecReturnData as String] = true
        request[kSecMatchLimit as String] = kSecMatchLimitOne
        var value: CFTypeRef?
        guard SecItemCopyMatching(request as CFDictionary, &value) == errSecSuccess else { return nil }
        return value as? Data
    }
    static func save(_ name: String, _ data: Data?) throws {
        let selector = query(name)
        guard let data = data else { SecItemDelete(selector as CFDictionary); return }
        let update = SecItemUpdate(selector as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if update == errSecSuccess { return }
        guard update == errSecItemNotFound else { throw OfficeFailure.message("Could not securely save attendance on this phone.") }
        var item = selector
        item[kSecValueData as String] = data
        item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw OfficeFailure.message("Could not securely save attendance on this phone.") }
    }
    static func prepareInstallation() {
        // A Keychain item can survive reinstall on the same phone. An app with
        // a fresh data container starts with no account or device credential.
        if !UserDefaults.standard.bool(forKey: "workdayInstallation") {
            for scope in [service, authService] {
                SecItemDelete([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: scope] as CFDictionary)
            }
            UserDefaults.standard.set(true, forKey: "workdayInstallation")
        }
    }
    static func credential() throws -> String {
        prepareInstallation()
        if let saved = read("phone"), let secret = String(data: saved, encoding: .utf8) { return secret }
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { throw OfficeFailure.message("Secure device registration is unavailable.") }
        let secret = bytes.map { String(format: "%02x", $0) }.joined()
        try save("phone", Data(secret.utf8))
        return secret
    }
    static var modified: Bool {
        #if targetEnvironment(simulator)
        return true
        #else
        return ["/Applications/Cydia.app", "/Library/MobileSubstrate/MobileSubstrate.dylib", "/var/jb", "/usr/sbin/sshd"].contains { FileManager.default.fileExists(atPath: $0) }
        #endif
    }
}
