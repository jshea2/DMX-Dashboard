import React from 'react';
import { paletteStyle } from './palette';

// The warp filters every smear and blob pattern is pushed through. Drawn once per page.
export function WarpDefs() {
  return (
    <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden="true" focusable="false">
      <filter id="g-warp" x="-20%" y="-20%" width="140%" height="140%">
        <feTurbulence type="fractalNoise" baseFrequency=".004 .013" numOctaves="2" seed="7" />
        <feDisplacementMap in="SourceGraphic" scale="150" xChannelSelector="R" yChannelSelector="G" />
      </filter>
      <filter id="g-warp0" x="-20%" y="-20%" width="140%" height="140%">
        <feTurbulence type="fractalNoise" baseFrequency=".011 .013" numOctaves="2" seed="3" />
        <feDisplacementMap in="SourceGraphic" scale="70" xChannelSelector="R" yChannelSelector="G" />
      </filter>
      <filter id="g-warp1" x="-20%" y="-20%" width="140%" height="140%">
        <feTurbulence type="fractalNoise" baseFrequency=".015 .013" numOctaves="2" seed="11" />
        <feDisplacementMap in="SourceGraphic" scale="85" xChannelSelector="R" yChannelSelector="G" />
      </filter>
      <filter id="g-warp2" x="-20%" y="-20%" width="140%" height="140%">
        <feTurbulence type="fractalNoise" baseFrequency=".019 .021" numOctaves="1" seed="5" />
        <feDisplacementMap in="SourceGraphic" scale="60" xChannelSelector="G" yChannelSelector="R" />
      </filter>
      <filter id="g-warp3" x="-20%" y="-20%" width="140%" height="140%">
        <feTurbulence type="turbulence" baseFrequency=".018 .02" numOctaves="1" seed="21" />
        <feDisplacementMap in="SourceGraphic" scale="80" xChannelSelector="R" yChannelSelector="G" />
      </filter>
      <filter id="g-warp4" x="-20%" y="-20%" width="140%" height="140%">
        <feTurbulence type="fractalNoise" baseFrequency=".009 .012" numOctaves="3" seed="33" />
        <feDisplacementMap in="SourceGraphic" scale="95" xChannelSelector="G" yChannelSelector="R" />
      </filter>
    </svg>
  );
}

// Each look, cue or preview gets its own noise-blob pattern: soft blobs of its colours, placed,
// sized and warped from its id, so a given look always looks the same.
const blobCache = new Map();
const BLOB_COLOURS = ['b', 'c', 'd', 'c', 'b', 'd', 'c'];

export function blobPattern(seed) {
  const key = String(seed);
  const cached = blobCache.get(key);
  if (cached) return cached;

  let h = 7;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const r = (n) => {
    h = (h * 1664525 + 1013904223) >>> 0;
    return (h / 4294967296) * n;
  };
  const warp = Math.floor(r(5));
  const rot = Math.round(r(360));
  const count = 8 + Math.floor(r(4));
  const offset = Math.floor(r(3));
  const blobs = Array.from({ length: count }, (_, i) => {
    const colour = `var(--${BLOB_COLOURS[(i + offset) % 7]})`;
    const w = (11 + r(15)).toFixed(0);
    const hgt = (12 + r(16)).toFixed(0);
    const x = (26 + r(48)).toFixed(0);
    const y = (28 + r(44)).toFixed(0);
    const core = (35 + r(30)).toFixed(0);
    return `radial-gradient(ellipse ${w}% ${hgt}% at ${x}% ${y}%, ${colour} 0, ${colour} ${core}%, transparent 100%)`;
  });
  const pattern = { warp, rot, backgroundImage: blobs.join(',') };
  blobCache.set(key, pattern);
  return pattern;
}

// A blob pattern filling its (position: relative, overflow: hidden) parent. The palette's
// colours arrive as --a..--d, set here or on any ancestor.
export function Blobs({ seed, palette }) {
  const pattern = blobPattern(seed);
  return (
    <span
      className={`g-sm g-w${pattern.warp}`}
      style={{ '--rot': `${pattern.rot}deg`, ...(palette ? paletteStyle(palette) : null) }}
      aria-hidden="true"
    >
      <i style={{ backgroundImage: pattern.backgroundImage }} />
    </span>
  );
}

// The banded smear behind the header.
export function Smear({ palette, opacity = 1 }) {
  return (
    <div className="g-smear" style={{ ...paletteStyle(palette), opacity }} aria-hidden="true">
      <i />
    </div>
  );
}

const svg = (children, props = {}) => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" {...props}>
    {children}
  </svg>
);

export const Icon = {
  settings: () => svg(<><path d="M4 7h9M19 7h1M4 17h1M11 17h9" /><circle cx="16" cy="7" r="2.5" /><circle cx="8" cy="17" r="2.5" /></>),
  power: () => svg(<><path d="M12 4v8" /><path d="M7.5 7.5a6.5 6.5 0 1 0 9 0" /></>),
  check: () => svg(<path d="M5 12.5l4.5 4.5L19 7.5" />),
  close: () => svg(<path d="M6 6l12 12M18 6L6 18" />),
  back: () => svg(<path d="M14.5 5.5L8 12l6.5 6.5" />),
  menu: () => svg(<><path d="M4 7h16M4 12h16M4 17h16" /></>),
  person: () => svg(<><circle cx="12" cy="8" r="3.5" /><path d="M5 20c.8-3.6 3.5-5.5 7-5.5s6.200 1.900 7 5.500" /></>),
  more: () => (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true" focusable="false">
      <circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" />
    </svg>
  )
};
