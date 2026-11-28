import { useEffect, useSyncExternalStore } from 'react';
import { ENABLE_PWA, IS_PROD } from '../config/env';
import { notify } from './notify';
import { track } from './analytics';

/* ── install prompt store (listener is attached before React renders) ── */
let deferred = null;
let installed = false;
const subs = new Set();
const emit = () => subs.forEach((s) => s());

const isStandaloneNow = () =>
  typeof window !== 'undefined' &&
  (window.matchMedia?.('(display-mode: standalone)').matches ||
    window.matchMedia?.('(display-mode: window-controls-overlay)').matches ||
    window.navigator.standalone === true);

export function initInstallCapture() {
  if (typeof window === 'undefined') return;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e;
    emit();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    installed = true;
    emit();
    track('pwa_installed');
    notify.success({ title: 'ONE.AI installed', message: 'Open it from your home screen, desktop or app list.' });
  });
}

const ua = () => (typeof navigator !== 'undefined' ? navigator.userAgent : '');
const isIOS = () => /iphone|ipad|ipod/i.test(ua()) || (/Macintosh/i.test(ua()) && navigator.maxTouchPoints > 1);
const isAndroid = () => /android/i.test(ua());

let snap = { canPrompt: false, standalone: false, installed: false };
const snapshot = () => {
  const next = { canPrompt: !!deferred, standalone: isStandaloneNow(), installed };
  if (next.canPrompt !== snap.canPrompt || next.standalone !== snap.standalone || next.installed !== snap.installed) snap = next;
  return snap;
};

export function usePwaInstall() {
  const s = useSyncExternalStore((cb) => { subs.add(cb); return () => subs.delete(cb); }, snapshot, snapshot);

  useEffect(() => {
    const mq = window.matchMedia?.('(display-mode: standalone)');
    const on = () => emit();
    mq?.addEventListener?.('change', on);
    return () => mq?.removeEventListener?.('change', on);
  }, []);

  const promptInstall = async () => {
    if (!deferred) return 'unavailable';
    track('pwa_install_click');
    deferred.prompt();
    const { outcome } = await deferred.userChoice;
    deferred = null;
    emit();
    if (outcome === 'dismissed') notify.info({ message: 'No problem – you can install ONE.AI any time from the Install button.' });
    return outcome;
  };

  return {
    canPrompt: s.canPrompt,
    isStandalone: s.standalone || s.installed,
    isIOS: isIOS(),
    isAndroid: isAndroid(),
    promptInstall,
  };
}

/* ── service worker ── */
export function registerServiceWorker() {
  if (!ENABLE_PWA || !IS_PROD || !('serviceWorker' in navigator)) return;
  window.addEventListener('load', async () => {
    try {
      const reg = await navigator.serviceWorker.register('/sw.js');
      const announce = (worker) => {
        notify.info({
          key: 'sw-update',
          cooldown: 60000,
          title: 'Update ready',
          message: 'A newer version of ONE.AI is available.',
          duration: 0,
          sticky: true,
          action: { label: 'Refresh now', onClick: () => worker.postMessage({ type: 'SKIP_WAITING' }) },
        });
      };
      if (reg.waiting && navigator.serviceWorker.controller) announce(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        w?.addEventListener('statechange', () => {
          if (w.state === 'installed' && navigator.serviceWorker.controller) announce(w);
        });
      });
      let refreshing = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (refreshing) return;
        refreshing = true;
        window.location.reload();
      });
      // Check for updates when the app regains focus.
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
    } catch (e) {
      console.warn('Service worker registration failed', e);
    }
  });
}
