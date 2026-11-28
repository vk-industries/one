import { useEffect } from 'react';
import { SITE_URL, APP_NAME } from '../config/env';
import { SITE, seoForPath } from '../data/site';

function setMeta(attr, key, content) {
  let el = document.head.querySelector(`meta[${attr}="${key}"]`);
  if (!content) { el?.remove(); return; }
  if (!el) { el = document.createElement('meta'); el.setAttribute(attr, key); document.head.appendChild(el); }
  el.setAttribute('content', content);
}
function setLink(rel, href) {
  let el = document.head.querySelector(`link[rel="${rel}"]`);
  if (!href) { el?.remove(); return; }
  if (!el) { el = document.createElement('link'); el.setAttribute('rel', rel); document.head.appendChild(el); }
  el.setAttribute('href', href);
}

/** Applies title / description / canonical / Open Graph / JSON-LD for the current route. */
export function applySeo(pathname, overrides = {}) {
  const base = SITE_URL;
  const seo = { ...seoForPath(pathname, base), ...overrides };
  const canonical = `${base}${seo.path === '/' ? '/' : seo.path}`;
  const image = `${base}${seo.image || SITE.image}`;

  document.title = seo.title;
  setMeta('name', 'description', seo.description);
  setMeta('name', 'keywords', (seo.keywords || []).join(', '));
  setMeta('name', 'robots', seo.noindex ? 'noindex, nofollow' : 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1');
  setLink('canonical', canonical);
  setMeta('property', 'og:title', seo.title);
  setMeta('property', 'og:description', seo.description);
  setMeta('property', 'og:url', canonical);
  setMeta('property', 'og:image', image);
  setMeta('property', 'og:site_name', APP_NAME);
  setMeta('property', 'og:type', 'website');
  setMeta('name', 'twitter:card', 'summary_large_image');
  setMeta('name', 'twitter:title', seo.title);
  setMeta('name', 'twitter:description', seo.description);
  setMeta('name', 'twitter:image', image);

  document.head.querySelectorAll('script[data-route-jsonld]').forEach((n) => n.remove());
  (seo.jsonLd || []).forEach((obj) => {
    const s = document.createElement('script');
    s.type = 'application/ld+json';
    s.setAttribute('data-route-jsonld', '1');
    s.textContent = JSON.stringify(obj);
    document.head.appendChild(s);
  });
}

export function useSeo(pathname, overrides) {
  useEffect(() => {
    applySeo(pathname, overrides);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);
}
