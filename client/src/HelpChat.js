import { useState } from 'react';
import './HelpChat.css';
export const helpTopics = {
  Registration: 'Choose Register and use your work email. Enter your employee details and create an app password. If you already registered, sign in or reset your password.',
  'Email verification': 'Open the Firebase verification email and follow its link. Check spam if missing. Return to the app and refresh verification. You can resend when the cooldown ends.',
  'HR approval': 'After verifying your email, submit your employee application. HR reviews it before attendance access is enabled. Refresh approval status after HR confirms. Contact HR if details need correction.',
  'Check-in': 'Use the Android or iPhone app at the office, connect to Shikshavertex_5G, allow precise location, and select an open session for today. Complete phone verification and check in. Keep the saved receipt; refresh history before retrying an uncertain result.',
  'Attendance history': 'Open Attendance history to review original check-ins in India time. Refresh for the latest records. HR can record departure and morning or afternoon half-day leave; contact HR for corrections. A missing check-in alone does not mean leave or absence.'
};
export default function HelpChat() {
  const [open, setOpen] = useState(false); const [messages, setMessages] = useState([]);
  return <aside className="help-chat" aria-label="Employee help chat"><button aria-expanded={open} aria-controls="employee-help" onClick={() => setOpen(!open)}>{open ? 'Close help chat' : 'Need help? Chat with guide'}</button>{open && <div id="employee-help"><h2>Employee help</h2><p>Automated guide · choose a topic. For account changes, contact HR.</p><div className="help-messages" role="log" aria-live="polite"><p>How can I help you get started?</p>{messages.map((message, i) => <div key={i}><strong>You: {message}</strong><p>{helpTopics[message]}</p></div>)}</div><div>{Object.keys(helpTopics).map(topic => <button key={topic} onClick={() => setMessages(previous => [...previous, topic])}>{topic}</button>)}</div></div>}</aside>;
}
