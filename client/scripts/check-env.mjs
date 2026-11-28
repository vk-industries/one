// `npm run check:env` – shows what a production build would use and what is still missing.
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv, isPlaceholder, resolveSiteUrl } from './env-utils.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const env = loadEnv(root, 'production');
const rows = [];
const add = (level, key, msg) => rows.push({ level, key, msg });
const v = (k) => (env[k] || '').trim();

if (!v('VITE_API_URL')) add('ERROR', 'VITE_API_URL', 'empty → server-powered tools cannot work in production (deploy server.zip, then set its URL).');
else if (!/^https:\/\//.test(v('VITE_API_URL'))) add('WARN', 'VITE_API_URL', 'should be https:// (browsers block http APIs from an https site).');
if (!resolveSiteUrl(env)) add('ERROR', 'VITE_SITE_URL', 'not set → no canonical URLs or sitemap.');
else if (isPlaceholder(v('VITE_SITE_URL'))) add('WARN', 'VITE_SITE_URL', `placeholder; will fall back to Vercel URL (${resolveSiteUrl(env)}). Set your real domain.`);
if (isPlaceholder(v('VITE_CONTACT_EMAIL')) && !v('VITE_CONTACT_FORM_ENDPOINT')) add('ERROR', 'VITE_CONTACT_EMAIL', 'no email or form endpoint → contact form cannot deliver, privacy policy has no contact.');
if (v('VITE_ENABLE_ADS') === 'true') {
  if (isPlaceholder(v('VITE_ADSENSE_CLIENT'))) add('ERROR', 'VITE_ADSENSE_CLIENT', 'ads enabled but publisher ID missing.');
  if (!v('VITE_ADSENSE_SLOT_INLINE')) add('WARN', 'VITE_ADSENSE_SLOT_INLINE', 'no ad unit ID → no inline ads will render.');
} else add('INFO', 'VITE_ENABLE_ADS', 'ads are OFF (correct until AdSense approves the site).');
if (!v('VITE_GITHUB_URL')) add('INFO', 'VITE_GITHUB_URL', 'no repository link shown (site says "open source" – add the repo when public).');
if (!v('VITE_GA_ID')) add('INFO', 'VITE_GA_ID', 'analytics off.');

const icon = { ERROR: '✖', WARN: '⚠', INFO: '•' };
for (const r of rows) console.log(`${icon[r.level]} ${r.level.padEnd(5)} ${r.key.padEnd(26)} ${r.msg}`);
const errors = rows.filter((r) => r.level === 'ERROR').length;
console.log(errors ? `\n${errors} item(s) to fix before launch.` : '\nEnvironment looks launch-ready.');
if (process.argv.includes('--strict') && errors) process.exit(1);
