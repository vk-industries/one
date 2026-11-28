// Site-wide content + SEO helpers shared by the React app and scripts/postbuild.mjs.
// Plain ESM: no JSX, no import.meta.env.

import { TOOLS, CATEGORIES, getTool, getCategory, toolPath } from './tools.js';

export const SITE = {
  name: 'ONE.AI',
  company: 'VK | INDUSTRIES',
  tagline: 'Free online tools for every file',
  version: '1.26',
  description:
    'ONE.AI is a free, open-source toolbox: remove image and video backgrounds, compress video, convert documents, make QR codes, translate text, trim audio, create ZIP files and more. No sign-up. Works on desktop, tablet and mobile, and installs like an app.',
  shortDescription: 'Free online tools: background remover, video compressor, PDF & document converter, QR code generator, translator and more.',
  locale: 'en',
  themeColor: '#009a0d',
  image: '/og-image.jpg',
  // Meta keywords are ignored by Google but still read by some other engines and tools.
  // The real ranking value comes from the page copy, titles and structured data below.
  keywords: [
    'free online tools', 'online file converter', 'ai tools online free', 'image background remover',
    'remove background from image', 'video background remover', 'video compressor', 'compress video online',
    'pdf to word converter', 'document converter', 'merge pdf', 'qr code generator', 'wifi qr code',
    'ai translator', 'translate text online', 'trim video online', 'audio cutter', 'image to svg',
    'png to svg', 'color picker from image', 'color palette generator', 'glassmorphism css generator',
    'scientific calculator online', 'zip file creator', 'unzip online', 'photo collage maker',
    'online video editor', 'open source tools', 'no sign up tools', 'pwa tools app', 'one ai',
    'vk industries',
  ],
};

export const ROUTES = [
  { path: '/', title: 'Free Online Tools for Every File – Background Remover, Video Compressor, QR & More', description: SITE.description, priority: 1.0, changefreq: 'weekly' },
  { path: '/tools', title: 'All Free Online Tools – Convert, Compress, Edit & Translate', description: 'Browse every ONE.AI tool: image and video background remover, compressor, document converter, QR code generator, translator, trimmer, calculator and more. Free, no sign-up.', priority: 0.9, changefreq: 'weekly' },
  { path: '/community', title: 'Community, About & Contact', description: 'Meet the VK | INDUSTRIES community behind ONE.AI. Learn about the product, roadmap and open-source goals, join the conversation, request a tool or contact the team.', priority: 0.7, changefreq: 'monthly' },
  { path: '/privacy', title: 'Privacy Policy', description: 'How ONE.AI handles your files, cookies, analytics and advertising, and the choices you have.', priority: 0.3, changefreq: 'yearly' },
  { path: '/terms', title: 'Terms of Use', description: 'The rules for using ONE.AI: acceptable use, your content, warranties and liability.', priority: 0.3, changefreq: 'yearly' },
];

export const HOME_FAQ = [
  { q: 'Is ONE.AI free to use?', a: 'Yes. Every tool is free and you do not need an account. The site is supported by advertising and community donations.' },
  { q: 'Do I need to install anything?', a: 'No, everything runs in your browser. You can also install ONE.AI like an app on Windows, macOS, Android, iPhone and iPad for one-tap access and a full-screen experience.' },
  { q: 'What happens to my files?', a: 'Files are sent only to process the tool you choose. Tools ask the server to delete your files when you close them, and nothing is shared or sold. Read the Privacy Policy for details.' },
  { q: 'Which devices and browsers work best?', a: 'ONE.AI is designed for desktop, tablet and mobile. Use a current version of Chrome, Edge, Safari or Firefox.' },
  { q: 'Why does a tool say the server is offline?', a: 'Heavy tools such as video processing and AI run on the ONE.AI server. If it is waking up or under maintenance you will see a notice – try again in a minute. Calculator and Glass Studio work without it.' },
  { q: 'Is ONE.AI open source?', a: 'Yes. ONE.AI is developed in the open by VK | INDUSTRIES and community contributors. See the Community page for how to get involved.' },
];

export const COMMUNITY_FAQ = [
  { q: 'How do I request a new tool?', a: 'Use the contact form on this page and choose “Feature request”. Tell us what you want to do and which file types are involved.' },
  { q: 'How do I report a bug?', a: 'Choose “Bug report” in the form and include your browser, device, the tool name and what you expected to happen. Screenshots help.' },
  { q: 'Can I advertise or partner with ONE.AI?', a: 'Yes – select “Business & partnerships” in the form and tell us about your idea.' },
  { q: 'Can I contribute code or translations?', a: 'Absolutely. Open-source contributions are welcome. Start with an issue or discussion in the repository linked on this page.' },
  { q: 'How can I support the project?', a: 'Share ONE.AI with friends, report issues, contribute, or use the Support button. Allowing ads also helps keep every tool free.' },
];

export const ROADMAP = [
  { stage: 'Now', title: 'Shipping', items: ['Redesigned app-style interface for desktop, tablet and mobile', 'Install as an app (PWA) with offline shell', 'Clearer tool names, search (Ctrl/⌘ K) and favourites', 'Live notifications for errors, progress and updates'] },
  { stage: 'Next', title: 'In progress', items: ['Hosted processing server for all heavy tools', 'More languages for the interface', 'Batch processing for images and documents', 'Shareable result links'] },
  { stage: 'Later', title: 'Exploring', items: ['PDF editor and signer', 'Audio transcription', 'Developer API', 'Browser extension'] },
];

