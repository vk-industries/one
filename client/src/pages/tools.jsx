import React, { useMemo } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import ToolTile from '../components/ToolTile';
import AdSlot from '../components/AdSlot';
import { CATEGORIES, TOOLS, searchTools } from '../data/tools';
import { useToolPrefs } from '../lib/useTools';

export default function Tools() {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') || '';
  const cat = params.get('cat') || 'all';
  const onlyFav = params.get('fav') === '1';
  const { favorites } = useToolPrefs();

  const update = (patch) => {
    const next = new URLSearchParams(params);
    Object.entries(patch).forEach(([k, v]) => (v ? next.set(k, v) : next.delete(k)));
    setParams(next, { replace: true });
  };

  const list = useMemo(() => {
    let l = searchTools(q, TOOLS);
    if (cat !== 'all') l = l.filter((t) => t.category === cat);
    if (onlyFav) l = l.filter((t) => favorites.includes(t.id));
    return l;
  }, [q, cat, onlyFav, favorites]);

  const groups = useMemo(() => (cat === 'all' && !q && !onlyFav ? CATEGORIES.map((c) => ({ c, items: list.filter((t) => t.category === c.id) })).filter((g) => g.items.length) : null), [cat, q, onlyFav, list]);

  return (
    <>
      <header className="page-head">
        <div>
          <h1>All tools</h1>
          <p>{TOOLS.length} free tools. Pick one to open it instantly.</p>
        </div>
      </header>

      <div className="toolbar">
        <label className="field-search">
          <i className="bi bi-search" aria-hidden="true" />
          <span className="sr-only">Filter tools</span>
          <input type="search" value={q} onChange={(e) => update({ q: e.target.value })} placeholder="Filter: compress, QR, translate…" enterKeyHint="search" />
          {q && <button type="button" className="icon-btn small" onClick={() => update({ q: '' })} aria-label="Clear filter"><i className="bi bi-x-lg" /></button>}
        </label>
        <div className="chip-row" role="tablist" aria-label="Categories">
          <button type="button" role="tab" aria-selected={cat === 'all'} className={`filter-chip ${cat === 'all' ? 'on' : ''}`} onClick={() => update({ cat: '' })}>All</button>
          {CATEGORIES.map((c) => (
            <button key={c.id} type="button" role="tab" aria-selected={cat === c.id} className={`filter-chip ${cat === c.id ? 'on' : ''}`} onClick={() => update({ cat: c.id })}>
              <i className={`bi ${c.icon}`} aria-hidden="true" /> {c.label}
            </button>
          ))}
          <button type="button" className={`filter-chip ${onlyFav ? 'on' : ''}`} aria-pressed={onlyFav} onClick={() => update({ fav: onlyFav ? '' : '1' })}>
            <i className="bi bi-star" aria-hidden="true" /> Favourites
          </button>
        </div>
      </div>

      {list.length === 0 ? (
        <div className="empty">
          <i className={`bi ${onlyFav && !q ? 'bi-star' : 'bi-search'}`} aria-hidden="true" />
          <h2>{onlyFav && !q ? 'No favourites yet' : `No tools match “${q}”`}</h2>
          <p>{onlyFav && !q ? 'Tap the star on any tool to keep it here for quick access.' : 'Try a simpler word like “compress”, “convert”, “QR” or “translate”.'}</p>
          <button type="button" className="btn btn-primary" onClick={() => setParams({}, { replace: true })}>Show all tools</button>
        </div>
      ) : groups ? (
        groups.map((g, i) => (
          <section key={g.c.id} className="section" aria-labelledby={`cat-${g.c.id}`}>
            <div className="section-head"><h2 id={`cat-${g.c.id}`}><i className={`bi ${g.c.icon}`} aria-hidden="true" /> {g.c.label}</h2><p>{g.c.blurb}</p></div>
            <div className="tile-grid">{g.items.map((t) => <ToolTile key={t.id} tool={t} />)}</div>
            {i === 1 && <AdSlot slot="inline" />}
          </section>
        ))
      ) : (
        <section className="section">
          <p className="result-count" aria-live="polite">{list.length} {list.length === 1 ? 'tool' : 'tools'}</p>
          <div className="tile-grid">{list.map((t) => <ToolTile key={t.id} tool={t} />)}</div>
        </section>
      )}

      <p className="hint-line">Missing something? <Link to="/community#contact">Request a tool</Link>.</p>
    </>
  );
}
