import React, { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import ToolTile from '../components/ToolTile';
import AdSlot from '../components/AdSlot';
import Faq from '../components/Faq';
import InstallButton from '../components/InstallButton';
import { TOOLS, CATEGORIES, getTool, popularTools, toolPath } from '../data/tools';
import { HOME_FAQ, PRINCIPLES } from '../data/site';
import { useToolPrefs } from '../lib/useTools';
import { useUi } from '../lib/ui';
import { usePwaInstall } from '../lib/pwa';
import logo from '../assets/logo.png';

const TASKS = [
  { label: 'Remove a background', id: 'image-background-remover', icon: 'bi-image' },
  { label: 'Compress a video', id: 'media-optimizer', icon: 'bi-badge-hd' },
  { label: 'Make a QR code', id: 'link-to-qr', icon: 'bi-qr-code' },
  { label: 'Convert a PDF', id: 'document-formatter', icon: 'bi-file-earmark-pdf' },
  { label: 'Translate text', id: 'translator', icon: 'bi-translate' },
  { label: 'Trim a clip', id: 'video-audio-trimmer', icon: 'bi-scissors' },
];

function greeting() {
  const h = new Date().getHours();
  if (h < 5) return 'Working late?';
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  if (h < 21) return 'Good evening';
  return 'Good night';
}

export default function Home() {
  const { openPalette } = useUi();
  const { recents, favorites } = useToolPrefs();
  const { isStandalone } = usePwaInstall();
  const navigate = useNavigate();
  const hello = useMemo(greeting, []);
  const recentTools = recents.map(getTool).filter(Boolean).slice(0, 6);
  const favTools = favorites.map(getTool).filter(Boolean).slice(0, 6);

  return (
    <>
      <section className="hero">
        <div className="hero-copy">
          <p className="hero-hello">{hello} 👋</p>
          <h1>Every file tool you need, in one app.</h1>
          <p className="hero-sub">Remove backgrounds, compress video, convert documents, make QR codes and translate – free, with no sign-up.</p>

          <button type="button" className="hero-search" onClick={openPalette} aria-label="Search tools">
            <i className="bi bi-search" aria-hidden="true" />
            <span>What do you want to do?</span>
            <kbd>/</kbd>
          </button>

          <div className="task-chips" role="list">
            {TASKS.map((t) => (
              <button key={t.id} type="button" role="listitem" className="task-chip" onClick={() => navigate(toolPath(getTool(t.id)))}>
                <i className={`bi ${t.icon}`} aria-hidden="true" /> {t.label}
              </button>
            ))}
          </div>

          <div className="hero-cta">
            <Link to="/tools" className="btn btn-primary btn-lg"><i className="bi bi-grid-3x3-gap" /> All {TOOLS.length} tools</Link>
            {!isStandalone && <InstallButton variant="outline" label="Install app" />}
          </div>
        </div>
        <div className="hero-art" aria-hidden="true">
          <img src={logo} alt="" width="400" height="600" fetchPriority="high" />
        </div>
      </section>

      {(recentTools.length > 0 || favTools.length > 0) && (
        <section className="section" aria-labelledby="resume">
          <div className="section-head"><h2 id="resume">{recentTools.length ? 'Pick up where you left off' : 'Your favourites'}</h2></div>
          <div className="icon-grid">
            {(recentTools.length ? recentTools : favTools).map((t) => <ToolTile key={t.id} tool={t} variant="icon" />)}
          </div>
        </section>
      )}

      <section className="section" aria-labelledby="popular">
        <div className="section-head">
          <h2 id="popular">Popular tools</h2>
          <Link to="/tools" className="more-link">See all <i className="bi bi-arrow-right" /></Link>
        </div>
        <div className="icon-grid big">
          {popularTools().map((t) => <ToolTile key={t.id} tool={t} variant="icon" />)}
        </div>
      </section>

      <AdSlot slot="inline" />

      <section className="section" aria-labelledby="cats">
        <div className="section-head"><h2 id="cats">Find tools by what you’re doing</h2></div>
        <div className="cat-grid">
          {CATEGORIES.map((c) => (
            <Link key={c.id} to={`/tools?cat=${c.id}`} className="cat-card">
              <i className={`bi ${c.icon}`} aria-hidden="true" />
              <span><b>{c.label}</b><small>{c.blurb}</small></span>
              <em>{TOOLS.filter((t) => t.category === c.id).length}</em>
            </Link>
          ))}
        </div>
      </section>

      <section className="section" aria-labelledby="how">
        <div className="section-head"><h2 id="how">How it works</h2></div>
        <ol className="steps">
          <li><span className="step-n">1</span><div><b>Choose a tool</b><p>Search or pick from the list. Every tool has its own page and link.</p></div></li>
          <li><span className="step-n">2</span><div><b>Add your file</b><p>Drop it in. You see progress and clear messages if anything needs attention.</p></div></li>
          <li><span className="step-n">3</span><div><b>Download the result</b><p>Save it to your device. Tools clean up your files when you close them.</p></div></li>
        </ol>
      </section>

      <section className="section" aria-labelledby="why">
        <div className="section-head"><h2 id="why">Why people use ONE.AI</h2></div>
        <div className="principles">
          {PRINCIPLES.map((p) => (
            <div key={p.title} className="principle"><i className={`bi ${p.icon}`} aria-hidden="true" /><b>{p.title}</b><p>{p.text}</p></div>
          ))}
        </div>
      </section>

      <section className="section" aria-labelledby="faq">
        <div className="section-head"><h2 id="faq">Questions, answered</h2></div>
        <Faq items={HOME_FAQ} />
      </section>

      <section className="cta-band">
        <div>
          <h2>Built with a community, for everyone</h2>
          <p>Request a tool, report a bug, or help build what comes next.</p>
        </div>
        <Link to="/community" className="btn btn-light btn-lg">Join the community</Link>
      </section>
    </>
  );
}
