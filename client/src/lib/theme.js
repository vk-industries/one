import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { store } from './storage';

const KEY = 'one.theme'; // 'system' | 'light' | 'dark'
const COLORS = { light: '#009a0d', dark: '#07130c' };

export function resolveTheme(pref) {
  if (pref === 'light' || pref === 'dark') return pref;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function applyTheme(pref) {
  const eff = resolveTheme(pref);
  document.documentElement.setAttribute('data-theme', eff);
  document.documentElement.style.colorScheme = eff;
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.remove());
  const m = document.createElement('meta');
  m.name = 'theme-color';
  m.content = COLORS[eff];
  document.head.appendChild(m);
  return eff;
}

/* One shared store, so every toggle/icon in the app stays in sync. */
let pref = store.get(KEY, 'system');
let snapshot = { pref, effective: typeof document !== 'undefined' ? document.documentElement.getAttribute('data-theme') || 'light' : 'light' };
const subs = new Set();

function commit(nextPref) {
  pref = nextPref;
  const effective = applyTheme(pref);
  snapshot = { pref, effective };
  subs.forEach((s) => s());
}

if (typeof window !== 'undefined') {
  const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
  mq?.addEventListener?.('change', () => { if (pref === 'system') commit('system'); });
}

export function useTheme() {
  const snap = useSyncExternalStore((cb) => { subs.add(cb); return () => subs.delete(cb); }, () => snapshot, () => snapshot);

  // Make sure the theme-color meta and attribute match on first mount.
  useEffect(() => { if (snapshot.effective !== resolveTheme(pref)) commit(pref); else applyTheme(pref); }, []);

  const set = useCallback((p) => { store.set(KEY, p); commit(p); }, []);
  const toggle = useCallback(() => set(snapshot.effective === 'dark' ? 'light' : 'dark'), [set]);
  return { pref: snap.pref, effective: snap.effective, set, toggle };
}
