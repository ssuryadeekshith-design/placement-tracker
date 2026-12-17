// Once HR sets PUBLIC_WEB_ORIGIN on the server, people who open the old Render address in a normal
// browser are moved to the company address. The iPhone app and the Android HR screen keep the old one.
export function canonicalRedirect({ href, publicWebOrigin, iosApp, androidHr }) {
  if (!publicWebOrigin || iosApp || androidHr) return null;
  let current, target;
  try { current = new URL(href); target = new URL(publicWebOrigin); } catch { return null; }
  if (target.protocol !== 'https:' || current.origin === target.origin) return null;
  if (!current.hostname.endsWith('.onrender.com')) return null;
  return `${target.origin}${current.pathname}${current.search}${current.hash}`;
}

export function moveToCompanyAddress(fetchImpl = window.fetch.bind(window)) {
  return fetchImpl('/api/venue', { cache: 'no-store' }).then(response => response.ok ? response.json() : null).then(venue => {
    const target = canonicalRedirect({ href: window.location.href, publicWebOrigin: venue?.publicWebOrigin,
      iosApp: typeof window.webkit?.messageHandlers?.attendance?.postMessage === 'function', androidHr: window.location.pathname === '/hr-mobile' });
    if (target) window.location.replace(target);
    return target;
  }).catch(() => null);
}
