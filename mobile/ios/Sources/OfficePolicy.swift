import Foundation
import CoreLocation

enum OfficePolicy {
    static let origin = URL(string: "https://placement-tracker-lyjf.onrender.com")!
    static let ssid = "Shikshavertex_5G"

    struct Site {
        let center: CLLocation
        let radius: CLLocationDistance
        let maxAccuracy: CLLocationAccuracy
        let requireWifi: Bool
        let bssids: [String]

        init?(_ fields: [String: Any]) {
            guard let latitude = fields["latitude"] as? Double, let longitude = fields["longitude"] as? Double,
                  let radius = fields["radiusMeters"] as? Double, radius.isFinite, radius > 0,
                  let maxAccuracy = fields["maxAccuracyMeters"] as? Double, maxAccuracy.isFinite, maxAccuracy > 0,
                  CLLocationCoordinate2DIsValid(CLLocationCoordinate2D(latitude: latitude, longitude: longitude)) else { return nil }
            self.center = CLLocation(latitude: latitude, longitude: longitude)
            // Indoor GPS often lands 20-40 m off: accept within 50 m of the pin, from a reading of 30 m or better.
            self.radius = min(radius, 50)
            self.maxAccuracy = min(maxAccuracy, 30)
            self.requireWifi = fields["requireWifi"] as? Bool ?? true
            self.bssids = fields["bssids"] as? [String] ?? []
        }
    }

    static func locateOffice(at fix: CLLocation, offices: [[String: Any]]) throws -> Site {
        let nearest = offices.compactMap(Site.init).map { ($0, fix.distance(from: $0.center)) }.sorted { $0.1 < $1.1 }
        guard let closest = nearest.first else { throw OfficeFailure.message("HR must configure an office geofence before attendance can be marked.") }
        if let match = nearest.first(where: { site, distance in
            fix.horizontalAccuracy <= min(site.maxAccuracy, site.radius) && distance <= site.radius
        }) {
            return match.0
        }
        let (site, distance) = closest
        if fix.horizontalAccuracy > min(site.maxAccuracy, site.radius) {
            throw OfficeFailure.message("Location is on, but the reading is only accurate to about \(Int(fix.horizontalAccuracy.rounded(.up))) m. Try again from inside the office.")
        }
        if distance - fix.horizontalAccuracy > site.radius {
            throw OfficeFailure.message("You’re \(Int(distance.rounded())) m away from the office. Go to the office and try again.")
        }
        let distanceMeters = Int(distance.rounded())
        let accuracyMeters = Int(fix.horizontalAccuracy.rounded(.up))
        let radiusMeters = Int(site.radius.rounded())
        throw OfficeFailure.message("Your phone places you about \(distanceMeters) m from the office pin (±\(accuracyMeters) m), just outside the \(radiusMeters) m check-in area. Wait a few seconds and try again. If this keeps happening inside the office, ask HR to check the office pin.")
    }

    static func trusted(_ url: URL?) -> Bool {
        guard let url = url else { return false }
        return url.scheme == "https" && url.host == origin.host && (url.port == nil || url.port == 443)
    }

    static func validEvent(_ value: String) -> Bool {
        value.range(of: "^[A-Za-z0-9_-]{1,128}$", options: .regularExpression) != nil
    }

    static func fresh(_ location: CLLocation, now: Date = Date()) -> Bool {
        let age = now.timeIntervalSince(location.timestamp)
        return location.horizontalAccuracy > 0 && location.horizontalAccuracy <= 50 && age >= -5 && age <= 15 &&
            CLLocationCoordinate2DIsValid(location.coordinate) && location.sourceInformation?.isSimulatedBySoftware != true
    }
}

enum OfficeFailure: LocalizedError {
    case message(String)
    case simulated
    var errorDescription: String? {
        switch self {
        case .message(let text): return text
        case .simulated: return "A simulated location was detected. Attendance was blocked."
        }
    }
}
