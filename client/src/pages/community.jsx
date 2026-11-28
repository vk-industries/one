import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import Faq from '../components/Faq';
import AdSlot from '../components/AdSlot';
import InstallButton from '../components/InstallButton';
import { CATEGORIES, TOOLS } from '../data/tools';
import { CHANGELOG, COMMUNITY_FAQ, PRINCIPLES, ROADMAP } from '../data/site';
import {
  APP_NAME, APP_VERSION, COMPANY_NAME, CONTACT_EMAIL, CONTACT_FORM_ENDPOINT, DONATE_URL,
  GITHUB_URL, NEWSLETTER_ENDPOINT, SOCIALS,
} from '../config/env';
import { notify } from '../lib/notify';
import { store } from '../lib/storage';
import brandVideo from '../assets/brand.webm';

const TOPICS = [
  { id: 'question', label: 'General question' },
  { id: 'bug', label: 'Bug report' },
  { id: 'feature', label: 'Feature request / new tool' },
  { id: 'business', label: 'Business & partnerships' },
  { id: 'press', label: 'Press & media' },
];

const SECTIONS = [
  ['about', 'About'],
  ['community', 'Community'],
  ['contribute', 'Contribute'],
  ['roadmap', 'Roadmap'],
  ['contact', 'Contact'],
  ['support', 'Support'],
  ['faq', 'FAQ'],
];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** The brand video is 230 KB but still only starts downloading when scrolled into view. */
function LazyBrandVideo() {
  const ref = useRef(null);
  const [src, setSrc] = useState('');
  useEffect(() => {
    const el = ref.current;
    if (!el || !('IntersectionObserver' in window)) { setSrc(brandVideo); return undefined; }
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setSrc(brandVideo); io.disconnect(); } }, { rootMargin: '200px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <video ref={ref} className="brand-video" src={src || undefined} poster="/brand-poster.jpg" muted loop playsInline autoPlay preload="none" aria-label="VK | INDUSTRIES brand animation" />
  );
}

