// Android hands a message port to this page at its configured HTTPS origin.
const embedded = window.location.pathname === '/hr-mobile';
const waiting = new Map();
let nextId = 0;
let port;
let connect;
const connected = new Promise(resolve => { connect = resolve; });

if (embedded) {
  window.addEventListener('message', event => {
    if (event.data !== 'shikshavertex-hr' || !event.ports[0] || port) return;
    [port] = event.ports;
    port.onmessage = ({ data }) => {
      const result = JSON.parse(data);
      const request = waiting.get(result.id);
      if (!request) return;
      clearTimeout(request.timer);
      waiting.delete(result.id);
      if (result.error) request.reject(new Error(result.error));
      else request.resolve(result.value);
    };
    connect();
  });
}

export const isAndroidHr = embedded;
export async function hrNative(action, path) {
  if (!embedded) return null;
  let connectionTimer;
  try {
    await Promise.race([connected, new Promise((_, reject) => {
      connectionTimer = setTimeout(() => reject(new Error('Open the HR workspace from the Android app.')), 12000);
    })]);
  } finally { clearTimeout(connectionTimer); }
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error('The app did not respond. Please retry.')); }, 45000);
    waiting.set(id, { resolve, reject, timer });
    port.postMessage(JSON.stringify({ id, action, path }));
  });
}
