import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { trackPage } from '../lib/analytics';
import { useConsent } from '../lib/consent';

/** Scroll to top on navigation (or to #anchor), move focus to <main>, report page views. */
export default function ScrollManager() {
  const { pathname, hash } = useLocation();
  const { analytics } = useConsent();
  useEffect(() => {
    if (hash) {
      const el = document.getElementById(hash.slice(1));
      if (el) { setTimeout(() => el.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60); return; }
    }
    window.scrollTo(0, 0);
    document.getElementById('main')?.focus({ preventScroll: true });
  }, [pathname, hash]);
  useEffect(() => { trackPage(pathname); }, [pathname, analytics]);
  return null;
}
