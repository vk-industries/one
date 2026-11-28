import { ADSENSE_CLIENT, ENABLE_ADS, ADSENSE_AUTO_ADS } from '../config/env';

let scriptPromise = null;

/** Loads adsbygoogle.js once. personalised=false requests non-personalised ads. */
export function loadAdSense(personalised) {
  if (!ENABLE_ADS) return Promise.resolve(false);
  window.adsbygoogle = window.adsbygoogle || [];
  window.adsbygoogle.requestNonPersonalizedAds = personalised ? 0 : 1;
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise((resolve) => {
    const s = document.createElement('script');
    s.async = true;
    s.crossOrigin = 'anonymous';
    s.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${ADSENSE_CLIENT}`;
    s.onload = () => {
      if (ADSENSE_AUTO_ADS) {
        try { window.adsbygoogle.push({ google_ad_client: ADSENSE_CLIENT, enable_page_level_ads: true }); } catch { /* ignore */ }
      }
      resolve(true);
    };
    s.onerror = () => resolve(false); // ad blockers land here – that is fine
    document.head.appendChild(s);
  });
  return scriptPromise;
}
