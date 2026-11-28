// Runs after `vite build`. Zero dependencies.
//  1. Pre-renders one HTML file per route with its own <title>, description, canonical,
//     Open Graph tags, JSON-LD and crawlable <noscript> content  → real SEO for a React SPA.
//  2. Writes sitemap.xml and robots.txt with your real domain.
//  3. Stamps the service worker with a unique build id so every deploy refreshes caches.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadEnv, resolveSiteUrl } from './env-utils.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = process.env.DIST_DIR ? resolve(process.env.DIST_DIR) : join(root, 'dist');
const env = loadEnv(root, 'production');
const SITE = resolveSiteUrl(env);

const { TOOLS, getCategory, toolPath } = await import(pathToFileURL(join(root, 'src/data/tools.js')).href);
const { ROUTES, SITE: META, HOME_FAQ, COMMUNITY_FAQ, seoForPath } = await import(pathToFileURL(join(root, 'src/data/site.js')).href);

const fail = (msg) => { console.error(`\n✖ postbuild: ${msg}\n`); process.exit(1); };
const indexPath = join(dist, 'index.html');
if (!existsSync(indexPath)) fail(`${indexPath} not found – did "vite build" run?`);
const template = readFileSync(indexPath, 'utf8');
if (!template.includes('<!--ROUTE_JSONLD-->') || !template.includes('<!--ROUTE_NOSCRIPT-->')) fail('index.html is missing the ROUTE_* markers.');

if (!SITE) console.warn('⚠ postbuild: no site URL known (set VITE_SITE_URL). Canonical URLs and sitemap will be skipped.');
else console.log(`• Site URL: ${SITE}`);

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const abs = (p) => (SITE ? `${SITE}${p}` : p);

function setTag(html, re, replacement) {
  return re.test(html) ? html.replace(re, replacement) : html;
}

function noscriptFor(pathname) {
  const clean = pathname === '/' ? '/' : pathname.replace(/\/+$/, '');
  const link = (p, label) => `<a href="${esc(p)}">${esc(label)}</a>`;
  const nav = `<nav><ul><li>${link('/', 'Home')}</li><li>${link('/tools', 'All tools')}</li><li>${link('/community', 'Community & contact')}</li><li>${link('/privacy', 'Privacy')}</li><li>${link('/terms', 'Terms')}</li></ul></nav>`;
  const toolList = `<ul>${TOOLS.map((t) => `<li>${link(toolPath(t), t.name)} – ${esc(t.description)}</li>`).join('')}</ul>`;
  const faq = (list) => `<h2>Frequently asked questions</h2>${list.map((f) => `<h3>${esc(f.q)}</h3><p>${esc(f.a)}</p>`).join('')}`;
  const seo = seoForPath(clean, SITE);
  let body = '';
  if (clean === '/') {
    body = `<h1>ONE.AI – free online tools for every file</h1><p>${esc(META.description)}</p><h2>All tools</h2>${toolList}${faq(HOME_FAQ)}`;
  } else if (clean === '/tools') {
    body = `<h1>All free online tools</h1><p>${esc(seo.description)}</p>${toolList}`;
  } else if (clean === '/community') {
    body = `<h1>Community, about &amp; contact</h1><p>${esc(seo.description)}</p>${faq(COMMUNITY_FAQ)}`;
  } else {
    const m = clean.match(/^\/tools\/([^/]+)$/);
    const t = m && TOOLS.find((x) => x.slug === m[1]);
    if (t) {
      const cat = getCategory(t.category);
      body = `<p>${link('/tools', 'Tools')} › ${esc(cat ? cat.label : '')}</p><h1>${esc(t.name)}</h1><p>${esc(t.description)}</p><p>${esc(t.long)}</p><h2>How to use ${esc(t.name)}</h2><ol>${t.how.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>${faq(t.faqs)}<p>Related searches: ${esc(t.keywords.join(', '))}.</p>`;
    } else {
      body = `<h1>${esc(seo.title)}</h1><p>${esc(seo.description)}</p>`;
    }
  }
  return `<noscript><div style="max-width:760px;margin:0 auto;padding:24px;font-family:system-ui,sans-serif;line-height:1.6;background:#fff;color:#0a2417;position:relative;z-index:5">${nav}${body}</div></noscript>`;
}

