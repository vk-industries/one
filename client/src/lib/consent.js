import { useSyncExternalStore } from 'react';
import { store, onStoreChange } from './storage';
import { CONSENT_MODE } from '../config/env';

const KEY = 'one.consent.v1'; // { ads: boolean, analytics: boolean, at: ISO } | null
const subs = new Set();
onStoreChange((k) => { if (k === KEY) subs.forEach((s) => s()); });

let cache = store.get(KEY, null);
export const getConsent = () => cache;
export function setConsent(value) {
  cache = value ? { ...value, at: new Date().toISOString() } : null;
  store.set(KEY, cache);
  subs.forEach((s) => s());
}
export const hasDecided = () => CONSENT_MODE !== 'custom' || !!cache;

export function useConsent() {
  const c = useSyncExternalStore((cb) => { subs.add(cb); return () => subs.delete(cb); }, () => cache, () => cache);
  return {
    consent: c,
    decided: CONSENT_MODE !== 'custom' || !!c,
    // Personalised ads only with explicit opt-in. Non-personalised ads may still show.
    personalisedAds: CONSENT_MODE === 'google' ? true : !!c?.ads,
    analytics: CONSENT_MODE === 'off' ? true : !!c?.analytics,
    accept: () => setConsent({ ads: true, analytics: true }),
    reject: () => setConsent({ ads: false, analytics: false }),
    save: (v) => setConsent(v),
    reset: () => setConsent(null),
  };
}
