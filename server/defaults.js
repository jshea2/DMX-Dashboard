// Default (home) value, in percent, for one component of a profile control.
// Shared by the state store and the DMX engine so they cannot drift apart.

function finiteOr(value, fallback) {
  const numeric = Number(value);
  return value !== null && value !== undefined && Number.isFinite(numeric) ? numeric : fallback;
}

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

function getDefaultValueForComponent(control, component) {
  const defaultVal = control?.defaultValue;
  if (!defaultVal) {
    if (component.type === 'intensity') return 0;
    if (component.type === 'red' || component.type === 'green' || component.type === 'blue') return 100;
    if (component.type === 'white' || component.type === 'amber') return 100;
    return 0;
  }

  if (defaultVal.type === 'rgb' || defaultVal.type === 'rgbw') {
    if (component.type === 'red') return finiteOr(defaultVal.r, 0) * 100;
    if (component.type === 'green') return finiteOr(defaultVal.g, 0) * 100;
    if (component.type === 'blue') return finiteOr(defaultVal.b, 0) * 100;
    if (component.type === 'white' && defaultVal.type === 'rgbw') return finiteOr(defaultVal.w, 0) * 100;
    return 0;
  }

  if (defaultVal.type === 'scalar') {
    return finiteOr(defaultVal.v, 0) * 100;
  }

  if (defaultVal.type === 'xy') {
    const components = control.components || [];
    const hasPanFine = components.some(comp => comp.type === 'panFine');
    const hasTiltFine = components.some(comp => comp.type === 'tiltFine');
    // A default of 0 is a real position, so only fall back to centre when unset.
    const pan = clamp01(finiteOr(defaultVal.x, 0.5));
    const tilt = clamp01(finiteOr(defaultVal.y, 0.5));
    const panRaw = Math.round(pan * 65535);
    const tiltRaw = Math.round(tilt * 65535);

    if (component.type === 'pan') return hasPanFine ? ((panRaw >> 8) / 255) * 100 : pan * 100;
    if (component.type === 'panFine') return ((panRaw & 0xff) / 255) * 100;
    if (component.type === 'tilt') return hasTiltFine ? ((tiltRaw >> 8) / 255) * 100 : tilt * 100;
    if (component.type === 'tiltFine') return ((tiltRaw & 0xff) / 255) * 100;
  }

  return 0;
}

// Controls for a profile, whichever schema it uses. Legacy `channels` profiles
// are presented as one single-component control each, defaulting to 0.
function getProfileControls(profile) {
  if (Array.isArray(profile?.controls)) return profile.controls;
  if (Array.isArray(profile?.channels)) {
    return profile.channels.map(ch => ({
      components: [{ type: 'generic', name: ch.name, offset: ch.offset }],
      defaultValue: { type: 'scalar', v: 0 }
    }));
  }
  return [];
}

module.exports = { getDefaultValueForComponent, getProfileControls, finiteOr };
