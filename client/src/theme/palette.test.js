import { fixtureColor, derivePalette, targetsPalette, mix, DIM_PALETTE } from './palette';

const rgb = { controls: [{ controlType: 'RGB', components: [
  { type: 'red', name: 'red' }, { type: 'green', name: 'green' }, { type: 'blue', name: 'blue' }] }] };
const dimmer = { controls: [{ controlType: 'Intensity', components: [{ type: 'intensity', name: 'intensity' }] }] };
const dimmerRgb = { controls: [...dimmer.controls, ...rgb.controls] };
const tunable = { controls: [...dimmer.controls,
  { controlType: 'CCT', components: [{ type: 'cct', name: 'cct' }] }] };
const legacy = { channels: [{ name: 'red' }, { name: 'green' }, { name: 'blue' }] };

describe('fixtureColor', () => {
  test('an RGB light takes its level from its brightest channel and its colour from the mix', () => {
    expect(fixtureColor(rgb, { red: 50, green: 0, blue: 0 })).toEqual({ level: 50, color: '#ff0000' });
    expect(fixtureColor(rgb, { red: 100, green: 50, blue: 0 })).toEqual({ level: 100, color: '#ff8000' });
  });
  test('an RGB light at zero is off and has no colour', () => {
    expect(fixtureColor(rgb, { red: 0, green: 0, blue: 0 })).toEqual({ level: 0, color: null });
    expect(fixtureColor(rgb, undefined)).toEqual({ level: 0, color: null });
  });
  test('a dimmer with colour needs both to be up', () => {
    expect(fixtureColor(dimmerRgb, { intensity: 80, red: 0, green: 0, blue: 100 })).toEqual({ level: 80, color: '#0000ff' });
    expect(fixtureColor(dimmerRgb, { intensity: 0, red: 100, green: 100, blue: 100 }).level).toBe(0);
    expect(fixtureColor(dimmerRgb, { intensity: 100, red: 0, green: 0, blue: 0 }).level).toBe(0);
  });
  test('a plain dimmer is warm white', () => {
    expect(fixtureColor(dimmer, { intensity: 40 })).toEqual({ level: 40, color: '#ffe2b0' });
  });
  test('a tunable white moves from warm to cool', () => {
    const warm = fixtureColor(tunable, { intensity: 100, cct: 0 }).color;
    const cool = fixtureColor(tunable, { intensity: 100, cct: 100 }).color;
    expect(warm).toBe('#ffb469');
    expect(cool).toBe('#cfe1ff');
  });
  test('legacy channel lists work by channel name', () => {
    expect(fixtureColor(legacy, { red: 0, green: 100, blue: 0 })).toEqual({ level: 100, color: '#00ff00' });
  });
  test('out-of-range and junk values are clamped, not trusted', () => {
    expect(fixtureColor(dimmer, { intensity: 250 }).level).toBe(100);
    expect(fixtureColor(dimmer, { intensity: 'abc' }).level).toBe(0);
  });
  test('a fixture with nothing we can show makes no light', () => {
    expect(fixtureColor({ controls: [{ components: [{ type: 'pan', name: 'pan' }] }] }, { pan: 50 }))
      .toEqual({ level: 0, color: null });
    expect(fixtureColor(null, { intensity: 50 })).toEqual({ level: 0, color: null });
  });
});

describe('derivePalette', () => {
  test('nothing lit gives no palette', () => {
    expect(derivePalette([])).toBeNull();
    expect(derivePalette([{ level: 0, color: '#ff0000' }, { level: 50, color: null }])).toBeNull();
  });
  test('the brightest light leads', () => {
    const p = derivePalette([{ level: 20, color: '#0000ff' }, { level: 90, color: '#ff0000' }]);
    expect(p[1]).toBe('#ff0000');
    expect(p[2]).toBe('#0000ff');
    expect(p).toHaveLength(4);
  });
  test('one colour still makes four distinct stops', () => {
    const p = derivePalette([{ level: 50, color: '#ff0000' }]);
    expect(new Set(p).size).toBeGreaterThanOrEqual(3);
  });
});

describe('targetsPalette', () => {
  const fixtures = [{ id: 'a', profileId: 'rgb' }, { id: 'b', profileId: 'dim' }, null, { id: 'c', profileId: 'gone' }];
  const profiles = { rgb, dim: dimmer };
  test('comes from the lights in the targets', () => {
    expect(targetsPalette({ a: { red: 100, green: 0, blue: 0 } }, fixtures, profiles)[1]).toBe('#ff0000');
  });
  test('falls back to the old hand-picked colour, then to the dim palette', () => {
    expect(targetsPalette({}, fixtures, profiles, '#00ff00')[1]).toBe('#00ff00');
    expect(targetsPalette({}, fixtures, profiles)).toBe(DIM_PALETTE);
    expect(targetsPalette(undefined, undefined, undefined, 'orange')).toBe(DIM_PALETTE);
  });
});

test('mix blends two colours', () => {
  expect(mix('#000000', '#ffffff', 0.5)).toBe('#808080');
  expect(mix('#ff0000', '#0000ff', 0)).toBe('#ff0000');
});
