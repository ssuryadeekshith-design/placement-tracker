import { useCallback, useEffect, useRef, useState } from 'react';
import api from './api';

export function readTourValue(key, fallback = null) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
  catch { return fallback; }
}

export function storeTourValue(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch { /* The tour also works with in-memory progress. */ }
}

const finished = status => ['completed', 'skipped'].includes(status);

export function useTourSession(user) {
  const uid = user?.uid;
  const expectedRole = user?.role === 'committee' ? 'hr' : user?.role === 'attendance-viewer' ? 'viewer' : 'employee';
  const key = `guided-tour:${uid}`;
  const [data, setData] = useState(() => {
    const cached = uid && readTourValue(key);
    return cached?.role === expectedRole ? cached : null;
  });
  const [fresh, setFresh] = useState(false);
  const [pending, setPending] = useState(() => uid && readTourValue(`${key}:pending`));
  const queue = useRef(pending);
  const writing = useRef(false);
  const mounted = useRef(false);
  const refreshId = useRef(0);
  const lastWrite = useRef(null);

  const refresh = useCallback(async () => {
    if (!uid) return null;
    const id = ++refreshId.current;
    const priorWrite = lastWrite.current;
    const { data: current } = await api.get('/tour');
    if (!mounted.current || id !== refreshId.current || current.role !== expectedRole) return null;
    const next = lastWrite.current === priorWrite ? current : { ...current, progress: lastWrite.current };
    storeTourValue(key, next);
    setData(next);
    setFresh(true);
    return next;
  }, [uid, key, expectedRole]);

  const accept = useCallback(progress => {
    // A pending GET may have been sent before this write.
    lastWrite.current = progress;
    setData(current => {
      if (!current) return current;
      const next = { ...current, progress };
      storeTourValue(key, next);
      return next;
    });
  }, [key]);

  const post = useCallback((action, step) => api.post('/tour/progress', { account: uid, action, step }), [uid]);

  const drain = useCallback(async () => {
    if (!uid || !fresh || writing.current) return;
    writing.current = true;
    try {
      while (mounted.current && queue.current) {
        const entry = queue.current;
        const { data: result } = await post(entry.action, entry.step);
        if (!mounted.current) return;
        if (queue.current === entry || finished(result.progress.status)) {
          queue.current = null;
          storeTourValue(`${key}:pending`, null);
          setPending(null);
        }
        accept(result.progress);
      }
    } catch (error) {
      // Keep the latest unsent step or outcome for reconnect. Drop requests for
      // a role that no longer has permission to submit the step.
      if (mounted.current && [400, 403].includes(error.response?.status)) {
        queue.current = null;
        storeTourValue(`${key}:pending`, null);
        setPending(null);
      }
    } finally { writing.current = false; }
  }, [uid, key, post, accept, fresh]);

  useEffect(() => {
    mounted.current = true;
    if (!uid) return () => { mounted.current = false; };
    function sync() {
      if (document.hidden) return;
      refresh().catch(() => {});
      drain();
    }
    sync();
    window.addEventListener('online', sync);
    document.addEventListener('visibilitychange', sync);
    const retry = setInterval(() => { if (!document.hidden) drain(); }, 15000);
    return () => {
      mounted.current = false;
      window.removeEventListener('online', sync);
      document.removeEventListener('visibilitychange', sync);
      clearInterval(retry);
    };
  }, [uid, refresh, drain]);

  const save = useCallback((action, step) => {
    const entry = { action, step };
    queue.current = entry;
    setPending(entry);
    storeTourValue(`${key}:pending`, entry);
    drain();
  }, [key, drain]);

  const claim = useCallback(async step => {
    const { data: result } = await post('start', step);
    if (mounted.current) accept(result.progress);
    return mounted.current && result.started;
  }, [post, accept]);

  const progress = !finished(data?.progress?.status) && pending
    ? { status: finished(pending.action) ? pending.action : 'in-progress', step: pending.step }
    : data?.progress;
  return { data, progress, fresh, refresh, save, claim };
}
