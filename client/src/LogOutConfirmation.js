import { useEffect, useRef } from 'react';

export default function LogOutConfirmation({ onCancel, onConfirm }) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return <dialog ref={ref} className="logout-dialog" aria-labelledby="log-out-title" aria-describedby="log-out-message"
    onCancel={event => { event.preventDefault(); onCancel(); }}>
    <h2 id="log-out-title">Log out?</h2>
    <p id="log-out-message">Do you want to log out? You'll need to log in again.</p>
    <div className="logout-actions">
      <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
      <button type="button" className="primary" onClick={onConfirm}>Log out</button>
    </div>
  </dialog>;
}