function ContactForm() {
  const [form, setForm] = useState({ name: '', email: '', topic: 'question', message: '', website: '' });
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const set = (k) => (e) => { setForm((f) => ({ ...f, [k]: e.target.value })); if (errors[k]) setErrors((x) => ({ ...x, [k]: '' })); };

  const validate = () => {
    const er = {};
    if (form.name.trim().length < 2) er.name = 'Please tell us your name.';
    if (!EMAIL_RE.test(form.email.trim())) er.email = 'Enter a valid email so we can reply.';
    if (form.message.trim().length < 15) er.message = 'Please write at least a sentence or two (15+ characters).';
    if (form.message.length > 4000) er.message = 'That is a bit long – please keep it under 4000 characters.';
    setErrors(er);
    return er;
  };

  const submit = async (e) => {
    e.preventDefault();
    if (form.website) return; // honeypot: bots fill hidden fields
    const er = validate();
    if (Object.keys(er).length) {
      notify.warning({ title: 'Check the form', message: 'A few fields need your attention.' });
      document.querySelector('.field.has-error input, .field.has-error textarea')?.focus();
      return;
    }
    const last = store.get('one.contact.last', 0);
    if (Date.now() - last < 30000) { notify.warning('Please wait a few seconds before sending another message.'); return; }

    const topic = TOPICS.find((t) => t.id === form.topic)?.label || 'Message';
    const payload = { name: form.name.trim(), email: form.email.trim(), topic, message: form.message.trim(), page: location.href, app: `${APP_NAME} ${APP_VERSION}` };

    if (CONTACT_FORM_ENDPOINT) {
      setBusy(true);
      try {
        const res = await fetch(CONTACT_FORM_ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(payload) });
        if (!res.ok) throw new Error(`Form service answered ${res.status}`);
        store.set('one.contact.last', Date.now());
        setSent(true);
        notify.success({ title: 'Message sent', message: 'Thanks! We usually reply within two business days.' });
      } catch (err) {
        notify.error({ title: 'Message not sent', message: CONTACT_EMAIL ? `Please try again, or email us at ${CONTACT_EMAIL}.` : 'Please check your connection and try again.' });
        console.error(err);
      } finally {
        setBusy(false);
      }
      return;
    }
    if (CONTACT_EMAIL) {
      const body = `${payload.message}\n\n— ${payload.name} (${payload.email})`;
      window.location.href = `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(`[${APP_NAME}] ${topic}`)}&body=${encodeURIComponent(body)}`;
      store.set('one.contact.last', Date.now());
      notify.info({ title: 'Opening your email app', message: 'Press send there to deliver your message.' });
      return;
    }
    notify.error({ title: 'Contact form not set up yet', message: 'The site owner has not configured an email address yet. Please check back soon.' });
  };

  if (sent) {
    return (
      <div className="form-done" role="status">
        <i className="bi bi-check-circle-fill" />
        <h3>Thank you!</h3>
        <p>Your message is on its way. We read everything and usually reply within two business days.</p>
        <button type="button" className="btn btn-ghost" onClick={() => { setSent(false); setForm({ name: '', email: '', topic: 'question', message: '', website: '' }); }}>Send another</button>
      </div>
    );
  }

  return (
    <form className="contact-form" onSubmit={submit} noValidate>
      <div className={`field ${errors.name ? 'has-error' : ''}`}>
        <label htmlFor="cf-name">Your name</label>
        <input id="cf-name" value={form.name} onChange={set('name')} autoComplete="name" aria-invalid={!!errors.name} aria-describedby={errors.name ? 'cf-name-e' : undefined} />
        {errors.name && <small id="cf-name-e" className="field-error">{errors.name}</small>}
      </div>
      <div className={`field ${errors.email ? 'has-error' : ''}`}>
        <label htmlFor="cf-email">Email</label>
        <input id="cf-email" type="email" inputMode="email" value={form.email} onChange={set('email')} autoComplete="email" aria-invalid={!!errors.email} aria-describedby={errors.email ? 'cf-email-e' : undefined} />
        {errors.email && <small id="cf-email-e" className="field-error">{errors.email}</small>}
      </div>
      <div className="field">
        <label htmlFor="cf-topic">What is this about?</label>
        <select id="cf-topic" value={form.topic} onChange={set('topic')}>{TOPICS.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select>
      </div>
      <div className={`field ${errors.message ? 'has-error' : ''}`}>
        <label htmlFor="cf-msg">Message</label>
        <textarea id="cf-msg" rows={5} value={form.message} onChange={set('message')} aria-invalid={!!errors.message} aria-describedby={errors.message ? 'cf-msg-e' : undefined} placeholder={form.topic === 'bug' ? 'Which tool, what you did, what you expected, and your browser/device.' : 'How can we help?'} />
        <div className="field-foot">{errors.message ? <small id="cf-msg-e" className="field-error">{errors.message}</small> : <span />}<small>{form.message.length}/4000</small></div>
      </div>
      <div className="hp" aria-hidden="true"><label>Website<input tabIndex={-1} autoComplete="off" value={form.website} onChange={set('website')} /></label></div>
      <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={busy}>
        {busy ? <><span className="spinner" /> Sending…</> : <><i className="bi bi-send" /> Send message</>}
      </button>
      <p className="form-note">By sending this you agree to our <Link to="/privacy">Privacy Policy</Link>.</p>
    </form>
  );
}

function Newsletter() {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    if (!EMAIL_RE.test(email.trim())) { notify.warning({ title: 'Check your email', message: 'Enter a valid email address.' }); return; }
    if (NEWSLETTER_ENDPOINT) {
      setBusy(true);
      try {
        const res = await fetch(NEWSLETTER_ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ email: email.trim() }) });
        if (!res.ok) throw new Error(String(res.status));
        notify.success({ title: 'You’re on the list', message: 'We’ll send release news only – no spam.' });
        setEmail('');
      } catch { notify.error('Couldn’t subscribe right now. Please try again later.'); } finally { setBusy(false); }
    } else if (CONTACT_EMAIL) {
      window.location.href = `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent('Subscribe me to ONE.AI updates')}&body=${encodeURIComponent(`Please add ${email.trim()} to the update list.`)}`;
      notify.info('Opening your email app to confirm the subscription.');
    } else {
      notify.info('Newsletter signup is not open yet. Follow the community channels above for news.');
    }
  };
  return (
    <form className="newsletter" onSubmit={submit} noValidate>
      <label htmlFor="nl-email" className="sr-only">Email address</label>
      <input id="nl-email" type="email" inputMode="email" placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
      <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Joining…' : 'Get updates'}</button>
    </form>
  );
}

