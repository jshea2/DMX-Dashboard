const config = require('./config');
const state = require('./state');
const { getDefaultValueForComponent, getProfileControls } = require('./defaults');

const UNIVERSE_SIZE = 512;

function toPercent(value) {
  const numericValue = Number(value);
  if (value === null || value === undefined || !Number.isFinite(numericValue)) return null;
  return Math.max(0, Math.min(100, numericValue));
}

function percentToDmx(percent) {
  return Math.max(0, Math.min(255, Math.round((percent / 100) * 255)));
}

// Helper to get profile for a fixture
function getProfile(cfg, fixture) {
  return cfg.fixtureProfiles?.find(p => p.id === fixture.profileId);
}

function getActiveCueSnapshots(currentState, cfg) {
  const snapshots = [];
  const nowMs = Date.now();
  const cuePlayback = currentState.cuePlayback || {};
  const cueLists = cfg.cueLists || [];
  const layoutsById = new Map((cfg.showLayouts || []).map(layout => [layout.id, layout]));

  Object.entries(cuePlayback).forEach(([dashboardId, playback]) => {
    if (!playback) return;
    if (playback.status === 'stopped') return;
    const layout = layoutsById.get(dashboardId);
    const cueListId = playback.cueListId || layout?.cueListId;
    if (!cueListId) return;
    const cueList = cueLists.find(list => list.id === cueListId);
    if (!cueList || !Array.isArray(cueList.cues) || cueList.cues.length === 0) return;

    let cue = null;
    if (playback.cueId) {
      cue = cueList.cues.find(item => item.id === playback.cueId) || null;
    }
    if (!cue && Number.isInteger(playback.cueIndex) && playback.cueIndex >= 0 && playback.cueIndex < cueList.cues.length) {
      cue = cueList.cues[playback.cueIndex];
    }
    if (!cue) return;

    let transition = null;
    if (playback.transition && typeof playback.transition === 'object') {
      const durationMs = Number(playback.transition.durationMs);
      if (Number.isFinite(durationMs) && durationMs > 0) {
        const startedAtMs = Number.isFinite(Number(playback.transition.startedAtMs))
          ? Number(playback.transition.startedAtMs)
          : nowMs;
        let progress = 0;
        if (playback.status === 'paused') {
          if (Number.isFinite(Number(playback.transition.pausedProgress))) {
            progress = Number(playback.transition.pausedProgress);
          } else {
            const pausedAtMs = Number.isFinite(Number(playback.transition.pausedAtMs))
              ? Number(playback.transition.pausedAtMs)
              : nowMs;
            progress = (pausedAtMs - startedAtMs) / durationMs;
          }
        } else {
          progress = (nowMs - startedAtMs) / durationMs;
        }

        transition = {
          fromTargets: playback.transition.fromTargets || {},
          toTargets: playback.transition.toTargets || cue.targets || {},
          progress: Math.max(0, Math.min(1, progress))
        };
      }
    }

    snapshots.push({
      dashboardId,
      cueListId: cueList.id,
      cueId: cue.id,
      targets: cue.targets || {},
      transition
    });
  });

  return snapshots;
}

function getCueChannelValue(snapshot, fixtureId, channelName) {
  if (!snapshot) return null;

  if (snapshot.transition) {
    const fromFixtureTargets = snapshot.transition.fromTargets?.[fixtureId];
    const toFixtureTargets = snapshot.transition.toTargets?.[fixtureId]
      || snapshot.targets?.[fixtureId];
    const fromValue = toPercent(fromFixtureTargets?.[channelName]);
    const toValue = toPercent(toFixtureTargets?.[channelName]);
    if (fromValue === null && toValue === null) return null;
    const startValue = fromValue !== null ? fromValue : (toValue ?? 0);
    const endValue = toValue !== null ? toValue : startValue;
    return startValue + (endValue - startValue) * snapshot.transition.progress;
  }

  const cueFixtureTargets = snapshot.targets?.[fixtureId];
  if (!cueFixtureTargets) return null;
  return toPercent(cueFixtureTargets[channelName]);
}

class DMXEngine {
  constructor() {
    this.universes = {};
    this.initializeUniverses();
  }

