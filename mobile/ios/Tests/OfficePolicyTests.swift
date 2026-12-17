import XCTest
import CoreLocation

final class OfficePolicyTests: XCTestCase {
    func testOriginIsExactAndHTTPS() {
        XCTAssertTrue(OfficePolicy.trusted(URL(string: "https://placement-tracker-lyjf.onrender.com/api/attendance")))
        for value in ["http://placement-tracker-lyjf.onrender.com", "https://placement-tracker-lyjf.onrender.com.evil.test", "https://evil.test", "https://placement-tracker-lyjf.onrender.com:444"] {
            XCTAssertFalse(OfficePolicy.trusted(URL(string: value)))
        }
    }
    func testAttendanceCannotUseAnOldOrImpreciseFix() {
        let now = Date()
        func fix(_ age: TimeInterval, _ accuracy: Double) -> CLLocation {
            CLLocation(coordinate: CLLocationCoordinate2D(latitude: 12.912773610440954, longitude: 77.62322878099566), altitude: 0, horizontalAccuracy: accuracy, verticalAccuracy: 5, timestamp: now.addingTimeInterval(-age))
        }
        XCTAssertTrue(OfficePolicy.fresh(fix(1, 5), now: now))
        XCTAssertFalse(OfficePolicy.fresh(fix(20, 5), now: now))
        XCTAssertFalse(OfficePolicy.fresh(fix(0, 100), now: now))
        XCTAssertFalse(OfficePolicy.fresh(fix(0, -1), now: now))
        XCTAssertFalse(OfficePolicy.fresh(fix(-10, 5), now: now))
    }
    func testEventIdCannotChangeTheNativeEndpoint() {
        XCTAssertTrue(OfficePolicy.validEvent("daily-2026-11-09"))
        XCTAssertFalse(OfficePolicy.validEvent("../session"))
        XCTAssertFalse(OfficePolicy.validEvent(""))
    }
    func testClosestOfficeUsesItsOwnWifiPolicy() throws {
        let first: [String: Any] = ["latitude": 12.9, "longitude": 77.6, "radiusMeters": 100.0, "maxAccuracyMeters": 50.0]
        var second = first
        second["latitude"] = 12.9005
        second["requireWifi"] = false
        func fix(_ latitude: Double, accuracy: Double = 5) -> CLLocation {
            CLLocation(coordinate: CLLocationCoordinate2D(latitude: latitude, longitude: 77.6), altitude: 0, horizontalAccuracy: accuracy, verticalAccuracy: 5, timestamp: Date())
        }
        XCTAssertTrue(try OfficePolicy.locateOffice(at: fix(12.9), offices: [first, second]).requireWifi)
        XCTAssertFalse(try OfficePolicy.locateOffice(at: fix(12.9005), offices: [first, second]).requireWifi)
        XCTAssertThrowsError(try OfficePolicy.locateOffice(at: fix(13), offices: [first, second])) {
            XCTAssertTrue($0.localizedDescription.contains("away from the office"))
        }
        XCTAssertNoThrow(try OfficePolicy.locateOffice(at: fix(12.9, accuracy: 30), offices: [first, second]))
        XCTAssertThrowsError(try OfficePolicy.locateOffice(at: fix(12.9, accuracy: 31), offices: [first, second])) {
            XCTAssertTrue($0.localizedDescription.contains("Location is on"))
        }
        XCTAssertThrowsError(try OfficePolicy.locateOffice(at: fix(12.8995, accuracy: 10), offices: [first, second])) {
            XCTAssertTrue($0.localizedDescription.contains("±10 m"))
            XCTAssertTrue($0.localizedDescription.contains("just outside the 50 m check-in area"))
        }
        // Indoor GPS drifting 28 m from the pin is accepted.
        XCTAssertTrue(try OfficePolicy.locateOffice(at: fix(12.89975), offices: [first, second]).requireWifi)
        XCTAssertTrue(try OfficePolicy.locateOffice(at: fix(12.90015), offices: [first, second]).requireWifi)
        XCTAssertTrue(try OfficePolicy.locateOffice(at: fix(12.90015, accuracy: 15), offices: [first, second]).requireWifi)
    }
}
