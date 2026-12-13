# HR departure, half-day leave and employee help

HR opens **Everyone’s attendance**, selects the date/session and expands **HR: update departure / half-day leave** under an employee’s original check-in. Enter departure in India time, choose morning/afternoon half-day leave, and provide a reason. These are amendments to an existing recorded session, not an absence inference or a new check-in. Clear a departure or choose no half-day leave to correct an entry. Employees without a check-in must first have an authorized manual attendance record created through the existing HR controls when appropriate.

`PATCH /api/attendance/:id` requires a verified, device-bound HR (`committee`) session. Employees and attendance viewers cannot amend attendance. Departure must follow the original check-in, be on the session’s India date and not be in the future. Only `departureTime`, `halfDayLeave` and `reason` are accepted. Leave values are `morning`, `afternoon` or `null`. Times are stored as UTC ISO strings.

Each transaction preserves `timestamp`, identity and verification evidence, merges the amendment and creates an `AttendanceAudit` document with original check-in, operator UID/email, reason, before/after values and update timestamp. Firestore clients cannot write either collection directly. Corrections create further audit records. HR updates are visible in the web attendance report/history and native Android report/current receipt after refresh. Both daily and date-range attendance CSV exports include departure, half-day leave and HR update time alongside the original check-in. Location observation reports remain estimates from location samples, independent of HR leave decisions.

The bottom help chat is an automated topic guide, available before and after sign-in on web/iPhone and Android. It explains registration, email verification, approval, check-in and history. It does not send messages, collect credentials or change accounts.

## Employee sign-in and HR deletion

A successful employee check-in automatically saves the employee UID, email, name from their approved profile or Firebase account, Firebase sign-in date and time, and the separate server check-in time. Token refresh leaves the sign-in time intact. The record uses UTC timestamps and reports display India time. Daily and date-range CSVs include the original name and both times. Older records retain their existing details, with no historical sign-in time inferred.

An HR administrator can select **Delete check-in** in **Everyone’s attendance**, enter a reason, and confirm. The API removes the check-in from attendance and creates an audit entry with the HR operator, reason, and original check-in time in the same transaction. History and reports reflect the deletion when refreshed. If the session is still open, the employee can check in again using the normal attendance flow.

## HR administrator setup

`hr_abhimanyu@shikshavertex.in` was already in the main branch’s additional HR administrator defaults. It is now also documented in `server/.env.example`. The primary `HR_ADMIN_EMAIL` default has been corrected to one mailbox (`hr@shikshavertex.in`); a comma-separated primary default previously caused startup validation to fail. Existing explicit environment overrides still take precedence. If Render sets `HR_ADDITIONAL_ADMIN_EMAILS`, include Abhimanyu in that existing list. Verified first sign-in uses the existing one-time bootstrap and token refresh flow; disabled/reassigned grants remain protected. Production account state was not inspected or changed.

## Review validation

The existing Firebase project `placementtracker-a1a87`, Render service URL, application IDs and signing certificate/workflow are retained. Tests use an in-memory database and Firebase provider fixture. Real mailbox delivery, live account provisioning and physical-phone checks still require the existing connected production accounts/devices. Publishing this review branch does not deploy or replace the signed APK.

Checks for this review: server suite (96 tests), web suite (103 tests), production web build, and full browser integration including HR amendments, audit identity, original timestamp retention and help chat at 320/360/768px. Render health responded successfully but advertised deployment commit `80b35133fdc470e31a58e8bcf358535dd682f399`, behind the requested main revision `8cd302ea8376946bc2e8111a0972fbbbc6a6acb3`; production has not received these review changes. Android release unit tests/lint were attempted. Gradle and plugin downloads were recovered using the configured proxy and writable temporary caches; the final attempt stopped because this environment has no Android SDK (`SDK location not found`). No signing credentials are available in this workspace, so no signed APK was produced.