  // Get universe key for a fixture based on protocol.
  // Returns null when the fixture's addressing is not usable.
  getUniverseKey(cfg, fixture) {
    if (cfg.network.protocol === 'artnet') {
      // For Art-Net: encode net/subnet/universe into a unique key
      const net = Number(fixture.artnetNet) || 0;
      const subnet = Number(fixture.artnetSubnet) || 0;
      const universe = Number(fixture.artnetUniverse) || 0;
      return `artnet_${net}_${subnet}_${universe}`;
    }
    // For sACN: use the universe number directly
    const universe = Number(fixture.universe);
    if (!Number.isInteger(universe) || universe < 1 || universe > 63999) return null;
    return String(universe);
  }

  // Keep exactly one zeroed buffer per universe the current patch uses.
  // Buffers for universes that are no longer patched (a fixture moved, or the
  // protocol changed) are dropped so they stop being transmitted.
  initializeUniverses() {
    const cfg = config.get();
    const needed = new Set();
    (cfg.fixtures || []).forEach(fixture => {
      const universeKey = this.getUniverseKey(cfg, fixture);
      if (universeKey !== null) needed.add(universeKey);
    });

    Object.keys(this.universes).forEach(key => {
      if (!needed.has(key)) delete this.universes[key];
    });
    needed.forEach(key => {
      if (!this.universes[key] || this.universes[key].length !== UNIVERSE_SIZE) {
        this.universes[key] = new Array(UNIVERSE_SIZE).fill(0);
      } else {
        this.universes[key].fill(0);
      }
    });
    return cfg;
  }

  computeOutput() {
    const currentState = state.get();
    const cfg = this.initializeUniverses();

    // If blackout, return empty buffers
    if (currentState.blackout) {
      return this.universes;
    }

    const activeCueSnapshots = getActiveCueSnapshots(currentState, cfg);
    const looks = cfg.looks || [];

    // HTP (Highest Takes Precedence) blending
    (cfg.fixtures || []).forEach(fixture => {
      const fixtureId = fixture.id;
      const universeKey = this.getUniverseKey(cfg, fixture);
      const universe = universeKey !== null ? this.universes[universeKey] : null;
      const profile = getProfile(cfg, fixture);
      const startAddress = Number(fixture.startAddress);

      if (!universe || !profile || !Number.isInteger(startAddress)) return;

      const isFixtureOverridden = currentState.overriddenFixtures?.[fixtureId]?.active;
      const isCueOverridden = currentState.cueOverrides?.[fixtureId]?.active;
      const fixtureState = currentState.fixtures?.[fixtureId];

      getProfileControls(profile).forEach(control => {
        (control.components || []).forEach(component => {
          const channelName = component.name;
          const dmxAddress = startAddress + Number(component.offset);
          // Never write outside the universe: a fixture patched past 512 simply
          // has its overflowing channels dropped.
          if (!Number.isInteger(dmxAddress) || dmxAddress < 1 || dmxAddress > UNIVERSE_SIZE) return;

          let maxValue = 0;

          // Source 1: Individual fixture control (direct channel values)
          const directValue = toPercent(fixtureState?.[channelName]);
          if (directValue !== null && directValue > 0) {
            maxValue = Math.max(maxValue, percentToDmx(directValue));
          }

          // Source 2+: Each look's contribution (blend from defaults unless overridden)
          if (!isFixtureOverridden) {
            looks.forEach(look => {
              const targetValue = toPercent(look.targets?.[fixtureId]?.[channelName]);
              if (targetValue === null) return;
              const lookLevel = Number(currentState.looks?.[look.id]) || 0;
              const defaultValue = getDefaultValueForComponent(control, component);
              const effectiveValue = defaultValue + (targetValue - defaultValue) * lookLevel;
              maxValue = Math.max(maxValue, percentToDmx(effectiveValue));
            });
          }

          // Source N+: Active cue contributions (unless this fixture has cue override)
          if (!isCueOverridden) {
            activeCueSnapshots.forEach(snapshot => {
              const cueValue = getCueChannelValue(snapshot, fixtureId, channelName);
              if (cueValue === null) return;
              maxValue = Math.max(maxValue, percentToDmx(cueValue));
            });
          }

          // HTP also applies between fixtures patched onto the same address.
          universe[dmxAddress - 1] = Math.max(universe[dmxAddress - 1], maxValue);
        });
      });
    });

    return this.universes;
  }

  getUniverse(universeNum) {
    return this.universes[universeNum] || new Array(UNIVERSE_SIZE).fill(0);
  }
}

module.exports = new DMXEngine();
