import { ERROR_ENDPOINT, APP_VERSION, IS_DEV } from '../config/env';

let sent = 0;
/** Logs an error and (optionally) beacons a small report to VITE_ERROR_ENDPOINT. No personal data. */
export function reportError(error, context = {}) {
  const message = (error && (error.message || String(error))) || 'Unknown error';
  if (IS_DEV) console.error('[reportError]', error, context);
  else console.error(message);
  if (!ERROR_ENDPOINT || sent >= 10) return;
  sent += 1;
  try {
    const payload = JSON.stringify({
      message: message.slice(0, 500),
      stack: String(error?.stack || '').slice(0, 1500),
      context,
      url: location.pathname,
      version: APP_VERSION,
      ua: navigator.userAgent,
      t: new Date().toISOString(),
    });
    if (navigator.sendBeacon) navigator.sendBeacon(ERROR_ENDPOINT, new Blob([payload], { type: 'application/json' }));
  } catch { /* never throw from the reporter */ }
}
