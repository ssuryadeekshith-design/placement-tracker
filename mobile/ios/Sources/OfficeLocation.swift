import CoreLocation
import Foundation

// A single explicit check-in request. No continuous or background tracking.
final class OfficeLocation: NSObject, CLLocationManagerDelegate {
    private let manager = CLLocationManager()
    private var pending: CheckedContinuation<CLLocation, Error>?
    private var permission: CheckedContinuation<Void, Error>?
    private var deadline: Timer?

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

    func capture() async throws -> CLLocation {
        guard pending == nil else { throw OfficeFailure.message("A location check is already running.") }
        return try await withCheckedThrowingContinuation { continuation in
            pending = continuation
            deadline = Timer.scheduledTimer(withTimeInterval: 25, repeats: false) { [weak self] _ in
                self?.finish(.failure(OfficeFailure.message("Location lookup timed out. Enable precise location and try again.")))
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
        if let point = locations.last {
            if point.sourceInformation?.isSimulatedBySoftware == true || point.sourceInformation?.isProducedByAccessory == true {
                finish(.failure(OfficeFailure.simulated)); return
            }
            if OfficePolicy.fresh(point) { finish(.success(point)) }
        }
    }
    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        if (error as? CLError)?.code == .locationUnknown { return }
        finish(.failure(OfficeFailure.message("A precise location could not be obtained. Check iPhone location permissions and retry.")))
    }
    func cancel() { finish(.failure(OfficeFailure.message("Check-in was interrupted. Refresh attendance before retrying."))) }
    private func finish(_ result: Result<CLLocation, Error>) {
        guard let continuation = pending else { return }
        pending = nil; deadline?.invalidate(); deadline = nil
        manager.stopUpdatingLocation()
        continuation.resume(with: result)
    }
}