function render(pathname) {
  const seo = seoForPath(pathname, SITE);
  const canonical = SITE ? `${SITE}${seo.path === '/' ? '/' : seo.path}` : '';
  const image = abs(META.image);
  let html = template;
  html = setTag(html, /<title>[\s\S]*?<\/title>/, `<title>${esc(seo.title)}</title>`);
  html = setTag(html, /<meta name="description" content="[^"]*"\s*\/?>/, `<meta name="description" content="${esc(seo.description)}" />`);
  html = setTag(html, /<meta name="keywords" content="[^"]*"\s*\/?>/, `<meta name="keywords" content="${esc((seo.keywords || []).join(', '))}" />`);
  html = setTag(html, /<meta name="robots" content="[^"]*"\s*\/?>/, `<meta name="robots" content="${seo.noindex ? 'noindex, nofollow' : 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1'}" />`);
  if (canonical) {
    html = setTag(html, /<link rel="canonical" href="[^"]*"\s*\/?>/, `<link rel="canonical" href="${esc(canonical)}" />`);
    html = setTag(html, /<meta property="og:url" content="[^"]*"\s*\/?>/, `<meta property="og:url" content="${esc(canonical)}" />`);
  } else {
    html = html.replace(/\s*<link rel="canonical"[^>]*>/, '').replace(/\s*<meta property="og:url"[^>]*>/, '');
  }
  html = setTag(html, /<meta property="og:title" content="[^"]*"\s*\/?>/, `<meta property="og:title" content="${esc(seo.title)}" />`);
  html = setTag(html, /<meta property="og:description" content="[^"]*"\s*\/?>/, `<meta property="og:description" content="${esc(seo.description)}" />`);
  html = setTag(html, /<meta name="twitter:title" content="[^"]*"\s*\/?>/, `<meta name="twitter:title" content="${esc(seo.title)}" />`);
  html = setTag(html, /<meta name="twitter:description" content="[^"]*"\s*\/?>/, `<meta name="twitter:description" content="${esc(seo.description)}" />`);
  html = setTag(html, /<meta property="og:image" content="[^"]*"\s*\/?>/, `<meta property="og:image" content="${esc(image)}" />`);
  html = setTag(html, /<meta name="twitter:image" content="[^"]*"\s*\/?>/, `<meta name="twitter:image" content="${esc(image)}" />`);
  const ld = (seo.jsonLd || []).map((o) => `<script type="application/ld+json" data-route-jsonld="1">${JSON.stringify(o).replace(/</g, '\\u003c')}</script>`).join('\n    ');
  html = html.replace('<!--ROUTE_JSONLD-->', ld);
  html = html.replace('<!--ROUTE_NOSCRIPT-->', noscriptFor(pathname));
  return html;
}

const write = (rel, content) => {
  const file = join(dist, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
};

// 1. pre-render every known route
const paths = [...ROUTES.map((r) => r.path), ...TOOLS.map((t) => toolPath(t))];
for (const p of paths) write(p === '/' ? 'index.html' : `${p.slice(1)}/index.html`, render(p));
// 404 page for hosts that use it (noindex)
write('404.html', render('/__404__'));
console.log(`• Pre-rendered ${paths.length} routes + 404.html`);

// 2. sitemap + robots
const today = new Date().toISOString().slice(0, 10);
if (SITE) {
  const urls = [
    ...ROUTES.map((r) => ({ loc: r.path, priority: r.priority, changefreq: r.changefreq })),
    ...TOOLS.map((t) => ({ loc: toolPath(t), priority: 0.8, changefreq: 'monthly' })),
  ];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
    .map((u) => `  <url>\n    <loc>${esc(SITE + (u.loc === '/' ? '/' : u.loc))}</loc>\n    <lastmod>${today}</lastmod>\n    <changefreq>${u.changefreq}</changefreq>\n    <priority>${u.priority.toFixed(1)}</priority>\n  </url>`)
    .join('\n')}\n</urlset>\n`;
  write('sitemap.xml', xml);
  write('robots.txt', `User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${SITE}/sitemap.xml\n`);
  console.log(`• sitemap.xml (${urls.length} URLs) and robots.txt written`);
} else {
  console.warn('⚠ Skipped sitemap.xml – set VITE_SITE_URL to your domain.');
}

// 3. service worker build id
const swPath = join(dist, 'sw.js');
if (existsSync(swPath)) {
  const id = `${Date.now().toString(36)}`;
  writeFileSync(swPath, readFileSync(swPath, 'utf8').replace(/__BUILD_ID__/g, id));
  console.log(`• Service worker stamped (${id})`);
}
if (!existsSync(join(dist, 'ads.txt'))) copyFileSync(join(root, 'public/ads.txt'), join(dist, 'ads.txt'));
console.log('✔ postbuild complete');
