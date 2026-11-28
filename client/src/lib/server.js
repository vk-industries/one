import { useSyncExternalStore } from 'react';
import { API_URL, IS_PROD, apiUrl } from '../config/env';

// 'unconfigured' -> production build without VITE_API_URL
// 'unknown'      -> not checked yet
// 'online' | 'offline'
let state = { status: IS_PROD && !API_URL ? 'unconfigured' : 'unknown', checkedAt: 0 };
const subs = new Set();
const emit = () => subs.forEach((s) => s());

export function setServerStatus(status) {
  if (state.status === status) { state = { ...state, checkedAt: Date.now() }; return; }
  state = { status, checkedAt: Date.now() };
  emit();
}
export const getServerState = () => state;

export function useServerStatus() {
  return useSyncExternalStore(
    (cb) => { subs.add(cb); return () => subs.delete(cb); },
    () => state,
    () => state,
  );
}

let inflight = null;
/** Pings /api/health. Any HTTP answer below 500 means the server is reachable. */
export function checkServer() {
  if (state.status === 'unconfigured') return Promise.resolve(state.status);
  if (inflight) return inflight;
  inflight = (async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 7000);
    try {
      // `silent` is read by our fetch wrapper so health checks never raise toasts.
      const res = await fetch(apiUrl('/api/health'), { signal: ctrl.signal, cache: 'no-store', silent: true });
      setServerStatus(res.status >= 500 ? 'offline' : 'online');
      res.body?.cancel?.().catch(() => {}); // free the connection immediately
    } catch {
      setServerStatus('offline');
    } finally {
      clearTimeout(timer);
      inflight = null;
    }
    return state.status;
  })();
  return inflight;
}

let started = false;
export function startServerMonitor() {
  if (started || typeof window === 'undefined') return;
  started = true;
  const tick = () => { if (document.visibilityState === 'visible') checkServer(); };
  tick();
  setInterval(tick, 60000);
  window.addEventListener('online', tick);
  document.addEventListener('visibilitychange', tick);
}
