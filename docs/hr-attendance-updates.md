# HR departure, half-day leave and employee help

HR opens **Everyone’s attendance**, selects the date/session and expands **HR: update departure / half-day leave** under an employee’s original check-in. Enter departure in India time, choose morning/afternoon half-day leave, and provide a reason. These are amendments to an existing recorded session, not an absence inference or a new check-in. Clear a departure or choose no half-day leave to correct an entry. Employees without a check-in must first have an authorized manual attendance record created through the existing HR controls when appropriate.

`PATCH /api/attendance/:id` requires a verified, device-bound HR (`committee`) session. Employees and attendance viewers cannot amend attendance. Departure must follow the original check-in, be on the session’s India date and not be in the future. Only `departureTime`, `halfDayLeave` and `reason` are accepted. Leave values are `morning`, `afternoon` or `null`. Times are stored as UTC ISO strings.

Each transaction preserves `timestamp`, identity and verification evidence, merges the amendment and creates an `AttendanceAudit` document with original check-in, operator UID/email, reason, before/after values and update timestamp. Firestore clients cannot write either collection directly. Corrections create further audit records. HR updates are visible in the web attendance report/history and native Android report/current receipt after refresh. Both daily and date-range attendance CSV exports include departure, half-day leave and HR update time alongside the original check-in. Location observation reports remain estimates from location samples, independent of HR leave decisions.

The guided tour opens once per approved account. The bottom tab starts or resumes it, and **Replay tour** is available in settings. **Hide for today** reduces the tab to a question mark on that device until the next India date. Sign-in, email verification, and approval screens explain the next action before the full tour becomes available.

## Employee sign-in and HR deletion

A successful employee check-in automatically saves the employee UID, email, name from their approved profile or Firebase account, Firebase sign-in date and time, and the separate server check-in time. Token refresh leaves the sign-in time intact. The record uses UTC timestamps and reports display India time. Daily and date-range CSVs include the original name and both times. Older records retain their existing details, with no historical sign-in time inferred.

An HR administrator can select **Delete check-in** in **Everyone’s attendance**, enter a reason, and confirm. The API removes the check-in from attendance and creates an audit entry with the HR operator, reason, and original check-in time in the same transaction. History and reports reflect the deletion when refreshed. If the session is still open, the employee can check in again using the normal attendance flow.

## HR administrator setup

`hr_abhimanyu@shikshavertex.in` was already in the main branch’s additional HR administrator defaults. It is now also documented in `server/.env.example`. The primary `HR_ADMIN_EMAIL` default has been corrected to one mailbox (`hr@shikshavertex.in`); a comma-separated primary default previously caused startup validation to fail. Existing explicit environment overrides still take precedence. If Render sets `HR_ADDITIONAL_ADMIN_EMAILS`, include Abhimanyu in that existing list. Verified first sign-in uses the existing one-time bootstrap and token refresh flow; disabled/reassigned grants remain protected. Production account state was not inspected or changed.

## Review validation

The existing Firebase project `placementtracker-a1a87`, Render service URL, application IDs and signing certificate/workflow are retained. Tests use an in-memory database and Firebase provider fixture. Real mailbox delivery, live account provisioning and physical-phone checks still require the existing connected production accounts/devices. Publishing this review branch does not deploy or replace the signed APK.

Review checks passed for the server (97 tests), web (103 tests), production web build, and browser integration, including sign-in metadata, HR-only deletion, and employee history refresh. With a temporary Android SDK and JDK 17, the Android release build, lint, and all 71 unit tests also passed. The signing test passed with disposable keys. The release APK is unsigned.

Render health previously reported deployment commit `80b35133fdc470e31a58e8bcf358535dd682f399`. The review branch is separate from the production deployment.

In the daily HR workspace, open **Settings → Guided tour** to edit the instructions, show or hide the bottom tab, and view the completed and skipped account totals. The website and mobile apps share first-run progress. Replays leave the original totals intact.
