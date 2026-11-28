// Central, validated access to every VITE_* variable.
// Import from here instead of touching import.meta.env directly.
const raw = import.meta.env;

const str = (v) => (v == null ? '' : String(v).trim());
const bool = (v, fallback = false) => {
  const s = str(v).toLowerCase();
  if (!s) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(s);
};
const url = (v) => str(v).replace(/\/+$/, '');
// A value that still contains a template placeholder counts as "not configured".
export const isConfigured = (v) => {
  const s = str(v);
  return !!s && !/your-domain|XXXXXXXX|example\.com|CHANGE-ME/i.test(s);
};

export const IS_DEV = !!raw.DEV;
export const IS_PROD = !!raw.PROD;

// Empty string => same-origin "/api" (works in dev through the Vite proxy).
export const API_URL = url(raw.VITE_API_URL);

export const SITE_URL = url(raw.VITE_SITE_URL) || (typeof window !== 'undefined' ? window.location.origin : '');
export const APP_NAME = str(raw.VITE_APP_NAME) || 'ONE.AI';
export const COMPANY_NAME = str(raw.VITE_COMPANY_NAME) || 'VK | INDUSTRIES';
export const APP_VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.26.0';
export const BUILD_TIME = typeof __BUILD_TIME__ !== 'undefined' ? __BUILD_TIME__ : '';

const email = str(raw.VITE_CONTACT_EMAIL);
export const CONTACT_EMAIL = isConfigured(email) ? email : '';
export const CONTACT_FORM_ENDPOINT = str(raw.VITE_CONTACT_FORM_ENDPOINT);
export const NEWSLETTER_ENDPOINT = str(raw.VITE_NEWSLETTER_ENDPOINT);

export const SOCIALS = [
  { id: 'github', label: 'GitHub', icon: 'bi-github', url: str(raw.VITE_GITHUB_URL), blurb: 'Browse the code, open issues, send pull requests.' },
  { id: 'discord', label: 'Discord', icon: 'bi-discord', url: str(raw.VITE_DISCORD_URL), blurb: 'Chat with the team and other users.' },
  { id: 'twitter', label: 'X (Twitter)', icon: 'bi-twitter-x', url: str(raw.VITE_TWITTER_URL), blurb: 'Release news and tips.' },
  { id: 'youtube', label: 'YouTube', icon: 'bi-youtube', url: str(raw.VITE_YOUTUBE_URL), blurb: 'Tutorials and walkthroughs.' },
  { id: 'instagram', label: 'Instagram', icon: 'bi-instagram', url: str(raw.VITE_INSTAGRAM_URL), blurb: 'Behind the scenes.' },
  { id: 'linkedin', label: 'LinkedIn', icon: 'bi-linkedin', url: str(raw.VITE_LINKEDIN_URL), blurb: 'Company updates and partnerships.' },
].filter((s) => /^https?:\/\//i.test(s.url));

export const GITHUB_URL = SOCIALS.find((s) => s.id === 'github')?.url || '';
export const DONATE_URL = /^https?:\/\//i.test(str(raw.VITE_DONATE_URL)) ? str(raw.VITE_DONATE_URL) : '';

export const ADSENSE_CLIENT = isConfigured(raw.VITE_ADSENSE_CLIENT) ? str(raw.VITE_ADSENSE_CLIENT) : '';
export const ADSENSE_SLOTS = {
  inline: str(raw.VITE_ADSENSE_SLOT_INLINE),
  footer: str(raw.VITE_ADSENSE_SLOT_FOOTER),
};
export const ENABLE_ADS = bool(raw.VITE_ENABLE_ADS, false) && !!ADSENSE_CLIENT;
export const ADSENSE_AUTO_ADS = bool(raw.VITE_ADSENSE_AUTO_ADS, false);
export const CONSENT_MODE = ['custom', 'google', 'off'].includes(str(raw.VITE_CONSENT_MODE)) ? str(raw.VITE_CONSENT_MODE) : 'custom';

export const GA_ID = /^G-[A-Z0-9]+$/i.test(str(raw.VITE_GA_ID)) ? str(raw.VITE_GA_ID) : '';
export const ERROR_ENDPOINT = str(raw.VITE_ERROR_ENDPOINT);
export const ENABLE_PWA = bool(raw.VITE_ENABLE_PWA, true);

/** Build an absolute URL to the backend. */
export const apiUrl = (path = '') => `${API_URL}${path.startsWith('/') ? path : `/${path}`}`;

/** True when a request URL targets the ONE.AI backend. */
export const isApiRequest = (u) => {
  try {
    const s = typeof u === 'string' ? u : u?.url || String(u);
    if (API_URL && s.startsWith(API_URL)) return true;
    const parsed = new URL(s, window.location.origin);
    return parsed.origin === window.location.origin && parsed.pathname.startsWith('/api/');
  } catch {
    return false;
  }
};

/** Console hints so a mis-configured deploy is obvious instead of silently broken. */
export function validateEnv() {
  const issues = [];
  if (IS_PROD && !API_URL) issues.push('VITE_API_URL is empty: server-powered tools will call this site\'s own /api and fail. Set it in Vercel → Settings → Environment Variables.');
  if (IS_PROD && !isConfigured(raw.VITE_SITE_URL)) issues.push('VITE_SITE_URL is not set to your real domain (SEO canonical/sitemap will be wrong).');
  if (IS_PROD && !CONTACT_EMAIL && !CONTACT_FORM_ENDPOINT) issues.push('No VITE_CONTACT_EMAIL or VITE_CONTACT_FORM_ENDPOINT: the contact form cannot deliver messages.');
  if (bool(raw.VITE_ENABLE_ADS, false) && !ADSENSE_CLIENT) issues.push('VITE_ENABLE_ADS is true but VITE_ADSENSE_CLIENT is missing/placeholder: ads stay off.');
  if (issues.length) {
    // eslint-disable-next-line no-console
    console.warn(`[${APP_NAME}] configuration notes:\n - ${issues.join('\n - ')}`);
  }
  return issues;
}
