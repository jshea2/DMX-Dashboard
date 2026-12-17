// Colour for the Gradient interface is never picked by hand: a look, a cue and the header all take
// their colours from the lights they contain. These are plain functions with no React in them.

export const DIM_PALETTE = ['#160a3c', '#4b2aa8', '#7fb8ff', '#fff3c9'];
const DEEP = '#160a3c';
const WARM_WHITE = '#ffe2b0';

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const hex2 = (n) => Math.round(clamp(n, 0, 255)).toString(16).padStart(2, '0');

export const rgbToHex = (r, g, b) => `#${hex2(r)}${hex2(g)}${hex2(b)}`;

export const hexToRgb = (hex) => {
  const h = String(hex || '').replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(h)) return { r: 0, g: 0, b: 0 };
  return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) };
};

// t = 0 gives a, t = 1 gives b.
export const mix = (a, b, t) => {
  const x = hexToRgb(a);
  const y = hexToRgb(b);
  return rgbToHex(x.r + (y.r - x.r) * t, x.g + (y.g - x.g) * t, x.b + (y.b - x.b) * t);
};

// A colour-temperature channel as a display colour: 0 is the warm end, 100 the cool end.
const cctColor = (percent) => {
  const t = clamp(num(percent), 0, 100) / 100;
  return t < 0.5 ? mix('#ffb469', '#fff1df', t * 2) : mix('#fff1df', '#cfe1ff', (t - 0.5) * 2);
};

const controlsOf = (profile) => {
  if (Array.isArray(profile?.controls)) return profile.controls;
  if (Array.isArray(profile?.channels)) {
    // Legacy profiles list bare channels; treat a channel by what it is called.
    return profile.channels.map((ch) => ({
      controlType: 'Generic',
      components: [{ type: String(ch.name || '').toLowerCase(), name: ch.name }]
    }));
  }
  return [];
};

// What one light looks like for a set of channel values (0-100 each): how bright, and what colour.
// `color` is null for something that makes no light we can name (a fixture with no dimmer or colour).
export function fixtureColor(profile, values) {
  const v = values || {};
  let intensity = null;
  let r = null; let g = null; let b = null; let w = 0; let amber = 0;
  let cct = null;

  controlsOf(profile).forEach((control) => {
    (control.components || []).forEach((comp) => {
      const value = clamp(num(v[comp.name]), 0, 100);
      switch (comp.type) {
        case 'intensity': intensity = Math.max(intensity ?? 0, value); break;
        case 'red': r = value; break;
        case 'green': g = value; break;
        case 'blue': b = value; break;
        case 'white': w = value; break;
        case 'amber': amber = value; break;
        case 'cct': cct = value; break;
        default: break;
      }
    });
  });

  const hasRgb = r !== null && g !== null && b !== null;
  if (hasRgb) {
    // White and amber emitters push the mix towards white and amber.
    const rr = Math.min(100, r + w + amber);
    const gg = Math.min(100, g + w + amber * 0.75);
    const bb = Math.min(100, b + w);
    const peak = Math.max(rr, gg, bb);
    if (peak <= 0) return { level: 0, color: null };
    const color = rgbToHex((rr / peak) * 255, (gg / peak) * 255, (bb / peak) * 255);
    const level = intensity === null ? peak : (intensity * peak) / 100;
    return { level: Math.round(level), color };
  }
  if (intensity === null) return { level: 0, color: null };
  return { level: Math.round(intensity), color: cct === null ? WARM_WHITE : cctColor(cct) };
}

// Four colours for a smear, from a list of { level, color }: brightest lights first.
// Returns null when nothing is lit.
export function derivePalette(entries) {
  const lit = (entries || [])
    .filter((e) => e && e.color && e.level > 0)
    .sort((x, y) => y.level - x.level);
  const colors = [...new Set(lit.map((e) => e.color))];
  if (colors.length === 0) return null;
  const c1 = colors[0];
  const c2 = colors[1] || mix(c1, '#ffffff', 0.4);
  const c3 = colors[2] || c2;
  return [mix(c1, DEEP, 0.75), c1, c2, mix(c3, '#ffffff', 0.5)];
}

// One { level, color } per fixture for a set of targets ({ fixtureId: { channel: value } }),
// as stored on a look or a cue.
export function targetEntries(targets, fixtures, profilesById) {
  return (fixtures || []).map((fixture) => {
    if (!fixture) return null;
    const profile = profilesById?.[fixture.profileId];
    if (!profile) return null;
    return { fixtureId: fixture.id, ...fixtureColor(profile, targets?.[fixture.id]) };
  }).filter(Boolean);
}

// A look's or a cue's palette. `fallbackHex` (a look's old hand-picked colour) is used when its
// lights have no colour to offer, and the dim palette when there is nothing at all.
export function targetsPalette(targets, fixtures, profilesById, fallbackHex) {
  const fromLights = derivePalette(targetEntries(targets, fixtures, profilesById));
  if (fromLights) return fromLights;
  if (fallbackHex && /^#[0-9a-f]{6}$/i.test(fallbackHex)) {
    return derivePalette([{ level: 100, color: fallbackHex }]);
  }
  return DIM_PALETTE;
}

export const paletteStyle = (p) => {
  const pal = p || DIM_PALETTE;
  return { '--a': pal[0], '--b': pal[1], '--c': pal[2], '--d': pal[3], '--base': mix(pal[0], pal[1], 0.4) };
};

// The lit part of a light's bar: dark at the left, the light's colour, a hot edge at the level.
export const fillGradient = (color) => {
  const c = color || WARM_WHITE;
  return `linear-gradient(90deg, ${mix(c, '#121212', 0.78)} 0, ${mix(c, '#1a0f3a', 0.45)} 45%, ${c} 80%, ${mix(c, '#ffffff', 0.55)} 96%)`;
};
