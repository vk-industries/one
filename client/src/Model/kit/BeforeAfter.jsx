import React, { useRef, useState } from 'react';

/** Before / after comparison. Drag, tap or use ← → keys. */
export default function BeforeAfter({ before, after, beforeLabel = 'Original', afterLabel = 'Result', checker = false, alt = '' }) {
  const box = useRef(null);
  const [pos, setPos] = useState(50);
  const move = (clientX) => {
    const r = box.current.getBoundingClientRect();
    setPos(Math.min(100, Math.max(0, ((clientX - r.left) / r.width) * 100)));
  };
  return (
    <div
      ref={box} className={`compare${checker ? ' with-checker' : ''}`} style={{ '--pos': `${pos}%` }} tabIndex={0} role="slider"
      aria-label="Compare before and after" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pos)}
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); move(e.clientX); }}
      onPointerMove={(e) => { if (e.buttons) move(e.clientX); }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') { e.preventDefault(); setPos((p) => Math.max(0, p - 5)); }
        if (e.key === 'ArrowRight') { e.preventDefault(); setPos((p) => Math.min(100, p + 5)); }
        if (e.key === 'Home') setPos(0);
        if (e.key === 'End') setPos(100);
      }}
    >
      <img src={before} alt={alt ? `${alt} (original)` : 'Original'} draggable={false} />
      <div className="cmp-after"><img src={after} alt={alt ? `${alt} (result)` : 'Result'} draggable={false} /></div>
      <span className="cmp-tag l">{beforeLabel}</span>
      <span className="cmp-tag r">{afterLabel}</span>
      <span className="cmp-handle" />
    </div>
  );
}
