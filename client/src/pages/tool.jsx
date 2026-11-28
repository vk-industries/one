import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import ToolHost from '../components/ToolHost';
import ToolTile from '../components/ToolTile';
import AdSlot from '../components/AdSlot';
import Faq from '../components/Faq';
import NotFound from './notfound';
import { getTool, getCategory, relatedTools } from '../data/tools';
import { useToolPrefs } from '../lib/useTools';
import { useServerStatus } from '../lib/server';
import { track } from '../lib/analytics';

/**
 * One page per tool: the tool opens immediately (what visitors want), and closing it reveals
 * a guide + FAQ + related tools (what search engines and curious visitors read).
 */
export default function ToolPage() {
  const { slug } = useParams();
  const tool = getTool(slug);
  const [open, setOpen] = useState(true);
  const [run, setRun] = useState(0);
  const { pushRecent, isFavorite, toggleFavorite } = useToolPrefs();
  const { status } = useServerStatus();

  useEffect(() => {
    if (!tool) return;
    setOpen(true);
    setRun((n) => n + 1);
    pushRecent(tool.id);
    track('tool_open', { tool: tool.id });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool?.id]);

  if (!tool) return <NotFound />;
  const cat = getCategory(tool.category);
  const serverDown = tool.server === 'required' && (status === 'offline' || status === 'unconfigured');
  const fav = isFavorite(tool.id);

  return (
    <article className="tool-page">
      {open && <ToolHost key={`${tool.id}-${run}`} tool={tool} onClose={() => setOpen(false)} />}

      <nav className="crumbs" aria-label="Breadcrumb">
        <Link to="/">Home</Link><i className="bi bi-chevron-right" aria-hidden="true" />
        <Link to="/tools">Tools</Link><i className="bi bi-chevron-right" aria-hidden="true" />
        <Link to={`/tools?cat=${tool.category}`}>{cat?.label}</Link>
      </nav>

      <header className="tool-hero">
        <span className="tile-glyph xl" style={{ '--a': tool.tint[0], '--b': tool.tint[1] }}><i className={`bi ${tool.icon}`} aria-hidden="true" /></span>
        <div className="tool-hero-text">
          <h1>{tool.name}</h1>
          <p>{tool.description}</p>
          <div className="hero-cta">
            <button type="button" className="btn btn-primary btn-lg" onClick={() => { setRun((n) => n + 1); setOpen(true); }}>
              <i className="bi bi-box-arrow-up-right" /> Open {tool.short}
            </button>
            <button type="button" className={`btn btn-ghost btn-lg ${fav ? 'is-fav' : ''}`} aria-pressed={fav} onClick={() => toggleFavorite(tool.id)}>
              <i className={`bi ${fav ? 'bi-star-fill' : 'bi-star'}`} /> {fav ? 'Favourited' : 'Favourite'}
            </button>
          </div>
          <div className="tile-meta">
            <span className="chip chip-ok"><i className="bi bi-gift" /> Free, no sign-up</span>
            {tool.server === 'none' ? <span className="chip chip-ok"><i className="bi bi-wifi-off" /> Works offline</span> : <span className="chip"><i className="bi bi-cloud-check" /> Server-powered</span>}
          </div>
          {serverDown && (
            <p className="notice warn" role="status"><i className="bi bi-cloud-slash" /> This tool needs the ONE.AI server, which isn’t reachable right now. You can still open it – processing will start once the server is back.</p>
          )}
        </div>
      </header>

      {tool.adSafe !== false && <AdSlot slot="inline" />}

      <section className="section prose">
        <h2>About {tool.name}</h2>
        <p>{tool.long}</p>
        <h2>How to use it</h2>
        <ol className="steps compact">
          {tool.how.map((s, i) => <li key={s}><span className="step-n">{i + 1}</span><div><p>{s}</p></div></li>)}
        </ol>
        <h2>Common questions</h2>
        <Faq items={tool.faqs} />
        <p className="also">People also search for: {tool.keywords.slice(0, 5).join(' · ')}.</p>
      </section>

      <section className="section">
        <div className="section-head"><h2>More tools you might need</h2></div>
        <div className="tile-grid">{relatedTools(tool, 4).map((t) => <ToolTile key={t.id} tool={t} />)}</div>
      </section>
    </article>
  );
}
