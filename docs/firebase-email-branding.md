# Shikshavertex Attendance email branding

In the existing Firebase project, open **Project settings → General** and set the **Public-facing name** to **Shikshavertex employees log in**. This is the name to use in employee emails in place of the generated project label.

In **Authentication → Templates**, open **Email address verification** and **Password reset**. Set the sender display name to **Shikshavertex HR team**. Where the template can be edited, keep the working Firebase action link and finish the message with:

```text
Thanks,
Shikshavertex HR team
```

If Firebase locks the verification message body, the Firebase Admin SDK can generate the verification action link for delivery through an approved company email service. Preserve verification, expiry and rate limiting when changing delivery.

The requested `Noreplay@shikshavertex.firebaseapp.com` uses a different Firebase-managed domain. The project ID behind the existing default address is fixed. To use a different From address with the current project, verify a company-owned domain in Firebase or configure an approved SMTP sender. A company address such as `Noreplay@shikshavertex.in` would require that domain or mailbox to be authorized for sending.

After configuration, request an email verification and a password reset for a mailbox approved for testing. Confirm the From address, displayed app name, sign-off and action links in the received messages.
