import CoreLocation
import Foundation

// A single explicit check-in request. No continuous or background tracking.
final class OfficeLocation: NSObject, CLLocationManagerDelegate {
    private let manager = CLLocationManager()
    private var pending: CheckedContinuation<CLLocation, Error>?
    private var permission: CheckedContinuation<Void, Error>?
    private var deadline: Timer?
    private var assessment: ((CLLocation) throws -> Void)?
    private var bestRejection: (accuracy: CLLocationAccuracy, error: Error)?

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBest
    }

    func ensurePermission() async throws {
        switch manager.authorizationStatus {
        case .notDetermined:
            try await withCheckedThrowingContinuation { continuation in
                permission = continuation
                manager.requestWhenInUseAuthorization()
            }
        case .authorizedAlways, .authorizedWhenInUse:
            guard manager.accuracyAuthorization == .fullAccuracy else { throw OfficeFailure.message("Enable Precise Location in iPhone Settings, then retry.") }
        default: throw OfficeFailure.message("Allow precise location in iPhone Settings to verify office attendance.")
        }
    }

    func capture(assessment: ((CLLocation) throws -> Void)? = nil) async throws -> CLLocation {
        guard pending == nil else { throw OfficeFailure.message("A location check is already running.") }
        return try await withCheckedThrowingContinuation { continuation in
            pending = continuation
            self.assessment = assessment
            deadline = Timer.scheduledTimer(withTimeInterval: 25, repeats: false) { [weak self] _ in
                guard let self = self else { return }
                self.finish(.failure(self.bestRejection?.error ?? OfficeFailure.message(
                    "No fresh location reading was available. Wait a moment, then try again from inside the office.")))
            }
            authorize()
        }
    }

    private func authorize() {
        switch manager.authorizationStatus {
        case .notDetermined: manager.requestWhenInUseAuthorization()
        case .authorizedAlways, .authorizedWhenInUse:
            guard manager.accuracyAuthorization == .fullAccuracy else {
                finish(.failure(OfficeFailure.message("Enable Precise Location in Settings → Shikhavertex employee workspace → Location, then retry."))); return
            }
            manager.startUpdatingLocation()
        default: finish(.failure(OfficeFailure.message("Allow location while using Shikhavertex employee workspace in iPhone Settings before checking in.")))
        }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        if let completion = permission, manager.authorizationStatus != .notDetermined {
            permission = nil
            if [.authorizedAlways, .authorizedWhenInUse].contains(manager.authorizationStatus), manager.accuracyAuthorization == .fullAccuracy {
                completion.resume()
            } else { completion.resume(throwing: OfficeFailure.message("Allow precise location in iPhone Settings to verify office attendance.")) }
        }
        if pending != nil { authorize() }
    }
    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard pending != nil else { return }
        for point in locations.reversed() {
            if point.sourceInformation?.isSimulatedBySoftware == true || point.sourceInformation?.isProducedByAccessory == true {
                finish(.failure(OfficeFailure.simulated)); return
            }
            guard OfficePolicy.fresh(point) else { continue }
            do {
                try assessment?(point)
                finish(.success(point))
                return
            } catch {
                if point.horizontalAccuracy <= (bestRejection?.accuracy ?? .infinity) {
                    bestRejection = (point.horizontalAccuracy, error)
                }
            }
        }
    }
    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        switch (error as? CLError)?.code {
        case .locationUnknown: return
        case .denied:
            finish(.failure(OfficeFailure.message("Location access is unavailable. Check Location Services and the app’s location permission in iPhone Settings.")))
        default:
            finish(.failure(OfficeFailure.message("A fresh location reading was unavailable. Try again from inside the office.")))
        }
    }
    func cancel() { finish(.failure(OfficeFailure.message("Check-in was interrupted. Refresh attendance before retrying."))) }
    private func finish(_ result: Result<CLLocation, Error>) {
        guard let continuation = pending else { return }
        pending = nil; deadline?.invalidate(); deadline = nil
        assessment = nil
        bestRejection = nil
        manager.stopUpdatingLocation()
        continuation.resume(with: result)
    }
}
