# Shikhavertex employee workspace email branding

In the existing Firebase project, open **Project settings → General** and set the **Public-facing name** to **Shikshavertex employee log in**. Firebase uses this name wherever an email template references `%APP_NAME%`.

## Password reset email

In [Authentication → Templates](https://console.firebase.google.com/project/placementtracker-a1a87/authentication/emails), open **Password reset** and choose the pencil icon to edit the template. Set the sender display name to **Shikshavertex HR team** and the subject to **Reset your Shikshavertex employee log in password**. Use the following message, keeping Firebase's action link and email placeholders intact:

```html
<p>Hello,</p>
<p>Follow this link to reset your Shikshavertex employee log in password for your %EMAIL% account.</p>
<p><a href="%LINK%">Reset your password</a></p>
<p>If you didn’t ask to reset your password, you can ignore this email.</p>
<p>Thanks,<br>Shikshavertex HR team</p>
```

Save the template and request a fresh password reset using a test mailbox you control. Check the subject, sender display name, body, sign-off, and reset link in the received message. Earlier emails keep the wording they were sent with.

## Email address verification

In **Authentication → Templates**, open **Email address verification**. Set the sender display name to **Shikshavertex HR team**. Where the template can be edited, keep the working Firebase action link and finish the message with:

```text
Thanks,
Shikshavertex HR team
```

If Firebase locks the verification message body, the Firebase Admin SDK can generate the verification action link for delivery through an approved company email service. Preserve verification, expiry and rate limiting when changing delivery.

The requested `Noreplay@shikshavertex.firebaseapp.com` uses a different Firebase-managed domain. The project ID behind the existing default address is fixed. To use a different From address with the current project, verify a company-owned domain in Firebase or configure an approved SMTP sender. A company address such as `Noreplay@shikshavertex.in` would require that domain or mailbox to be authorized for sending.

After configuration, request an email verification and a password reset for a mailbox approved for testing. Confirm the From address, displayed app name, sign-off and action links in the received messages.
