# Shikhavertex employee workspace custom domain

Use a subdomain such as **attendance.shikshavertex.in** if Shikshavertex controls **shikshavertex.in**. Attach it to the existing attendance web service so both addresses use the same backend and Firebase project.

1. Open the attendance web service in Render and choose **Settings → Custom Domains → Add Custom Domain**. Enter the chosen hostname.
2. In the provider that hosts Shikshavertex DNS, create the record shown by Render. For a subdomain, this is typically a CNAME named `attendance` pointing to the existing Render hostname shown in the instructions. Edit only the new attendance record so the company website and email continue to use their existing DNS.
3. Verify the domain in Render and wait for HTTPS. In Firebase Authentication, add the exact hostname under **Settings → Authorized domains**, in the existing attendance project.
4. Open the new HTTPS address in a dedicated browser profile and sign in as `hr@shikshavertex.in`. Check **HR Control** and the attendance history. A browser registration belongs to one website origin and browser profile.

## Mobile sign-in and biometrics

The current Android and iPhone builds use the existing hosted origin. Keep that origin available during the web domain launch. The configured WebAuthn relying-party ID determines which existing attendance credentials can be used. Browser-only access on a workday uses the personal attendance view and HR tools, with employee check-in on the registered phone.

If moving the native apps to the new hostname later, test association files, app links and signed builds on both phones. Keep the current credential verification path available until employees can move to credentials issued for the new relying-party ID. Keep the existing Android signing identity and update download available throughout that migration.