export default function Community() {
  const { hash } = useLocation();
  const [active, setActive] = useState('about');

  useEffect(() => {
    const els = SECTIONS.map(([id]) => document.getElementById(id)).filter(Boolean);
    if (!('IntersectionObserver' in window)) return undefined;
    const io = new IntersectionObserver((entries) => {
      const vis = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (vis) setActive(vis.target.id);
    }, { rootMargin: '-20% 0px -65% 0px' });
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);
  useEffect(() => { if (hash) setActive(hash.slice(1)); }, [hash]);

  return (
    <>
      <header className="page-head community-head">
        <div>
          <h1>Community, about &amp; contact</h1>
          <p>Everything about {APP_NAME}: who builds it, where it is going, and how to reach us.</p>
        </div>
      </header>

      <nav className="subnav" aria-label="On this page">
        {SECTIONS.map(([id, label]) => (
          <a key={id} href={`#${id}`} className={active === id ? 'on' : ''} aria-current={active === id ? 'true' : undefined}>{label}</a>
        ))}
      </nav>

      <section id="about" className="section about-grid">
        <div className="prose">
          <h2>About {APP_NAME}</h2>
          <p>
            {APP_NAME} is a free toolbox that puts the file tasks people search for every day in one place: removing backgrounds from photos and videos, compressing and trimming media, converting and merging documents, creating QR codes, translating text and more. No account, no watermark, no installation required.
          </p>
          <p>
            It is created by <b>{COMPANY_NAME}</b>, an independent software studio in India, and it is developed in the open so the community can inspect it, improve it and help decide what gets built next. Version {APP_VERSION}.
          </p>
          <ul className="fact-list">
            <li><b>{TOOLS.length}</b> tools across <b>{CATEGORIES.length}</b> categories</li>
            <li><b>Free</b> to use, supported by ads and donations</li>
            <li><b>Installable</b> on desktop, tablet and mobile</li>
            <li><b>Open</b> development and public roadmap</li>
          </ul>
          <div className="hero-cta"><Link to="/tools" className="btn btn-primary"><i className="bi bi-grid-3x3-gap" /> Explore the tools</Link><InstallButton variant="outline" label="Install the app" /></div>
        </div>
        <figure className="brand-card">
          <LazyBrandVideo />
          <figcaption><b>{COMPANY_NAME}</b><span>Made with care in India</span></figcaption>
        </figure>
      </section>

      <section className="section" aria-label="Principles">
        <div className="principles">
          {PRINCIPLES.map((p) => <div key={p.title} className="principle"><i className={`bi ${p.icon}`} aria-hidden="true" /><b>{p.title}</b><p>{p.text}</p></div>)}
        </div>
      </section>

      <AdSlot slot="inline" />

      <section id="community" className="section">
        <div className="section-head"><h2>Join the community</h2><p>Hang out where it suits you.</p></div>
        {SOCIALS.length ? (
          <div className="social-grid">
            {SOCIALS.map((s) => (
              <a key={s.id} href={s.url} target="_blank" rel="noopener noreferrer" className="social-card">
                <i className={`bi ${s.icon}`} aria-hidden="true" /><span><b>{s.label}</b><small>{s.blurb}</small></span><i className="bi bi-box-arrow-up-right go" aria-hidden="true" />
              </a>
            ))}
          </div>
        ) : (
          <p className="notice"><i className="bi bi-info-circle" /> Community channels are opening soon. Meanwhile, the contact form below is the best way to reach the team.</p>
        )}
        <div className="newsletter-box"><div><b>Release news, no spam</b><p>New tools and big updates, a few times a year.</p></div><Newsletter /></div>
      </section>

      <section id="contribute" className="section">
        <div className="section-head"><h2>Ways to contribute</h2><p>You don’t need to code to make ONE.AI better.</p></div>
        <div className="cat-grid">
          <a href="#contact" className="cat-card"><i className="bi bi-bug" /><span><b>Report a bug</b><small>Tell us what broke, where and on which device.</small></span></a>
          <a href="#contact" className="cat-card"><i className="bi bi-lightbulb" /><span><b>Request a tool</b><small>Describe the file task you wish was easier.</small></span></a>
          {GITHUB_URL
            ? <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer" className="cat-card"><i className="bi bi-github" /><span><b>Contribute code</b><small>Fix issues, add tools, improve accessibility.</small></span></a>
            : <a href="#contact" className="cat-card"><i className="bi bi-code-slash" /><span><b>Contribute code</b><small>Ask us how to get involved with development.</small></span></a>}
          <a href="#contact" className="cat-card"><i className="bi bi-translate" /><span><b>Translate</b><small>Help bring ONE.AI to your language.</small></span></a>
          <Link to="/tools" className="cat-card"><i className="bi bi-share" /><span><b>Spread the word</b><small>Share a tool with a friend or classmate.</small></span></Link>
          <a href="#support" className="cat-card"><i className="bi bi-heart" /><span><b>Support the project</b><small>Donations keep every tool free.</small></span></a>
        </div>
      </section>

      <section id="roadmap" className="section">
        <div className="section-head"><h2>Roadmap &amp; changelog</h2><p>What we are building and what just shipped.</p></div>
        <div className="roadmap">
          {ROADMAP.map((r) => (
            <div key={r.stage} className={`road-col stage-${r.stage.toLowerCase()}`}>
              <span className="road-badge">{r.stage}</span>
              <h3>{r.title}</h3>
              <ul>{r.items.map((i) => <li key={i}>{i}</li>)}</ul>
            </div>
          ))}
        </div>
        {CHANGELOG.map((c) => (
          <details key={c.version} className="changelog" open>
            <summary><b>v{c.version}</b> <span>{c.date}</span></summary>
            <ul>{c.notes.map((n) => <li key={n}>{n}</li>)}</ul>
          </details>
        ))}
      </section>

      <section id="contact" className="section contact-grid">
        <div>
          <div className="section-head"><h2>Contact us</h2></div>
          <p className="lead">Questions, feedback, bug reports, press or partnerships – we read every message.</p>
          <ul className="contact-list">
            {CONTACT_EMAIL && <li><i className="bi bi-envelope" /><span><b>Email</b><a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a></span></li>}
            <li><i className="bi bi-clock" /><span><b>Response time</b>Usually within 2 business days</span></li>
            <li><i className="bi bi-geo-alt" /><span><b>Based in</b>India · {COMPANY_NAME}</span></li>
            <li><i className="bi bi-shield-lock" /><span><b>Privacy</b>We only use your details to reply. <Link to="/privacy">Privacy Policy</Link></span></li>
          </ul>
        </div>
        <div className="card"><ContactForm /></div>
      </section>

      <section id="support" className="section support-band">
        <div>
          <h2>Keep ONE.AI free for everyone</h2>
          <p>Hosting video and AI processing costs real money. Ads and donations are the only thing that pays for it. If ONE.AI saved you time, the best ways to say thanks are to share it, leave ads on, or chip in.</p>
        </div>
        <div className="hero-cta">
          {DONATE_URL
            ? <a className="btn btn-light btn-lg" href={DONATE_URL} target="_blank" rel="noopener noreferrer"><i className="bi bi-heart-fill" /> Donate</a>
            : <a className="btn btn-light btn-lg" href="#contact"><i className="bi bi-chat-heart" /> Ask how to help</a>}
        </div>
      </section>

      <section id="faq" className="section">
        <div className="section-head"><h2>Frequently asked questions</h2></div>
        <Faq items={COMMUNITY_FAQ} />
      </section>
    </>
  );
}
