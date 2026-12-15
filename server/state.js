const config = require('./config');

const { getDefaultValueForComponent, getProfileControls } = require('./defaults');

// Helper to get profile for a fixture
function getProfile(cfg, fixture) {
  return cfg.fixtureProfiles?.find(p => p.id === fixture.profileId);
}

// Generate default state dynamically from config
function generateDefaultState() {
  const cfg = config.get();

  const fixtures = {};
  (cfg.fixtures || []).forEach(fixture => {
    const profile = getProfile(cfg, fixture);
    if (!profile) return;

    fixtures[fixture.id] = {};
    getProfileControls(profile).forEach(control => {
      (control.components || []).forEach(comp => {
        if (!comp || !comp.name) return;
        fixtures[fixture.id][comp.name] = getDefaultValueForComponent(control, comp);
      });
    });
  });

  const looks = {};
  (cfg.looks || []).forEach(look => {
    looks[look.id] = 0;
  });

  const cuePlayback = {};
  (cfg.showLayouts || []).forEach(layout => {
    if (!layout?.id) return;
    cuePlayback[layout.id] = {
      cueListId: layout.cueListId || cfg.cueLists?.[0]?.id || null,
      cueId: null,
      cueIndex: -1,
      status: 'stopped',
      transition: null
    };
  });

  return {
    blackout: false,
    fixtures,
    looks,
    overriddenFixtures: {},
    fixtureHsv: {},
    cuePlayback,
    cueOverrides: {}
  };
}

class State {
  constructor() {
    this.state = generateDefaultState();
    this.listeners = [];
  }

  // Reinitialize state when config changes (e.g., fixtures added/removed)
  reinitialize() {
    const newDefaults = generateDefaultState();
    // Merge existing values with new structure
    const mergedFixtures = {};
    Object.keys(newDefaults.fixtures).forEach(fixtureId => {
      if (this.state.fixtures[fixtureId]) {
        // Keep existing values, add any new channels
        mergedFixtures[fixtureId] = { ...newDefaults.fixtures[fixtureId], ...this.state.fixtures[fixtureId] };
      } else {
        mergedFixtures[fixtureId] = newDefaults.fixtures[fixtureId];
      }
    });

    const mergedLooks = {};
    Object.keys(newDefaults.looks).forEach(lookId => {
      mergedLooks[lookId] = this.state.looks[lookId] !== undefined ? this.state.looks[lookId] : 0;
    });

    const mergedCuePlayback = {};
    Object.keys(newDefaults.cuePlayback || {}).forEach(layoutId => {
      const existing = this.state.cuePlayback?.[layoutId];
      if (existing) {
        mergedCuePlayback[layoutId] = {
          ...newDefaults.cuePlayback[layoutId],
          ...existing
        };
      } else {
        mergedCuePlayback[layoutId] = newDefaults.cuePlayback[layoutId];
      }
    });

    this.state = {
      blackout: this.state.blackout,
      fixtures: mergedFixtures,
      looks: mergedLooks,
      overriddenFixtures: this.state.overriddenFixtures || {},
      fixtureHsv: this.state.fixtureHsv || {},
      cuePlayback: mergedCuePlayback,
      cueOverrides: this.state.cueOverrides || {}
    };
    this.notifyListeners();
  }

  get() {
    return this.state;
  }

  update(updates) {
    const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
    if (!isObject(updates)) return;
    // Only plain objects are merged; anything else in a section is ignored so a
    // malformed message cannot corrupt the shared state.
    ['looks', 'fixtures', 'fixtureHsv', 'cuePlayback', 'overriddenFixtures', 'cueOverrides'].forEach((key) => {
      if (updates[key] !== undefined && !isObject(updates[key])) {
        updates = { ...updates, [key]: undefined };
      }
    });

    if (updates.blackout !== undefined) {
      this.state.blackout = Boolean(updates.blackout);
    }

    if (updates.looks) {
      this.state.looks = { ...this.state.looks, ...updates.looks };
    }

    if (updates.fixtures) {
      Object.keys(updates.fixtures).forEach(fixtureId => {
        if (!isObject(updates.fixtures[fixtureId])) return;
        this.state.fixtures[fixtureId] = {
          ...this.state.fixtures[fixtureId],
          ...updates.fixtures[fixtureId]
        };
      });
    }

    if (updates.fixtureHsv) {
      this.state.fixtureHsv = {
        ...this.state.fixtureHsv,
        ...updates.fixtureHsv
      };
    }

    if (updates.cuePlayback) {
      Object.keys(updates.cuePlayback).forEach(layoutId => {
        const nextPlayback = updates.cuePlayback[layoutId];
        if (nextPlayback === null) {
          delete this.state.cuePlayback[layoutId];
        } else if (isObject(nextPlayback)) {
          this.state.cuePlayback[layoutId] = {
            ...(this.state.cuePlayback[layoutId] || {}),
            ...nextPlayback
          };
        }
      });
    }

    // Handle overriddenFixtures updates
    // Format: { fixtureId: { active: boolean, looks: [{ id, color }] } }
    if (updates.overriddenFixtures) {
      Object.keys(updates.overriddenFixtures).forEach(fixtureId => {
        const override = updates.overriddenFixtures[fixtureId];
        if (!isObject(override) || override.active === false) {
          // Clear override for this fixture
          delete this.state.overriddenFixtures[fixtureId];
        } else {
          // Set override for this fixture
          this.state.overriddenFixtures[fixtureId] = override;
        }
      });
    }

    // Handle cueOverrides updates
    // Format: { fixtureId: { active: boolean, dashboardId, cueListId, cueId } }
    if (updates.cueOverrides) {
      Object.keys(updates.cueOverrides).forEach(fixtureId => {
        const override = updates.cueOverrides[fixtureId];
        if (!isObject(override) || override.active === false) {
          delete this.state.cueOverrides[fixtureId];
        } else {
          this.state.cueOverrides[fixtureId] = override;
        }
      });
    }

    this.notifyListeners();
  }

  addListener(callback) {
    this.listeners.push(callback);
  }

  removeListener(callback) {
    this.listeners = this.listeners.filter(l => l !== callback);
  }

  notifyListeners() {
    this.listeners.forEach(callback => callback(this.state));
  }

  reset() {
    this.state = generateDefaultState();
    this.notifyListeners();
  }
}

module.exports = new State();
