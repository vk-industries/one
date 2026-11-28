import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { API_URL, IS_PROD, isApiRequest } from '../config/env';
import { setServerStatus } from './server';
import { reportError } from './reportError';

/* ───────────────────────── store (usable outside React) ───────────────────────── */
let seq = 0;
let toasts = [];
const subs = new Set();
const cooldowns = new Map();
const emit = () => subs.forEach((s) => s());

const DURATION = { success: 4000, info: 5500, warning: 8000, error: 10000, loading: 0 };

function push(type, input) {
  const o = typeof input === 'string' ? { message: input } : { ...(input || {}) };
  if (o.key) {
    const now = Date.now();
    if (now - (cooldowns.get(o.key) || 0) < (o.cooldown ?? 6000)) return null;
    cooldowns.set(o.key, now);
    toasts = toasts.filter((t) => t.key !== o.key);
  }
  const id = ++seq;
  const toast = {
    id,
    type,
    title: o.title,
    message: o.message,
    action: o.action, // { label, onClick }
    key: o.key,
    duration: o.duration ?? DURATION[type],
    sticky: o.sticky || type === 'loading',
  };
  toasts = [...toasts, toast].slice(-4);
  emit();
  return id;
}

export const notify = {
  success: (m) => push('success', m),
  info: (m) => push('info', m),
  warning: (m) => push('warning', m),
  error: (m) => push('error', m),
  loading: (m) => push('loading', m),
  update(id, patch) {
    toasts = toasts.map((t) => (t.id === id ? { ...t, ...patch, duration: patch.type ? DURATION[patch.type] : t.duration, sticky: false } : t));
    emit();
  },
  dismiss(id) {
    toasts = toasts.filter((t) => t.id !== id);
    emit();
  },
  clear() {
    toasts = [];
    emit();
  },
  /** Turn any thrown value into a friendly toast. */
  fromError(err, fallback = 'Something went wrong. Please try again.') {
    const msg = typeof err === 'string' ? err : err?.message;
    return push('error', { title: 'Action failed', message: msg && msg.length < 200 ? msg : fallback });
  },
};

export const useNotify = () => notify;

/* ───────────────────────── UI ───────────────────────── */
const ICON = {
  success: 'bi-check-circle-fill',
  error: 'bi-exclamation-octagon-fill',
  warning: 'bi-exclamation-triangle-fill',
  info: 'bi-info-circle-fill',
};

function Toast({ t }) {
  const [paused, setPaused] = useState(false);
  const remaining = useRef(t.duration);
  const startedAt = useRef(0);

  useEffect(() => {
    remaining.current = t.duration;
  }, [t.duration, t.message, t.type]);

  useEffect(() => {
    if (!t.duration || t.sticky || paused) return undefined;
    startedAt.current = Date.now();
    const id = setTimeout(() => notify.dismiss(t.id), remaining.current);
    return () => {
      clearTimeout(id);
      remaining.current = Math.max(600, remaining.current - (Date.now() - startedAt.current));
    };
  }, [paused, t.id, t.duration, t.sticky, t.message, t.type]);

  const live = t.type === 'error' || t.type === 'warning' ? 'alert' : 'status';
  return (
    <div
      className={`toast toast-${t.type}`}
      role={live}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <span className="toast-icon" aria-hidden="true">
        {t.type === 'loading' ? <span className="spinner" /> : <i className={`bi ${ICON[t.type]}`} />}
      </span>
      <div className="toast-body">
        {t.title && <strong className="toast-title">{t.title}</strong>}
        {t.message && <p className="toast-msg">{t.message}</p>}
        {t.action && (
          <button
            type="button"
            className="toast-action"
            onClick={() => {
              try { t.action.onClick?.(); } finally { notify.dismiss(t.id); }
            }}
          >
            {t.action.label}
          </button>
        )}
      </div>
      <button type="button" className="toast-close" aria-label="Dismiss notification" onClick={() => notify.dismiss(t.id)}>
        <i className="bi bi-x-lg" />
      </button>
      {!!t.duration && !t.sticky && (
        <span className={`toast-bar ${paused ? 'paused' : ''}`} style={{ animationDuration: `${t.duration}ms` }} aria-hidden="true" />
      )}
    </div>
  );
}

export function Toaster() {
  const list = useSyncExternalStore(
    (cb) => { subs.add(cb); return () => subs.delete(cb); },
    () => toasts,
    () => toasts,
  );
  return (
    <div className="toast-region" aria-label="Notifications">
      {list.map((t) => <Toast key={t.id} t={t} />)}
    </div>
  );
}

