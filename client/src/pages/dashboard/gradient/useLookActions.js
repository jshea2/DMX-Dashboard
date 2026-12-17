import { useCallback, useState } from 'react';

const clamp = (n) => Math.max(0, Math.min(100, n));

const uniqueName = (wanted, looks) => {
  const taken = new Set((looks || []).map((l) => String(l?.name || '').trim().toLowerCase()));
  const base = String(wanted || '').trim() || 'New look';
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; n < 1000; n += 1) {
    if (!taken.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`;
  }
  return `${base} ${Date.now()}`;
};

const sortedItems = (section) => (Array.isArray(section.items) ? section.items : [])
  .slice()
  .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

const renumber = (section, items) => {
  items.forEach((item, index) => { item.order = index; });
  section.items = items;
};

// The section new looks are added to: the one that already holds looks, else one is made.
const looksSectionOf = (layout) => {
  if (!Array.isArray(layout.sections)) layout.sections = [];
  let section = layout.sections.find((s) => (s?.items || []).some((i) => i?.type === 'look'))
    || layout.sections.find((s) => s?.type === 'static' && s.staticType === 'looks');
  if (!section) {
    section = { id: `section-looks-${Date.now()}`, name: 'Looks', type: 'static', staticType: 'looks', visible: true, showClearButton: true, order: -1, items: [] };
    layout.sections.unshift(section);
    layout.sections.forEach((s, index) => { s.order = index; });
  }
  return section;
};

// Adding, renaming, copying, re-recording and deleting one look at a time. Each change is applied
// to a freshly fetched copy of the show (controller.saveConfigMutation), so two people editing at
// once do not overwrite each other. Failures are reported on the dashboard, not thrown.
export function useLookActions(controller) {
  const {
    activeLayout, htpMetadata, saveConfigMutation, sendDashboardUpdate, setDashboardError, getLayoutFixtureDefinitions
  } = controller;
  const layoutId = activeLayout?.id;
  const [busy, setBusy] = useState(false);

  const run = useCallback(async (failureLabel, work) => {
    setBusy(true);
    try {
      return await work();
    } catch (err) {
      setDashboardError(`${failureLabel}: ${err?.message || 'could not reach the server'}`);
      return false;
    } finally {
      setBusy(false);
    }
  }, [setDashboardError]);

  const layoutIn = useCallback((cfg) => {
    const layout = (cfg.showLayouts || []).find((l) => l.id === layoutId);
    if (!layout) throw new Error('this dashboard no longer exists');
    return layout;
  }, [layoutId]);

  const lookIn = (cfg, lookId) => {
    const look = (cfg.looks || []).find((l) => l && l.id === lookId);
    if (!look) throw new Error('that look no longer exists');
    return look;
  };

  // Targets for every channel of every light on this dashboard, from `source(fixtureId, channel)`.
  const buildTargets = useCallback((layout, cfg, source) => {
    const targets = {};
    getLayoutFixtureDefinitions(layout, cfg).forEach((definition) => {
      targets[definition.fixtureId] = {};
      definition.channels.forEach((channel) => {
        const n = Number(source(definition.fixtureId, channel.name));
        targets[definition.fixtureId][channel.name] = Number.isFinite(n) ? Math.round(clamp(n) * 100) / 100 : 0;
      });
    });
    return targets;
  }, [getLayoutFixtureDefinitions]);

  const renameLook = useCallback((lookId, name) => run('Look was not renamed', async () => {
    const wanted = String(name || '').trim();
    if (!wanted) return false;
    await saveConfigMutation((cfg) => {
      const look = lookIn(cfg, lookId);
      if (look.name === wanted) return false;
      look.name = wanted;
      return true;
    });
    return true;
  }), [run, saveConfigMutation]);

  const setExcludeFromCues = useCallback((lookId, exclude) => run('Look was not changed', async () => {
    await saveConfigMutation((cfg) => {
      lookIn(cfg, lookId).excludeFromCues = exclude === true;
      return true;
    });
    return true;
  }), [run, saveConfigMutation]);

  const saveLookTargets = useCallback((lookId, draftTargets) => run('Look was not saved', async () => {
    await saveConfigMutation((cfg) => {
      const look = lookIn(cfg, lookId);
      look.targets = buildTargets(layoutIn(cfg), cfg, (fixtureId, channel) => draftTargets?.[fixtureId]?.[channel]);
      return true;
    });
    return true;
  }), [run, saveConfigMutation, buildTargets, layoutIn]);

  const duplicateLook = useCallback((lookId) => run('Look was not duplicated', async () => {
    let newId = null;
    await saveConfigMutation((cfg) => {
      const look = lookIn(cfg, lookId);
      const layout = layoutIn(cfg);
      newId = `look-${Date.now()}`;
      cfg.looks.push({
        ...JSON.parse(JSON.stringify(look)),
        id: newId,
        name: uniqueName(`${look.name || 'Look'} copy`, cfg.looks),
        dashboardId: layout.id
      });
      const section = (layout.sections || []).find((s) => (s?.items || []).some((i) => i?.type === 'look' && i.id === lookId))
        || looksSectionOf(layout);
      const items = sortedItems(section);
      const at = items.findIndex((i) => i?.type === 'look' && i.id === lookId);
      const original = at >= 0 ? items[at] : null;
      items.splice(at >= 0 ? at + 1 : items.length, 0, {
        type: 'look', id: newId, visible: true, order: 0, lookUiMode: original?.lookUiMode || 'slider'
      });
      renumber(section, items);
      return true;
    });
    return newId;
  }), [run, saveConfigMutation, layoutIn]);

  const deleteLook = useCallback((lookId) => run('Look was not deleted', async () => {
    await saveConfigMutation((cfg) => {
      const layout = layoutIn(cfg);
      (layout.sections || []).forEach((section) => {
        if (!Array.isArray(section?.items)) return;
        renumber(section, sortedItems(section).filter((i) => !(i?.type === 'look' && i.id === lookId)));
      });
      // A look shown on another dashboard too is only taken off this one.
      const usedElsewhere = (cfg.showLayouts || []).some((other) => other.id !== layout.id
        && (other.sections || []).some((s) => (s?.items || []).some((i) => i?.type === 'look' && i.id === lookId)));
      if (!usedElsewhere) cfg.looks = (cfg.looks || []).filter((l) => l && l.id !== lookId);
      return true;
    });
    // Whatever it was contributing to the stage goes with it.
    sendDashboardUpdate({ looks: { [lookId]: 0 } });
    return true;
  }), [run, saveConfigMutation, layoutIn, sendDashboardUpdate]);

  // A new look holding what the chosen lights are doing right now; every other light is left out (0).
  const createLookFromStage = useCallback((name, includedFixtureIds) => run('Look was not saved', async () => {
    const included = new Set(includedFixtureIds || []);
    const shown = htpMetadata || {};
    let newId = null;
    await saveConfigMutation((cfg) => {
      const layout = layoutIn(cfg);
      if (!Array.isArray(cfg.looks)) cfg.looks = [];
      newId = `look-${Date.now()}`;
      cfg.looks.push({
        id: newId,
        name: uniqueName(name, cfg.looks),
        targets: buildTargets(layout, cfg, (fixtureId, channel) => (
          included.has(fixtureId) ? (shown[`${fixtureId}.${channel}`]?.displayValue || 0) : 0
        )),
        showRecordButton: true,
        color: 'blue',
        tags: [],
        dashboardId: layout.id,
        excludeFromCues: false
      });
      const section = looksSectionOf(layout);
      const items = sortedItems(section);
      items.push({ type: 'look', id: newId, visible: true, order: items.length, lookUiMode: 'slider' });
      renumber(section, items);
      return true;
    });
    return newId;
  }), [run, saveConfigMutation, layoutIn, buildTargets, htpMetadata]);

  return { busy, renameLook, setExcludeFromCues, saveLookTargets, duplicateLook, deleteLook, createLookFromStage };
}
