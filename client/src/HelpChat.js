import { useState } from 'react';
import './HelpChat.css';
export const helpTopics = {
  Registration: 'Choose Register and use your work email. Create an app password. After verification, provide your full name, employee ID and profile photo. If you already registered, sign in or reset your password.',
  'Email verification': 'Open the Firebase verification email and follow its link. Check spam if missing. Return to the app and refresh verification. You can resend when the cooldown ends.',
  'HR approval': 'After verifying your email, submit your employee application. HR reviews it before attendance access is enabled. Refresh approval status after HR confirms. Contact HR if details need correction.',
  'Check-in': 'Open the app on your registered phone at the office and allow precise location when you tap to mark attendance. If HR requires office Wi-Fi, connect to the approved network, such as Shikshavertex_5G at the main office. Pending sync means the server has not saved attendance yet.',
  'Attendance history': 'Open Attendance history to review original check-ins in India time. Switch months to see check-out, hours and attendance status. You can request a correction from history. HR can also record departure and morning or afternoon half-day leave. A missing check-in alone does not mean leave or absence.'
};
export default function HelpChat() {
  const [open, setOpen] = useState(false); const [messages, setMessages] = useState([]);
  return <aside className="help-chat" aria-label="Employee help chat"><button aria-expanded={open} aria-controls="employee-help" onClick={() => setOpen(!open)}>{open ? 'Close help chat' : 'Need help? Chat with guide'}</button>{open && <div id="employee-help"><h2>Employee help</h2><p>Automated guide · choose a topic. For account changes, contact HR.</p><div className="help-messages" role="log" aria-live="polite"><p>How can I help you get started?</p>{messages.map((message, i) => <div key={i}><strong>You: {message}</strong><p>{helpTopics[message]}</p></div>)}</div><div>{Object.keys(helpTopics).map(topic => <button key={topic} onClick={() => setMessages(previous => [...previous, topic])}>{topic}</button>)}</div></div>}</aside>;
}
