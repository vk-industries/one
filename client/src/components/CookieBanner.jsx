import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { CONSENT_MODE, ENABLE_ADS, GA_ID } from '../config/env';
import { useConsent } from '../lib/consent';
import { notify } from '../lib/notify';

/** Only shown when something actually needs consent (ads or analytics are configured). */
export default function CookieBanner() {
  const { decided, accept, reject, save } = useConsent();
  const [custom, setCustom] = useState(false);
  const [ads, setAds] = useState(true);
  const [analytics, setAnalytics] = useState(true);
  const needed = CONSENT_MODE === 'custom' && (ENABLE_ADS || !!GA_ID);
  if (!needed || decided) return null;

  return (
    <section className="cookie" role="dialog" aria-live="polite" aria-label="Cookie preferences">
      <div className="cookie-text">
        <strong>Your privacy choices</strong>
        <p>
          We use cookies to keep ONE.AI free: ads from Google{GA_ID ? ' and anonymous usage statistics' : ''}. Essential storage (theme, favourites) is always on.{' '}
          <Link to="/privacy">Read the policy</Link>
        </p>
        {custom && (
          <div className="cookie-options">
            {ENABLE_ADS && (
              <label className="switch-row"><input type="checkbox" checked={ads} onChange={(e) => setAds(e.target.checked)} /><span>Personalised ads <small>Otherwise you see non-personalised ads</small></span></label>
            )}
            {!!GA_ID && (
              <label className="switch-row"><input type="checkbox" checked={analytics} onChange={(e) => setAnalytics(e.target.checked)} /><span>Anonymous analytics <small>Helps us improve the tools</small></span></label>
            )}
          </div>
        )}
      </div>
      <div className="cookie-actions">
        {custom ? (
          <button type="button" className="btn btn-primary" onClick={() => { save({ ads, analytics }); notify.success('Privacy choices saved.'); }}>Save choices</button>
        ) : (
          <>
            <button type="button" className="btn btn-primary" onClick={() => { accept(); notify.success('Thanks! Preferences saved.'); }}>Accept all</button>
            <button type="button" className="btn btn-ghost" onClick={() => { reject(); notify.info('Only essential storage is on.'); }}>Reject extras</button>
            <button type="button" className="btn btn-link" onClick={() => setCustom(true)}>Customise</button>
          </>
        )}
      </div>
    </section>
  );
}
