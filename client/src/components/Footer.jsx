import React from 'react';
import { Link } from 'react-router-dom';
import Logo from './Logo';
import InstallButton from './InstallButton';
import { TOOLS, toolPath, popularTools } from '../data/tools';
import { SOCIALS, CONTACT_EMAIL, COMPANY_NAME, CONSENT_MODE, ENABLE_ADS, GA_ID } from '../config/env';
import { useConsent } from '../lib/consent';
import { notify } from '../lib/notify';

export default function Footer() {
  const { reset } = useConsent();
  const showCookie = CONSENT_MODE === 'custom' && (ENABLE_ADS || !!GA_ID);
  // Natural-language entry points into the tools: good for visitors and for search engines.
  const searches = TOOLS.slice(0, 16).map((t) => ({ label: t.keywords[0], to: toolPath(t) }));

  return (
    <footer className="footer">
      <div className="footer-grid">
        <div className="footer-brand">
          <Logo height={36} />
          <p>Free online tools for every file. Built in the open by {COMPANY_NAME} and the community.</p>
          <InstallButton variant="solid" label="Install the app" />
        </div>
        <nav aria-label="Popular tools">
          <h2>Popular tools</h2>
          <ul>{popularTools().slice(0, 6).map((t) => <li key={t.id}><Link to={toolPath(t)}>{t.name}</Link></li>)}</ul>
        </nav>
        <nav aria-label="Company">
          <h2>ONE.AI</h2>
          <ul>
            <li><Link to="/tools">All tools</Link></li>
            <li><Link to="/community">About &amp; community</Link></li>
            <li><Link to="/community#contact">Contact us</Link></li>
            <li><Link to="/community#roadmap">Roadmap</Link></li>
            <li><Link to="/privacy">Privacy policy</Link></li>
            <li><Link to="/terms">Terms of use</Link></li>
            {showCookie && <li><button type="button" className="link-btn" onClick={() => { reset(); notify.info('Choose your cookie preferences below.'); }}>Cookie settings</button></li>}
          </ul>
        </nav>
        <div>
          <h2>Connect</h2>
          <ul className="footer-social">
            {SOCIALS.map((s) => <li key={s.id}><a href={s.url} target="_blank" rel="noopener noreferrer"><i className={`bi ${s.icon}`} aria-hidden="true" /> {s.label}</a></li>)}
            {CONTACT_EMAIL && <li><a href={`mailto:${CONTACT_EMAIL}`}><i className="bi bi-envelope" aria-hidden="true" /> {CONTACT_EMAIL}</a></li>}
            {!SOCIALS.length && !CONTACT_EMAIL && <li><Link to="/community#contact"><i className="bi bi-envelope" aria-hidden="true" /> Send a message</Link></li>}
          </ul>
        </div>
      </div>
      <nav className="footer-searches" aria-label="Popular searches">
        <h2>Popular searches</h2>
        <ul>{searches.map((s) => <li key={s.label}><Link to={s.to}>{s.label}</Link></li>)}</ul>
      </nav>
      <div className="footer-bottom">
        <span>© {new Date().getFullYear()} {COMPANY_NAME}. All rights reserved.</span>
        <span>ONE.AI is free software supported by ads and donations.</span>
      </div>
    </footer>
  );
}
