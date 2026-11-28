import React from 'react';

/** <Steps steps={['Upload','Adjust','Download']} current={1} /> – current is 0-based. */
export default function Steps({ steps, current }) {
  return (
    <ol className="k-steps" aria-label="Progress">
      {steps.map((s, i) => (
        <React.Fragment key={s}>
          <li className={`k-step ${i < current ? 'done' : i === current ? 'active' : ''}`} aria-current={i === current ? 'step' : undefined}>
            <span className="dot">{i < current ? <i className="bi bi-check-lg" /> : i + 1}</span>
            <span className="lbl">{s}</span>
          </li>
          {i < steps.length - 1 && <li className={`k-step-line ${i < current ? 'done' : ''}`} aria-hidden="true" />}
        </React.Fragment>
      ))}
    </ol>
  );
}