export const CHANGELOG = [
  { version: '1.26', date: 'November 2026', notes: ['New app-style interface with sidebar, tablet rail and mobile tab bar', 'Dedicated page and link for every tool', 'Installable app, offline shell and update prompts', 'Smart error, offline and server-status notifications', 'Community, Privacy and Terms pages', 'Much faster first load (lazy-loaded tools, optimized media)'] },
];

export const PRINCIPLES = [
  { icon: 'bi-lightning-charge-fill', title: 'Fast by default', text: 'No sign-ups, no queues of pop-ups. Open a tool and use it.' },
  { icon: 'bi-shield-check', title: 'Respect for your files', text: 'Files are used only to do the job you asked for, then cleaned up.' },
  { icon: 'bi-code-slash', title: 'Open source', text: 'Built in the open with the community, so anyone can inspect and improve it.' },
  { icon: 'bi-globe2', title: 'For everyone', text: 'Works on any screen and aims to be accessible and available in many languages.' },
];

export const ALL_KEYWORDS = Array.from(new Set([...SITE.keywords, ...TOOLS.flatMap((t) => t.keywords)]));

const abs = (base, p) => (base ? `${base}${p}` : p);

// ---------- per-route SEO ----------
export function seoForPath(pathname, base = '') {
  const clean = pathname.replace(/\/+$/, '') || '/';
  const fixed = ROUTES.find((r) => r.path === clean);
  if (fixed) {
    return {
      title: clean === '/' ? `${SITE.name} – ${fixed.title}` : `${fixed.title} | ${SITE.name}`,
      description: fixed.description,
      path: clean,
      keywords: clean === '/' ? ALL_KEYWORDS : [...SITE.keywords.slice(0, 12)],
      jsonLd: jsonLdForPath(clean, base),
    };
  }
  const m = clean.match(/^\/tools\/([^/]+)$/);
  if (m) {
    const t = getTool(m[1]);
    if (t) {
      return {
        title: `${t.name} – Free Online | ${SITE.name}`,
        description: `${t.description} Free, no sign-up, works on any device.`.slice(0, 300),
        path: toolPath(t),
        keywords: [...t.keywords, ...SITE.keywords.slice(0, 6)],
        jsonLd: jsonLdForPath(clean, base),
      };
    }
  }
  return { title: `Page not found | ${SITE.name}`, description: 'This page does not exist.', path: clean, noindex: true, keywords: [], jsonLd: [] };
}

// ---------- JSON-LD ----------
export function jsonLdForPath(pathname, base = '') {
  const clean = pathname.replace(/\/+$/, '') || '/';
  const org = {
    '@type': 'Organization',
    '@id': abs(base, '/#org'),
    name: SITE.company,
    url: abs(base, '/'),
    logo: abs(base, '/android-chrome-512x512.png'),
  };
  if (clean === '/') {
    return [
      { '@context': 'https://schema.org', ...org },
      {
        '@context': 'https://schema.org',
        '@type': 'WebSite',
        name: SITE.name,
        url: abs(base, '/'),
        description: SITE.description,
        inLanguage: SITE.locale,
        potentialAction: { '@type': 'SearchAction', target: `${abs(base, '/tools')}?q={search_term_string}`, 'query-input': 'required name=search_term_string' },
      },
      {
        '@context': 'https://schema.org',
        '@type': 'WebApplication',
        name: SITE.name,
        url: abs(base, '/'),
        applicationCategory: 'MultimediaApplication',
        operatingSystem: 'Any (Web, Windows, macOS, Android, iOS)',
        browserRequirements: 'Requires JavaScript and a modern browser',
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
        description: SITE.description,
        featureList: TOOLS.map((t) => t.name),
        publisher: { '@id': abs(base, '/#org') },
      },
      faqLd(HOME_FAQ),
    ];
  }
  if (clean === '/tools') {
    return [
      {
        '@context': 'https://schema.org',
        '@type': 'ItemList',
        name: 'ONE.AI tools',
        itemListElement: TOOLS.map((t, i) => ({ '@type': 'ListItem', position: i + 1, name: t.name, url: abs(base, toolPath(t)) })),
      },
      breadcrumbLd([['Home', '/'], ['Tools', '/tools']], base),
    ];
  }
  if (clean === '/community') {
    return [
      { '@context': 'https://schema.org', '@type': 'AboutPage', name: `About ${SITE.name}`, url: abs(base, '/community'), publisher: { '@id': abs(base, '/#org') } },
      faqLd(COMMUNITY_FAQ),
      breadcrumbLd([['Home', '/'], ['Community', '/community']], base),
    ];
  }
  const m = clean.match(/^\/tools\/([^/]+)$/);
  if (m) {
    const t = getTool(m[1]);
    if (t) {
      const cat = getCategory(t.category);
      return [
        {
          '@context': 'https://schema.org',
          '@type': 'SoftwareApplication',
          name: t.name,
          url: abs(base, toolPath(t)),
          description: t.long,
          applicationCategory: 'MultimediaApplication',
          operatingSystem: 'Any',
          offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
          keywords: t.keywords.join(', '),
          publisher: { '@id': abs(base, '/#org') },
        },
        {
          '@context': 'https://schema.org',
          '@type': 'HowTo',
          name: `How to use ${t.name}`,
          step: t.how.map((s, i) => ({ '@type': 'HowToStep', position: i + 1, text: s })),
        },
        faqLd(t.faqs),
        breadcrumbLd([['Home', '/'], ['Tools', '/tools'], [cat ? cat.label : 'Tools', '/tools'], [t.name, toolPath(t)]], base),
      ];
    }
  }
  return [];
}

function faqLd(list) {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: list.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
  };
}

function breadcrumbLd(items, base) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map(([name, p], i) => ({ '@type': 'ListItem', position: i + 1, name, item: abs(base, p) })),
  };
}

export { CATEGORIES };
