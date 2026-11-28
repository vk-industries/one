import React, { useEffect, useRef, useState } from 'react';
import { ADSENSE_CLIENT, ADSENSE_SLOTS, ENABLE_ADS, IS_DEV } from '../config/env';
import { loadAdSense } from '../lib/ads';
import { useConsent } from '../lib/consent';

/**
 * A single, well-behaved AdSense unit.
 * - renders nothing when ads are not configured (no empty boxes for visitors)
 * - reserves height to avoid layout shift, collapses if Google returns no ad
 * - never placed inside tool windows or next to buttons (AdSense policy: no accidental clicks)
 */
export default function AdSlot({ slot = 'inline', minHeight = 120, className = '' }) {
  const { decided, personalisedAds } = useConsent();
  const insRef = useRef(null);
  const pushed = useRef(false);
  const [filled, setFilled] = useState(true);
  const slotId = ADSENSE_SLOTS[slot];
  const live = ENABLE_ADS && !!slotId && decided;

  useEffect(() => {
    if (!live) return undefined;
    let cancelled = false;
    loadAdSense(personalisedAds).then((ok) => {
      if (!ok || cancelled || pushed.current) return;
      try {
        (window.adsbygoogle = window.adsbygoogle || []).push({});
        pushed.current = true;
      } catch { /* ad blockers etc. */ }
    });
    const el = insRef.current;
    const mo = el
      ? new MutationObserver(() => setFilled(el.getAttribute('data-ad-status') !== 'unfilled'))
      : null;
    if (el && mo) mo.observe(el, { attributes: true, attributeFilter: ['data-ad-status'] });
    return () => { cancelled = true; mo?.disconnect(); };
  }, [live, personalisedAds]);

  if (!live) {
    if (!IS_DEV) return null;
    return <div className={`ad-dev ${className}`} style={{ minHeight }}>Ad slot “{slot}” – preview only, hidden in production until AdSense is configured</div>;
  }
  if (!filled) return null;
  return (
    <aside className={`ad-wrap ${className}`} aria-label="Advertisement" style={{ minHeight }}>
      <span className="ad-label">Advertisement</span>
      <ins ref={insRef} className="adsbygoogle" style={{ display: 'block' }} data-ad-client={ADSENSE_CLIENT} data-ad-slot={slotId} data-ad-format="auto" data-full-width-responsive="true" />
    </aside>
  );
}
