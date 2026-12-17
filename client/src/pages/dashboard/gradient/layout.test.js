import { selectLayoutItems } from './layout';

const config = {
  fixtureProfiles: [{ id: 'p1' }],
  looks: [
    { id: 'a', name: 'A' }, { id: 'b', name: 'B', dashboardId: 'd1' }, { id: 'c', name: 'C', dashboardId: 'other' }, { id: 'd', name: 'D' }
  ],
  fixtures: [{ id: 'f1', profileId: 'p1' }, { id: 'f2', profileId: 'p1' }, { id: 'f3', profileId: 'gone' }]
};
const layout = (sections) => ({ id: 'd1', sections });

test('looks and lights come out in section order then item order, whatever their Classic mode', () => {
  const out = selectLayoutItems(layout([
    { type: 'static', staticType: 'fixtures', order: 1, items: [{ type: 'fixture', id: 'f2', order: 1 }, { type: 'fixture', id: 'f1', order: 0 }] },
    { type: 'static', staticType: 'looks', order: 0, items: [
      { type: 'look', id: 'b', order: 1, lookUiMode: 'radio' }, { type: 'look', id: 'a', order: 0, lookUiMode: 'toggle' }
    ] }
  ]), config);
  expect(out.looks.map((l) => l.id)).toEqual(['a', 'b']);
  expect(out.fixtures.map((f) => f.id)).toEqual(['f1', 'f2']);
  expect(out.hasCueSection).toBe(false);
});

test('hidden sections and hidden items are left out', () => {
  const out = selectLayoutItems(layout([
    { order: 0, visible: false, items: [{ type: 'look', id: 'a' }] },
    { order: 1, items: [{ type: 'look', id: 'd', visible: false }, { type: 'look', id: 'b' }] }
  ]), config);
  expect(out.looks.map((l) => l.id)).toEqual(['b']);
});

test('an item listed twice is shown once; a custom section can mix looks and lights', () => {
  const out = selectLayoutItems(layout([
    { order: 0, type: 'custom', items: [{ type: 'look', id: 'a', order: 0 }, { type: 'fixture', id: 'f1', order: 1 }] },
    { order: 1, items: [{ type: 'look', id: 'a' }, { type: 'fixture', id: 'f1' }, { type: 'fixture', id: 'f2' }] }
  ]), config);
  expect(out.looks.map((l) => l.id)).toEqual(['a']);
  expect(out.fixtures.map((f) => f.id)).toEqual(['f1', 'f2']);
});

test('looks owned by another dashboard, missing looks and lights without a profile are skipped', () => {
  const out = selectLayoutItems(layout([
    { order: 0, items: [{ type: 'look', id: 'c' }, { type: 'look', id: 'nope' }, { type: 'fixture', id: 'f3' }, { type: 'fixture', id: 'nope' }] }
  ]), config);
  expect(out.looks).toEqual([]);
  expect(out.fixtures).toEqual([]);
});

test('the cue bar shows only when a visible cue section exists', () => {
  expect(selectLayoutItems(layout([{ type: 'static', staticType: 'cues', items: [] }]), config).hasCueSection).toBe(true);
  expect(selectLayoutItems(layout([{ type: 'static', staticType: 'cues', visible: false, items: [] }]), config).hasCueSection).toBe(false);
  expect(selectLayoutItems(null, config)).toEqual({ looks: [], fixtures: [], hasCueSection: false });
});
