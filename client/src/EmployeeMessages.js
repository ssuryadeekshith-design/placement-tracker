import { useEffect, useState } from 'react';
import { Bell, CalendarHeart, Megaphone } from 'lucide-react';
import api from './api';
import { longDate } from './HrMessages';
import './HrMessages.css';

const ICONS = { holiday: CalendarHeart, announcement: Megaphone, reminder: Bell };
const LABELS = { holiday: 'Holiday', announcement: 'Announcement', reminder: 'Reminder' };

function Card({ message, onRead }) {
  const Icon = ICONS[message.kind] || Megaphone;
  return <article className={`employee-message kind-${message.kind}`} aria-labelledby={`message-${message.id}`}>
    <span className="employee-message-icon" aria-hidden="true"><Icon size={20} /></span>
    <div><small>{LABELS[message.kind] || 'Message'} from HR{message.date ? ` · ${longDate(message.date)}` : ''}{!message.read && <span className="is-new">New</span>}</small>
      <h4 id={`message-${message.id}`}>{message.title}</h4><p>{message.body}</p>
      {!message.read && onRead && <div className="employee-message-actions"><button type="button" className="secondary" onClick={() => onRead(message.id)}>Got it</button></div>}
    </div>
  </article>;
}

// Messages from HR on the employee home screen: new ones first, read ones folded away.
export default function EmployeeMessages({ messages }) {
  const [read, setRead] = useState(() => new Set());
  useEffect(() => setRead(new Set()), [messages]);
  if (!messages?.length) return null;
  const list = messages.map(message => ({ ...message, read: message.read || read.has(message.id) }));
  const fresh = list.filter(message => !message.read), earlier = list.filter(message => message.read);
  async function markRead(id) {
    setRead(current => new Set([...current, id]));
    try { await api.post('/messages/read', { ids: [id] }); } catch { setRead(current => { const next = new Set(current); next.delete(id); return next; }); }
  }
  return <section className="employee-messages" aria-label="Messages from HR">
    <h3>Messages from HR</h3>
    {fresh.map(message => <Card key={message.id} message={message} onRead={markRead} />)}
    {earlier.length > 0 && (fresh.length
      ? <details><summary>Earlier messages ({earlier.length})</summary>{earlier.map(message => <Card key={message.id} message={message} />)}</details>
      : earlier.map(message => <Card key={message.id} message={message} />))}
  </section>;
}
