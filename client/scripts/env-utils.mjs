// Tiny dependency-free .env loader shared by the build scripts.
// Precedence (high → low): process.env, .env.production.local, .env.production, .env.local, .env
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

function parse(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i < 1) continue;
    const key = line.slice(0, i).trim();
    let val = line.slice(i + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    out[key] = val;
  }
  return out;
}

export function loadEnv(root, mode = 'production') {
  const files = ['.env', '.env.local', `.env.${mode}`, `.env.${mode}.local`];
  const env = {};
  for (const f of files) {
    const p = join(root, f);
    if (existsSync(p)) Object.assign(env, parse(readFileSync(p, 'utf8')));
  }
  for (const [k, v] of Object.entries(process.env)) if (k.startsWith('VITE_') && v !== undefined && v !== '') env[k] = v;
  return env;
}

export const isPlaceholder = (v) => !v || /your-domain|XXXXXXXX|example\.com|CHANGE-ME/i.test(v);

export function resolveSiteUrl(env) {
  const explicit = (env.VITE_SITE_URL || '').trim().replace(/\/+$/, '');
  if (explicit && !isPlaceholder(explicit)) return explicit;
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL;
  if (vercel) return `https://${vercel}`.replace(/\/+$/, '');
  return '';
}
