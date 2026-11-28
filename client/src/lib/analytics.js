import { GA_ID, IS_PROD } from '../config/env';
import { getConsent } from './consent';
import { CONSENT_MODE } from '../config/env';

let loaded = false;
const allowed = () => !!GA_ID && IS_PROD && (CONSENT_MODE === 'off' || !!getConsent()?.analytics || (CONSENT_MODE === 'google'));

/** Loads GA4 only after the visitor allows analytics. Safe to call repeatedly. */
export function initAnalytics() {
  if (loaded || !allowed()) return;
  loaded = true;
  window.dataLayer = window.dataLayer || [];
  window.gtag = function gtag() { window.dataLayer.push(arguments); };
  window.gtag('js', new Date());
  window.gtag('config', GA_ID, { send_page_view: false, anonymize_ip: true });
  const s = document.createElement('script');
  s.async = true;
  s.src = `https://www.googletagmanager.com/gtag/js?id=${GA_ID}`;
  document.head.appendChild(s);
}

export function trackPage(path) {
  if (!allowed()) return;
  initAnalytics();
  window.gtag?.('event', 'page_view', { page_path: path, page_title: document.title });
}

export function track(name, params = {}) {
  if (!allowed()) return;
  initAnalytics();
  window.gtag?.('event', name, params);
}
