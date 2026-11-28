import React from 'react';
import { Link } from 'react-router-dom';
import { toolPath } from '../data/tools';
import { useToolPrefs } from '../lib/useTools';
import { useServerStatus } from '../lib/server';
import { notify } from '../lib/notify';

const gradient = (t) => ({ '--a': t.tint[0], '--b': t.tint[1] });

function FavButton({ tool }) {
  const { isFavorite, toggleFavorite } = useToolPrefs();
  const fav = isFavorite(tool.id);
  return (
    <button
      type="button"
      className={`fav-btn ${fav ? 'on' : ''}`}
      aria-pressed={fav}
      aria-label={fav ? `Remove ${tool.name} from favourites` : `Add ${tool.name} to favourites`}
      title={fav ? 'Remove from favourites' : 'Add to favourites'}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        const added = toggleFavorite(tool.id);
        notify.success(added ? `${tool.short} added to favourites` : `${tool.short} removed from favourites`);
      }}
    >
      <i className={`bi ${fav ? 'bi-star-fill' : 'bi-star'}`} aria-hidden="true" />
    </button>
  );
}

/** variant="icon" = phone home-screen style icon; variant="card" = full tile with description. */
export default function ToolTile({ tool, variant = 'card' }) {
  const { status } = useServerStatus();
  const needsServer = tool.server === 'required';
  const down = needsServer && (status === 'offline' || status === 'unconfigured');

  if (variant === 'icon') {
    return (
      <Link to={toolPath(tool)} className="app-icon" aria-label={`${tool.name}: ${tool.description}`}>
        <span className="app-icon-glyph" style={gradient(tool)}><i className={`bi ${tool.icon}`} aria-hidden="true" /></span>
        <span className="app-icon-label">{tool.short}</span>
      </Link>
    );
  }

  return (
    <div className="tile-wrap">
      <Link to={toolPath(tool)} className="tile">
        <span className="tile-glyph" style={gradient(tool)}><i className={`bi ${tool.icon}`} aria-hidden="true" /></span>
        <span className="tile-text">
          <span className="tile-name">{tool.name}</span>
          <span className="tile-desc">{tool.description}</span>
          <span className="tile-meta">
            {tool.server === 'none' && <span className="chip chip-ok"><i className="bi bi-wifi-off" /> Works offline</span>}
            {down && <span className="chip chip-warn"><i className="bi bi-cloud-slash" /> Server offline</span>}
            {!down && tool.server !== 'none' && <span className="chip"><i className="bi bi-cloud-check" /> Server-powered</span>}
          </span>
        </span>
        <i className="bi bi-chevron-right tile-go" aria-hidden="true" />
      </Link>
      <FavButton tool={tool} />
    </div>
  );
}