/* ───────────────────────── global handlers ───────────────────────── */
const IGNORED = [/ResizeObserver loop/i, /^Script error\.?$/i, /Non-Error promise rejection/i, /AbortError/i, /The operation was aborted/i, /Failed to fetch/i, /NetworkError/i, /Load failed/i, /Importing a module script failed/i];

function handleHttpIssue(res, url) {
  const ct = res.headers?.get?.('content-type') || '';
  if (res.ok && ct.includes('text/html')) {
    // The request hit the static site instead of the API server => VITE_API_URL is missing.
    setServerStatus('unconfigured');
    notify.error({
      key: 'api-misconfigured',
      cooldown: 30000,
      title: 'Server not connected',
      message: IS_PROD && !API_URL
        ? 'This tool needs the ONE.AI server, which has not been connected to this site yet.'
        : 'The API returned a web page instead of data. Check that the server is running.',
    });
    return;
  }
  if (res.ok) {
    setServerStatus('online');
    return;
  }
  const s = res.status;
  if (s < 500) setServerStatus('online');
  if (s === 413) notify.error({ key: 'http-413', title: 'File too large', message: 'The server rejected this file because it is over the size limit. Try a smaller file or compress it first.' });
  else if (s === 429) notify.warning({ key: 'http-429', cooldown: 15000, title: 'Slow down a little', message: 'Too many requests in a short time. Please wait a minute and try again.' });
  else if (s === 502 || s === 503 || s === 504) {
    setServerStatus('offline');
    notify.error({ key: 'http-5xx', cooldown: 12000, title: 'Server is busy or starting up', message: 'The processing server did not answer. Wait about 30 seconds and try again.' });
  } else if (s >= 500) notify.error({ key: 'http-5xx', cooldown: 12000, title: 'Something broke on our side', message: 'The server hit an error while processing your request. Please try again, or contact us if it keeps happening.' });
  else if (s === 401 || s === 403) notify.error({ key: `http-${s}`, title: 'Not allowed', message: 'The server refused this request.' });
  void url;
}

function handleNetworkIssue(err, url) {
  setServerStatus('offline');
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  notify.error({
    key: 'net-fail',
    cooldown: 12000,
    title: offline ? 'You are offline' : 'Can’t reach the server',
    message: offline
      ? 'Check your internet connection. Your work in this tab is kept – retry when you are back online.'
      : 'The ONE.AI server did not respond. It may be waking up or the connection dropped – try again in a moment.',
  });
  reportError(err, { kind: 'network', url: String(url).replace(/\?.*$/, '') });
}

function installFetchInterceptor() {
  const original = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input?.url || String(input);
    const watch = !init?.silent && !init?.keepalive && isApiRequest(url) && !/\/cleanup(\?|$)/.test(url);
    try {
      const res = await original(input, init);
      if (watch) handleHttpIssue(res, url);
      return res;
    } catch (err) {
      const aborted = err?.name === 'AbortError' || init?.signal?.aborted;
      if (watch && !aborted) handleNetworkIssue(err, url);
      throw err;
    }
  };
}

let installed = false;
export function installGlobalHandlers() {
  if (installed || typeof window === 'undefined') return;
  installed = true;

  installFetchInterceptor();

  let wentOffline = null;
  window.addEventListener('offline', () => {
    wentOffline = notify.warning({ key: 'offline', cooldown: 0, title: 'You’re offline', message: 'Tools that need the server are paused. The calculator and Glass Studio still work.', duration: 0, sticky: true });
  });
  window.addEventListener('online', () => {
    if (wentOffline) notify.dismiss(wentOffline);
    wentOffline = null;
    notify.success({ key: 'online', cooldown: 0, title: 'Back online', message: 'Connection restored.' });
  });

  let lastRuntimeToast = 0;
  const runtimeToast = (message, err, kind) => {
    if (IGNORED.some((re) => re.test(message || ''))) return;
    reportError(err || message, { kind });
    const now = Date.now();
    if (now - lastRuntimeToast < 8000) return;
    lastRuntimeToast = now;
    notify.error({ title: 'Something went wrong', message: 'An unexpected error happened. If a tool stopped responding, close it and open it again.' });
  };

  window.addEventListener('error', (e) => {
    // Failed <img>/<script> loads bubble differently; only react to real script errors.
    if (!e.message) return;
    runtimeToast(e.message, e.error, 'window.error');
  });
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    runtimeToast(typeof r === 'string' ? r : r?.message || r?.name || '', r, 'unhandledrejection');
  });
}
