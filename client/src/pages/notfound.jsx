import React from 'react';
import { Link } from 'react-router-dom';
import { useUi } from '../lib/ui';
import { popularTools, toolPath } from '../data/tools';
import { useSeo } from '../lib/seo';

export default function NotFound() {
  const { openPalette } = useUi();
  useSeo('/__404__');
  return (
    <section className="empty big">
      <p className="code404" aria-hidden="true">404</p>
      <h1>That page doesn’t exist</h1>
      <p>The link may be old or mistyped. Search for what you need, or jump into a popular tool.</p>
      <div className="hero-cta center">
        <Link to="/" className="btn btn-primary btn-lg"><i className="bi bi-house" /> Go home</Link>
        <button type="button" className="btn btn-ghost btn-lg" onClick={openPalette}><i className="bi bi-search" /> Search</button>
      </div>
      <div className="task-chips center">
        {popularTools().slice(0, 5).map((t) => <Link key={t.id} to={toolPath(t)} className="task-chip"><i className={`bi ${t.icon}`} /> {t.short}</Link>)}
      </div>
    </section>
  );
}
