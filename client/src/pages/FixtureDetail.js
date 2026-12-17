import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { useWebSocketContext } from '../contexts/WebSocketContext';
import { rgbToHsv, hsvToRgb } from '../utils/color';
import ColorWheel from '../components/ColorWheel';
import Slider from '../components/Slider';
import './FixtureDetail.css';
import { apiFetch } from '../utils/api';

const COLOR_EDIT_MODES = ['wheel', 'hsv', 'rgb'];
const ATTRIBUTE_CLIPBOARD_STORAGE_KEY = 'fixture-attribute-clipboard:v1';
const PROFILE_LINK_STORAGE_KEY = 'fixture-profile-link-map:v1';

const isValidColorEditMode = (mode) => COLOR_EDIT_MODES.includes(mode);

// Normalized (0-1) default with a fallback that still honours an explicit 0.
const normalizedDefaultOr = (rawValue, fallback) => {
  if (rawValue === null || rawValue === undefined || rawValue === '') return fallback;
  const numeric = Number(rawValue);
  return Number.isFinite(numeric) ? numeric : fallback;
};

const getColorEditModeStorageKey = (fixtureId, controlId) =>
  `fixture-color-edit-mode:${fixtureId}:${controlId}`;

// Used two ways: as the /fixture/:fixtureId page (Classic), and embedded in a sheet (Gradient),
// where the fixture and dashboard come from props and Back closes the sheet instead of navigating.
function FixtureDetail({ fixtureId: fixtureIdProp, dashboardId: dashboardIdProp, embedded = false, onClose } = {}) {
  const params = useParams();
  const fixtureId = fixtureIdProp || params.fixtureId;
  const routerNavigate = useNavigate();
  const navigate = useCallback((...args) => {
    if (embedded) {
      if (typeof onClose === 'function') onClose();
      return;
    }
    routerNavigate(...args);
  }, [embedded, onClose, routerNavigate]);
  const location = useLocation();
  const locationDashboardId = dashboardIdProp || location.state?.dashboardId;
  const { state, sendUpdate, setFixtureHsv, hsvCache, configVersion, role, getDashboardRole, serverNow } = useWebSocketContext();
  const [config, setConfig] = useState(null);
  const [configError, setConfigError] = useState('');
  const configRequestSeqRef = useRef(0);
  const hasConfigRef = useRef(false);
  const hsvCacheRef = useRef(hsvCache);
  hsvCacheRef.current = hsvCache;
  const [activeTab, setActiveTab] = useState(null);
  const [colorEditModeByControl, setColorEditModeByControl] = useState({});
  const [manuallyAdjusted, setManuallyAdjusted] = useState({}); // Tracks channels manually touched
  const [channelOverrides, setChannelOverrides] = useState({}); // Tracks override state (white outline)
  const [frozenChannels, setFrozenChannels] = useState({}); // Tracks frozen values after recording (grey outline)
  const [overriddenLooks, setOverriddenLooks] = useState([]); // Tracks which looks were active when override happened
  const [attributeClipboard, setAttributeClipboard] = useState(null);
  const [copyPasteStatus, setCopyPasteStatus] = useState('');
  const [profileLinkMap, setProfileLinkMap] = useState({});

  const fetchConfig = useCallback(async () => {
    const requestSeq = ++configRequestSeqRef.current;
    try {
      const res = await apiFetch('/api/config');
      if (!res.ok) {
        throw new Error(`Server returned ${res.status}`);
      }
      const data = await res.json();
      // Ignore responses that arrive out of order (or after unmount)
      if (requestSeq !== configRequestSeqRef.current) return;
      if (!data || typeof data !== 'object') {
        throw new Error('Server returned an empty configuration');
      }
      hasConfigRef.current = true;
      setConfig(data);
      setConfigError('');
    } catch (err) {
      if (requestSeq !== configRequestSeqRef.current) return;
      console.error('Failed to fetch config:', err);
      // Keep showing the last good config if we have one
      if (!hasConfigRef.current) {
        setConfigError(err?.message || 'Could not reach the server');
      }
    }
  }, []);

  // Fetch config on mount and whenever the server reports a config change
  useEffect(() => {
    fetchConfig();
  }, [configVersion, fetchConfig]);

  useEffect(() => () => {
    // Invalidate any in-flight request on unmount
    configRequestSeqRef.current += 1;
  }, []);

  // Dashboard context: prefer the one we navigated from; otherwise (direct URL /
  // refresh) derive it from config so the server applies the right dashboard role.
  const dashboardId = useMemo(() => {
    if (locationDashboardId) return locationDashboardId;
    const layouts = (config?.showLayouts || []).filter(Boolean);
    const layoutHasFixture = (layout) => (layout.sections || []).some(
      section => (section?.items || []).some(item => item?.type === 'fixture' && item.id === fixtureId)
    );
    const activeLayout = layouts.find(layout => layout.id === config?.activeLayoutId);
    if (activeLayout && layoutHasFixture(activeLayout)) return activeLayout.id;
    return layouts.find(layoutHasFixture)?.id;
  }, [locationDashboardId, config?.showLayouts, config?.activeLayoutId, fixtureId]);

  const effectiveRole = (dashboardId && typeof getDashboardRole === 'function')
    ? getDashboardRole(dashboardId)
    : (role || 'viewer');
  const isViewer = effectiveRole === 'viewer';

  // Find the fixture in config
  const fixture = config?.fixtures?.find(f => f.id === fixtureId);
  const profile = config?.fixtureProfiles?.find(p => p.id === fixture?.profileId);
  const fixtureState = useMemo(() => state?.fixtures?.[fixtureId] || {}, [state?.fixtures, fixtureId]);
  const isProfileLinked = Boolean(profile?.id && profileLinkMap[profile.id]);
  const linkedFixtureIds = useMemo(() => {
    if (!isProfileLinked || !profile?.id) return [];
    return (config?.fixtures || [])
      .filter(f => f && f.profileId === profile.id && f.id !== fixtureId)
      .map(f => f.id);
  }, [isProfileLinked, profile?.id, config?.fixtures, fixtureId]);

  const persistProfileLinkMap = useCallback((nextMap) => {
    setProfileLinkMap(nextMap);
    try {
      window.localStorage.setItem(PROFILE_LINK_STORAGE_KEY, JSON.stringify(nextMap));
    } catch (err) {
      console.warn('Failed to write profile link map:', err);
    }
  }, []);

  const toggleProfileLink = useCallback(() => {
    if (!profile?.id) return;
    if (isViewer) return;
    const willEnable = !profileLinkMap[profile.id];
    const nextMap = { ...profileLinkMap };
    if (willEnable) {
      nextMap[profile.id] = true;
    } else {
      // Match Dashboard: unlinked profiles are removed from the map
      delete nextMap[profile.id];
    }
    persistProfileLinkMap(nextMap);

    const totalSameProfile = (config?.fixtures || []).filter(f => f?.profileId === profile.id).length;
    if (willEnable) {
      setCopyPasteStatus(`↯ Link enabled (${totalSameProfile} fixtures)`);
    } else {
      setCopyPasteStatus('↯ Link disabled');
    }
  }, [profile?.id, profileLinkMap, persistProfileLinkMap, config?.fixtures, isViewer]);

  const sendFixtureUpdate = useCallback((data) => {
    // Viewers cannot drive controls; the server would reject the update anyway.
    if (isViewer) return;
    if (!isProfileLinked || !profile?.id || linkedFixtureIds.length === 0) {
      sendUpdate(data, dashboardId);
      return;
    }

    const payload = { ...data };

    if (data.fixtures && data.fixtures[fixtureId]) {
      const sourceFixtureUpdate = data.fixtures[fixtureId];
      payload.fixtures = { ...data.fixtures };
      linkedFixtureIds.forEach(targetId => {
        payload.fixtures[targetId] = {
          ...(payload.fixtures[targetId] || {}),
          ...sourceFixtureUpdate
        };
      });
    }

    if (data.fixtureHsv && data.fixtureHsv[fixtureId]) {
      const sourceHsv = data.fixtureHsv[fixtureId];
      payload.fixtureHsv = { ...data.fixtureHsv };
      linkedFixtureIds.forEach(targetId => {
        payload.fixtureHsv[targetId] = { ...sourceHsv };
      });
    }

    if (data.overriddenFixtures && Object.prototype.hasOwnProperty.call(data.overriddenFixtures, fixtureId)) {
      const sourceOverride = data.overriddenFixtures[fixtureId];
      payload.overriddenFixtures = { ...data.overriddenFixtures };
      linkedFixtureIds.forEach(targetId => {
        payload.overriddenFixtures[targetId] = sourceOverride === null ? null : { ...sourceOverride };
      });
    }

    if (data.cueOverrides && Object.prototype.hasOwnProperty.call(data.cueOverrides, fixtureId)) {
      const sourceCueOverride = data.cueOverrides[fixtureId];
      payload.cueOverrides = { ...data.cueOverrides };
      linkedFixtureIds.forEach(targetId => {
        payload.cueOverrides[targetId] = (sourceCueOverride === null || typeof sourceCueOverride !== 'object')
          ? sourceCueOverride
          : { ...sourceCueOverride };
      });
    }

    sendUpdate(payload, dashboardId);
  }, [isViewer, isProfileLinked, profile?.id, linkedFixtureIds, sendUpdate, dashboardId, fixtureId]);

  useEffect(() => {
    if (!fixtureId || !Array.isArray(profile?.controls)) return;

    const rgbControls = profile.controls.filter(
      control => control?.controlType === 'RGB' || control?.controlType === 'RGBW'
    );
    if (rgbControls.length === 0) return;

    setColorEditModeByControl(prev => {
      const next = { ...prev };
      let changed = false;

      rgbControls.forEach(control => {
        if (!control?.id || next[control.id]) return;

        let savedMode = 'wheel';
        try {
          const raw = window.localStorage.getItem(getColorEditModeStorageKey(fixtureId, control.id));
          if (isValidColorEditMode(raw)) {
            savedMode = raw;
          }
        } catch (err) {
          console.warn('Failed to read color edit mode from localStorage:', err);
        }

        next[control.id] = savedMode;
        changed = true;
      });

      return changed ? next : prev;
    });
  }, [fixtureId, profile?.controls]);

  const updateColorEditMode = useCallback((controlId, mode) => {
    if (!controlId || !isValidColorEditMode(mode)) return;

    setColorEditModeByControl(prev => ({
      ...prev,
      [controlId]: mode
    }));

    try {
      window.localStorage.setItem(getColorEditModeStorageKey(fixtureId, controlId), mode);
    } catch (err) {
      console.warn('Failed to write color edit mode to localStorage:', err);
    }
  }, [fixtureId]);

  const readAttributeClipboard = useCallback(() => {
    try {
      const raw = window.localStorage.getItem(ATTRIBUTE_CLIPBOARD_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.components)) {
        return null;
      }
      return parsed;
    } catch (err) {
      console.warn('Failed to parse attribute clipboard:', err);
      return null;
    }
  }, []);

  const refreshAttributeClipboard = useCallback(() => {
    setAttributeClipboard(readAttributeClipboard());
  }, [readAttributeClipboard]);

  useEffect(() => {
    refreshAttributeClipboard();
    const handleStorage = (event) => {
      if (event.key === ATTRIBUTE_CLIPBOARD_STORAGE_KEY) {
        refreshAttributeClipboard();
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [refreshAttributeClipboard]);

  useEffect(() => {
    if (!copyPasteStatus) return;
    const timeout = setTimeout(() => setCopyPasteStatus(''), 2200);
    return () => clearTimeout(timeout);
  }, [copyPasteStatus]);

  const readProfileLinkMap = useCallback(() => {
    try {
      const raw = window.localStorage.getItem(PROFILE_LINK_STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      return parsed;
    } catch (err) {
      console.warn('Failed to parse profile link map:', err);
      return {};
    }
  }, []);

  useEffect(() => {
    setProfileLinkMap(readProfileLinkMap());
    const handleStorage = (event) => {
      if (event.key === PROFILE_LINK_STORAGE_KEY) {
        setProfileLinkMap(readProfileLinkMap());
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [readProfileLinkMap]);

  // Sync local override state with server's overriddenFixtures on load
  useEffect(() => {
    const serverOverride = state?.overriddenFixtures?.[fixtureId];
    if (serverOverride?.active && serverOverride.looks) {
      // Restore local state from server
      setOverriddenLooks(serverOverride.looks);
      // Mark all channels as overridden
      if (profile?.controls) {
        const overrides = {};
        profile.controls.forEach(control => {
          control.components?.forEach(comp => {
            overrides[comp.name] = true;
          });
        });
        setChannelOverrides(overrides);
      }
    }
  }, [state?.overriddenFixtures, fixtureId, profile]);

  // When the override is cleared on the server (another device, Clear All, cue GO...),
  // drop the local override flags so the page shows look/cue values again.
  const serverLookOverrideActive = Boolean(state?.overriddenFixtures?.[fixtureId]?.active);
  const serverCueOverrideActive = Boolean(state?.cueOverrides?.[fixtureId]?.active);
  const serverOverrideActive = serverLookOverrideActive || serverCueOverrideActive;
  const prevServerOverrideRef = useRef({ fixtureId, active: serverOverrideActive });
  useEffect(() => {
    const prev = prevServerOverrideRef.current;
    prevServerOverrideRef.current = { fixtureId, active: serverOverrideActive };
    if (prev.fixtureId !== fixtureId) return;
    if (prev.active && !serverOverrideActive) {
      setChannelOverrides({});
      setOverriddenLooks([]);
    }
  }, [serverOverrideActive, fixtureId]);

  const getCueChannelValue = useCallback((snapshot, targetFixtureId, channelName) => {
    const toPercent = (value) => {
      const numeric = Number(value);
      if (!Number.isFinite(numeric)) return null;
      return Math.max(0, Math.min(100, numeric));
    };

    if (!snapshot) return null;

    if (snapshot.transition) {
      const fromFixtureTargets = snapshot.transition.fromTargets?.[targetFixtureId];
      const toFixtureTargets = snapshot.transition.toTargets?.[targetFixtureId]
        || snapshot.targets?.[targetFixtureId];
      const fromValue = toPercent(fromFixtureTargets?.[channelName]);
      const toValue = toPercent(toFixtureTargets?.[channelName]);
      if (fromValue === null && toValue === null) return null;
      const startValue = fromValue !== null ? fromValue : (toValue ?? 0);
      const endValue = toValue !== null ? toValue : startValue;
      const progress = Math.max(0, Math.min(1, Number(snapshot.transition.progress) || 0));
      return startValue + ((endValue - startValue) * progress);
    }

    const cueFixtureTargets = snapshot.targets?.[targetFixtureId];
    if (!cueFixtureTargets) return null;
    return toPercent(cueFixtureTargets[channelName]);
  }, []);

  const activeCueSnapshots = useMemo(() => {
    if (!state || !config) return [];

    // Cue timestamps are on the server's clock, so compare against that.
    const nowMs = typeof serverNow === 'function' ? serverNow() : Date.now();
    const cuePlaybackByDashboard = state?.cuePlayback || {};
    const cueLists = config?.cueLists || [];
    const layoutsById = new Map((config?.showLayouts || []).map(layout => [layout.id, layout]));
    const snapshots = [];

    Object.entries(cuePlaybackByDashboard).forEach(([dashboardKey, playback]) => {
      if (!playback || playback.status === 'stopped') return;

      const layout = layoutsById.get(dashboardKey);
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
        dashboardId: dashboardKey,
        cueListId,
        cueId: cue.id,
        targets: cue.targets || {},
        transition
      });
    });

    return snapshots;
  }, [state, config, serverNow]);

  const activeCueForFixture = useMemo(() => {
    for (const snapshot of activeCueSnapshots) {
      const hasCueTargets = Boolean(snapshot?.targets?.[fixtureId]);
      const hasTransitionTargets = Boolean(snapshot?.transition?.toTargets?.[fixtureId] || snapshot?.transition?.fromTargets?.[fixtureId]);
      if (!hasCueTargets && !hasTransitionTargets) continue;
      return {
        dashboardId: snapshot.dashboardId,
        cueListId: snapshot.cueListId,
        cueId: snapshot.cueId
      };
    }
    return null;
  }, [activeCueSnapshots, fixtureId]);

  // Compute HTP metadata for this fixture's channels
  const { metadata: htpMetadata, channelsToRelease } = useMemo(() => {
    const metadata = {}; // { channelName: { contributors: [], displayValue: number, isOverridden, isFrozen } }
    const channelsToRelease = [];

    if (!profile || !state || !config) return { metadata, channelsToRelease };

    // Get all channel names from profile
    const channelNames = [];
    if (profile.controls && Array.isArray(profile.controls)) {
      profile.controls.forEach(control => {
        if (control.components && Array.isArray(control.components)) {
          control.components.forEach(comp => {
            channelNames.push(comp.name);
          });
        }
      });
    }

    const getDefaultValueForComponent = (control, component) => {
      const defaultVal = control.defaultValue;
      if (!defaultVal) {
        if (component.type === 'intensity') return 0;
        if (component.type === 'red' || component.type === 'green' || component.type === 'blue') return 100;
        if (component.type === 'white' || component.type === 'amber') return 100;
        return 0;
      }

      if (defaultVal.type === 'rgb') {
        if (component.type === 'red') return (defaultVal.r || 0) * 100;
        if (component.type === 'green') return (defaultVal.g || 0) * 100;
        if (component.type === 'blue') return (defaultVal.b || 0) * 100;
      } else if (defaultVal.type === 'rgbw') {
        if (component.type === 'red') return (defaultVal.r || 0) * 100;
        if (component.type === 'green') return (defaultVal.g || 0) * 100;
        if (component.type === 'blue') return (defaultVal.b || 0) * 100;
        if (component.type === 'white') return (defaultVal.w || 0) * 100;
      } else if (defaultVal.type === 'scalar') {
        return (defaultVal.v || 0) * 100;
      } else if (defaultVal.type === 'xy') {
        const hasPanFine = control.components?.some(comp => comp.type === 'panFine');
        const hasTiltFine = control.components?.some(comp => comp.type === 'tiltFine');
        const panNormalized = normalizedDefaultOr(defaultVal.x, 0.5);
        const tiltNormalized = normalizedDefaultOr(defaultVal.y, 0.5);

        if (component.type === 'pan') {
          if (hasPanFine) {
            const raw = Math.round(Math.max(0, Math.min(1, panNormalized)) * 65535);
            return ((raw >> 8) / 255) * 100;
          }
          return panNormalized * 100;
        }
        if (component.type === 'panFine') {
          const raw = Math.round(Math.max(0, Math.min(1, panNormalized)) * 65535);
          return ((raw & 0xff) / 255) * 100;
        }
        if (component.type === 'tilt') {
          if (hasTiltFine) {
            const raw = Math.round(Math.max(0, Math.min(1, tiltNormalized)) * 65535);
            return ((raw >> 8) / 255) * 100;
          }
          return tiltNormalized * 100;
        }
        if (component.type === 'tiltFine') {
          const raw = Math.round(Math.max(0, Math.min(1, tiltNormalized)) * 65535);
          return ((raw & 0xff) / 255) * 100;
        }
      }

      return 0;
    };

    const defaultValues = {};
    if (profile?.controls) {
      profile.controls.forEach(control => {
        if (control.components && Array.isArray(control.components)) {
          control.components.forEach(comp => {
            defaultValues[comp.name] = getDefaultValueForComponent(control, comp);
          });
        }
      });
    }

    // For each channel, compute display value
    channelNames.forEach(channelName => {
      const sources = [];
      const lookContributors = [];
      const serverOverride = state?.overriddenFixtures?.[fixtureId];
      const cueOverride = state?.cueOverrides?.[fixtureId];

      // Source 1: Direct fixture control
      if (fixtureState && fixtureState[channelName] > 0) {
        sources.push({
          type: 'fixture',
          value: fixtureState[channelName],
          lookId: null,
          color: null
        });
      }

      // Source 2+: Each look (blend from default to snapshot)
      config.looks?.forEach(look => {
        const lookLevel = state.looks?.[look.id] ?? 0;
        if (look.targets?.[fixtureId]) {
          const target = look.targets[fixtureId];
          const targetValue = target[channelName];
          if (targetValue !== undefined) {
            const defaultValue = defaultValues[channelName] ?? 0;
            const diff = Math.abs(targetValue - defaultValue);
            if (lookLevel > 0 && diff > 0.01) {
              const effectiveValue = defaultValue + (targetValue - defaultValue) * lookLevel;
              sources.push({
                type: 'look',
                value: effectiveValue,
                lookId: look.id,
                color: look.color || 'blue',
                lookLevel,
                targetValue
              });
              lookContributors.push({
                lookId: look.id,
                color: look.color || 'blue',
                value: effectiveValue
              });
            }
          }
        }
      });

      // Source N+: Active cue values (unless this fixture has an active cue override)
      if (!cueOverride?.active) {
        activeCueSnapshots.forEach(snapshot => {
          const cueValue = getCueChannelValue(snapshot, fixtureId, channelName);
          if (cueValue === null) return;
          sources.push({
            type: 'cue',
            value: cueValue,
            cueId: snapshot.cueId,
            color: 'cue'
          });
        });
      }

      // Check if this channel is overridden (local override, server look override, or cue override)
      if (channelOverrides[channelName] || serverOverride?.active || cueOverride?.active) {
        // Override mode: use direct fixture value
        // For contributors, use overriddenLooks if current lookContributors is empty
        // (because looks were zeroed out when entering override mode)
        let overrideContributors = lookContributors;
        if (lookContributors.length === 0 && overriddenLooks.length > 0) {
          // Use saved overriddenLooks for grey dot display
          overrideContributors = overriddenLooks.map(look => ({
            lookId: look.id,
            color: look.color,
            value: 100
          }));
        }
        
        metadata[channelName] = {
          overridden: true,
          frozen: false,
          contributors: overrideContributors, // Use saved or current contributors for grey dots
          displayValue: fixtureState?.[channelName] || 0,
          hasManualValue: true,
          lookIntensity: 0
        };
        return;
      }

      // Check if channel is frozen
      const frozenValue = frozenChannels[channelName];
      const isFrozen = frozenValue !== undefined;

      if (isFrozen) {
        const lookSources = sources.filter(s => s.type === 'look' && s.lookLevel > 0);

        // Check if any look controlling this channel is at 100%
        let hasLookAt100 = false;
        config.looks?.forEach(look => {
          const lookLevel = state.looks?.[look.id] ?? 0;
          if (lookLevel >= 1 && look.targets?.[fixtureId]) {
            const targetValue = look.targets[fixtureId][channelName];
            const defaultValue = defaultValues[channelName] ?? 0;
            if (targetValue !== undefined && Math.abs(targetValue - defaultValue) > 0.01) {
              hasLookAt100 = true;
            }
          }
        });

        if (hasLookAt100) {
          // Release this channel - a look controlling it is at 100%
          channelsToRelease.push(channelName);
          // Fall through to normal HTP computation below
        } else {
          // Stay frozen - show frozen value with grey outline
          metadata[channelName] = {
            frozen: true,
            overridden: false,
            contributors: lookSources.map(c => ({ lookId: c.lookId, color: c.color, value: c.value })),
            displayValue: frozenValue,
            hasManualValue: false,
            lookIntensity: 0
          };
          return;
        }
      }

      // HTP: Highest value wins
      const maxValue = sources.length > 0 ? Math.max(...sources.map(s => s.value)) : 0;

      // Find highest look intensity for opacity
      const lookIntensities = sources
        .filter(s => s.type === 'look' && s.lookLevel > 0)
        .map(s => state.looks?.[s.lookId] || 0);
      const maxLookIntensity = lookIntensities.length > 0 ? Math.max(...lookIntensities) : 0;

      metadata[channelName] = {
        frozen: false,
        overridden: false,
        contributors: lookContributors,
        displayValue: maxValue,
        hasManualValue: manuallyAdjusted[channelName] || false,
        lookIntensity: maxLookIntensity
      };
    });

    return { metadata, channelsToRelease };
  }, [
    profile,
    state,
    config,
    channelOverrides,
    frozenChannels,
    overriddenLooks,
    manuallyAdjusted,
    fixtureId,
    fixtureState,
    activeCueSnapshots,
    getCueChannelValue
  ]);

  // Keep HSV cache in sync with current RGB display (looks/HTP) when not manually adjusted
  useEffect(() => {
    if (!profile || !fixtureId) return;
    if (manuallyAdjusted && Object.keys(manuallyAdjusted).length > 0) return;

    const rgbControl = profile.controls?.find(c => c.controlType === 'RGB' || c.controlType === 'RGBW');
    if (!rgbControl?.components) return;
    const redComp = rgbControl.components.find(c => c.type === 'red');
    const greenComp = rgbControl.components.find(c => c.type === 'green');
    const blueComp = rgbControl.components.find(c => c.type === 'blue');
    if (!redComp || !greenComp || !blueComp) return;

    const redMeta = htpMetadata[redComp.name];
    const greenMeta = htpMetadata[greenComp.name];
    const blueMeta = htpMetadata[blueComp.name];
    const r = redMeta?.displayValue ?? 0;
    const g = greenMeta?.displayValue ?? 0;
    const b = blueMeta?.displayValue ?? 0;

    if (r > 0 || g > 0 || b > 0) {
      const nextHsv = rgbToHsv(r, g, b);
      const cached = hsvCacheRef.current?.[fixtureId];
      const unchanged = cached
        && Math.abs((cached.h ?? 0) - nextHsv.h) < 0.01
        && Math.abs((cached.s ?? 0) - nextHsv.s) < 0.01
        && Math.abs((cached.v ?? 0) - nextHsv.v) < 0.01;
      // Only write when the value actually changed (avoids re-rendering every consumer per message)
      if (!unchanged) {
        setFixtureHsv(fixtureId, nextHsv);
      }
    }
  }, [profile, fixtureId, htpMetadata, manuallyAdjusted, setFixtureHsv]);

  // Release frozen channels when look values match
  useEffect(() => {
    if (!channelsToRelease || channelsToRelease.length === 0) return;

    setFrozenChannels(prev => {
      const updated = { ...prev };
      channelsToRelease.forEach(channelName => {
        delete updated[channelName];
      });
      return updated;
    });

    const fixtureUpdates = {};
    channelsToRelease.forEach(channelName => {
      fixtureUpdates[channelName] = 0;
    });

    if (Object.keys(fixtureUpdates).length > 0) {
      sendFixtureUpdate({ fixtures: { [fixtureId]: fixtureUpdates } });
    }
  }, [channelsToRelease, fixtureId, sendFixtureUpdate]);

  // If fixture not found, redirect back to dashboard
  useEffect(() => {
    if (config && !fixture) {
      navigate('/dashboard');
    }
  }, [config, fixture, navigate]);

  // Group controls by domain for tabs
  const controlsByDomain = {};
  if (profile?.controls) {
    profile.controls.forEach(control => {
      const domain = control.domain || 'Other';
      if (!controlsByDomain[domain]) {
        controlsByDomain[domain] = [];
      }
      controlsByDomain[domain].push(control);
    });
  }
  const allControls = profile?.controls || [];

  // Set initial active tab to All or first domain
  useEffect(() => {
    if (!activeTab && Object.keys(controlsByDomain).length > 0) {
      setActiveTab('All');
    }
  }, [controlsByDomain, activeTab]);

  // Helper: Apply default values from profile
  const applyControlDefaults = (control, updates) => {
    if (!control.defaultValue) {
      // No default value defined - use safe fallback defaults
      control.components.forEach(comp => {
        if (comp.type === 'intensity') {
          updates[comp.name] = 0; // Intensity off
        } else if (comp.type === 'red' || comp.type === 'green' || comp.type === 'blue') {
          updates[comp.name] = 100; // White (RGB 100,100,100)
        } else if (comp.type === 'white' || comp.type === 'amber') {
          updates[comp.name] = 100; // Full white/amber
        } else {
          updates[comp.name] = 0; // Generic channels off
        }
      });
    } else {
      // Apply profile-defined default values
      const defaultVal = control.defaultValue;

      if (defaultVal.type === 'rgb') {
        control.components.forEach(comp => {
          if (comp.type === 'red') updates[comp.name] = (defaultVal.r || 0) * 100;
          else if (comp.type === 'green') updates[comp.name] = (defaultVal.g || 0) * 100;
          else if (comp.type === 'blue') updates[comp.name] = (defaultVal.b || 0) * 100;
        });
      } else if (defaultVal.type === 'rgbw') {
        control.components.forEach(comp => {
          if (comp.type === 'red') updates[comp.name] = (defaultVal.r || 0) * 100;
          else if (comp.type === 'green') updates[comp.name] = (defaultVal.g || 0) * 100;
          else if (comp.type === 'blue') updates[comp.name] = (defaultVal.b || 0) * 100;
          else if (comp.type === 'white') updates[comp.name] = (defaultVal.w || 0) * 100;
        });
      } else if (defaultVal.type === 'scalar') {
        control.components.forEach(comp => {
          updates[comp.name] = (defaultVal.v || 0) * 100;
        });
      } else if (defaultVal.type === 'xy') {
        const hasPanFine = control.components?.some(comp => comp.type === 'panFine');
        const hasTiltFine = control.components?.some(comp => comp.type === 'tiltFine');
        const panNormalized = normalizedDefaultOr(defaultVal.x, 0.5);
        const tiltNormalized = normalizedDefaultOr(defaultVal.y, 0.5);
        const panRaw = Math.round(Math.max(0, Math.min(1, panNormalized)) * 65535);
        const tiltRaw = Math.round(Math.max(0, Math.min(1, tiltNormalized)) * 65535);

        control.components.forEach(comp => {
          if (comp.type === 'pan') {
            updates[comp.name] = hasPanFine ? (((panRaw >> 8) / 255) * 100) : (panNormalized * 100);
          } else if (comp.type === 'panFine') {
            updates[comp.name] = ((panRaw & 0xff) / 255) * 100;
          } else if (comp.type === 'tilt') {
            updates[comp.name] = hasTiltFine ? (((tiltRaw >> 8) / 255) * 100) : (tiltNormalized * 100);
          } else if (comp.type === 'tiltFine') {
            updates[comp.name] = ((tiltRaw & 0xff) / 255) * 100;
          }
        });
      }
    }
  };

  const getAllFixtureChannelNames = useCallback(() => {
    const channelNames = [];
    if (profile?.controls && Array.isArray(profile.controls)) {
      profile.controls.forEach(control => {
        if (control.components && Array.isArray(control.components)) {
          control.components.forEach(comp => channelNames.push(comp.name));
        }
      });
    } else if (profile?.channels && Array.isArray(profile.channels)) {
      profile.channels.forEach(channel => channelNames.push(channel.name));
    }
    return channelNames;
  }, [profile]);

  const buildOverrideFixtureValues = useCallback((channelUpdates = {}) => {
    const snapshot = {};
    getAllFixtureChannelNames().forEach(channelName => {
      const metaValue = htpMetadata[channelName]?.displayValue;
      const directValue = fixtureState?.[channelName];
      snapshot[channelName] = metaValue ?? directValue ?? 0;
    });
    return { ...snapshot, ...channelUpdates };
  }, [getAllFixtureChannelNames, htpMetadata, fixtureState]);

  const getStrictDimmerRgbSeed = useCallback((nextIntensityValue) => {
    if (nextIntensityValue <= 0 || !Array.isArray(profile?.controls)) return null;

    const intensityControls = profile.controls.filter(c => c.controlType === 'Intensity');
    const rgbControls = profile.controls.filter(c => c.controlType === 'RGB' || c.controlType === 'RGBW');
    if (intensityControls.length !== 1 || rgbControls.length !== 1) return null;

    const rgbControl = rgbControls[0];
    const isLegacyDimmerRgbProfile = profile.controls.length === 2;
    const isStrictDimmerColor = Boolean(rgbControl.brightnessDrivenByIntensity) || isLegacyDimmerRgbProfile;
    if (!isStrictDimmerColor) return null;

    const redComp = rgbControl.components?.find(c => c.type === 'red');
    const greenComp = rgbControl.components?.find(c => c.type === 'green');
    const blueComp = rgbControl.components?.find(c => c.type === 'blue');
    if (!redComp || !greenComp || !blueComp) return null;

    const currentRed = fixtureState?.[redComp.name] ?? 0;
    const currentGreen = fixtureState?.[greenComp.name] ?? 0;
    const currentBlue = fixtureState?.[blueComp.name] ?? 0;
    const displayedRed = htpMetadata?.[redComp.name]?.displayValue ?? 0;
    const displayedGreen = htpMetadata?.[greenComp.name]?.displayValue ?? 0;
    const displayedBlue = htpMetadata?.[blueComp.name]?.displayValue ?? 0;
    if (Math.max(currentRed, currentGreen, currentBlue, displayedRed, displayedGreen, displayedBlue) > 0.01) return null;

    const dv = rgbControl.defaultValue;
    const hasRgbDefault = dv?.type === 'rgb' || dv?.type === 'rgbw';
    const isRgbDefaultBlack = hasRgbDefault && Number(dv.r ?? 0) === 0 && Number(dv.g ?? 0) === 0 && Number(dv.b ?? 0) === 0;
    const defaultRgb = (hasRgbDefault && !isRgbDefaultBlack)
      ? {
          r: (dv.r ?? 1) * 100,
          g: (dv.g ?? 1) * 100,
          b: (dv.b ?? 1) * 100
        }
      : { r: 100, g: 100, b: 100 };

    return {
      [redComp.name]: defaultRgb.r,
      [greenComp.name]: defaultRgb.g,
      [blueComp.name]: defaultRgb.b
    };
  }, [profile, fixtureState, htpMetadata]);

  const getActiveLooksForFixture = useCallback(() => {
    const activeById = {};
    Object.values(htpMetadata || {}).forEach(meta => {
      const contributors = meta?.contributors || [];
      contributors.forEach(contributor => {
        if (!contributor?.lookId) return;
        const level = state.looks?.[contributor.lookId] ?? 0;
        if (level <= 0) return;
        const existing = activeById[contributor.lookId];
        if (!existing || level > existing.level) {
          activeById[contributor.lookId] = {
            id: contributor.lookId,
            color: contributor.color || 'blue',
            level
          };
        }
      });
    });
    return Object.values(activeById);
  }, [htpMetadata, state.looks]);

  const applyFixtureChannelUpdates = useCallback((channelUpdates = {}, options = {}) => {
    if (isViewer) return;
    const updateKeys = Object.keys(channelUpdates || {});
    if (updateKeys.length === 0 && !options.fixtureHsvPayload) return;

    const activeLooksForFixture = getActiveLooksForFixture();
    const hasActiveLooks = activeLooksForFixture.length > 0;
    const isFixtureAlreadyOverridden = Boolean(state?.overriddenFixtures?.[fixtureId]?.active);
    const hasActiveCue = Boolean(activeCueForFixture);
    const isCueAlreadyOverridden = Boolean(state?.cueOverrides?.[fixtureId]?.active);

    const shouldSnapshotForLook = hasActiveLooks && !isFixtureAlreadyOverridden;
    const shouldSnapshotForCue = hasActiveCue && !isCueAlreadyOverridden;
    const fixtureValues = (shouldSnapshotForLook || shouldSnapshotForCue)
      ? buildOverrideFixtureValues(channelUpdates)
      : channelUpdates;

    if (hasActiveLooks || hasActiveCue) {
      setChannelOverrides(prev => {
        const next = { ...prev };
        updateKeys.forEach(key => {
          next[key] = true;
        });
        return next;
      });
    }

    if (hasActiveLooks) {
      setOverriddenLooks(activeLooksForFixture);
    }

    sendFixtureUpdate({
      fixtures: {
        [fixtureId]: fixtureValues
      },
      ...(options.fixtureHsvPayload ? { fixtureHsv: options.fixtureHsvPayload } : {}),
      ...(hasActiveLooks ? {
        overriddenFixtures: {
          [fixtureId]: {
            active: true,
            looks: activeLooksForFixture.map(l => ({ id: l.id, color: l.color }))
          }
        }
      } : {}),
      ...(hasActiveCue ? {
        cueOverrides: {
          [fixtureId]: {
            active: true,
            dashboardId: activeCueForFixture.dashboardId,
            cueListId: activeCueForFixture.cueListId,
            cueId: activeCueForFixture.cueId
          }
        }
      } : {})
    });
  }, [
    isViewer,
    getActiveLooksForFixture,
    state?.overriddenFixtures,
    state?.cueOverrides,
    fixtureId,
    activeCueForFixture,
    buildOverrideFixtureValues,
    sendFixtureUpdate
  ]);

  const buildAttributeClipboardPayload = useCallback(() => {
    if (!profile?.controls) return null;

    const components = [];
    const channelsByName = {};
    const channelsByNameLower = {};
    const valuesByType = {};

    profile.controls.forEach((control, controlIndex) => {
      (control.components || []).forEach((comp, componentIndex) => {
        const value = Number(
          htpMetadata?.[comp.name]?.displayValue ??
          fixtureState?.[comp.name] ??
          0
        );

        const componentEntry = {
          controlType: control.controlType || 'Generic',
          controlLabel: control.label || control.id || `Control ${controlIndex + 1}`,
          controlId: control.id || null,
          controlIndex,
          componentIndex,
          channelName: comp.name,
          componentType: comp.type || comp.name || 'generic',
          value
        };
        components.push(componentEntry);

        channelsByName[comp.name] = value;
        channelsByNameLower[(comp.name || '').toLowerCase()] = value;

        const typeKey = comp.type || '';
        if (typeKey) {
          if (!Array.isArray(valuesByType[typeKey])) valuesByType[typeKey] = [];
          valuesByType[typeKey].push(value);
        }
      });
    });

    const payload = {
      version: 1,
      copiedAt: Date.now(),
      sourceFixtureId: fixtureId,
      sourceFixtureName: fixture?.name || fixtureId,
      sourceProfileId: profile?.id || null,
      sourceProfileName: profile?.name || null,
      components,
      channelsByName,
      channelsByNameLower,
      valuesByType
    };

    const rgbControl = profile.controls.find(c => c.controlType === 'RGB' || c.controlType === 'RGBW');
    const redComp = rgbControl?.components?.find(c => c.type === 'red');
    const greenComp = rgbControl?.components?.find(c => c.type === 'green');
    const blueComp = rgbControl?.components?.find(c => c.type === 'blue');
    if (redComp && greenComp && blueComp) {
      const r = Number(channelsByName[redComp.name] ?? 0);
      const g = Number(channelsByName[greenComp.name] ?? 0);
      const b = Number(channelsByName[blueComp.name] ?? 0);
      payload.rgbHsv = rgbToHsv(r, g, b);
    }

    return payload;
  }, [profile, htpMetadata, fixtureState, fixtureId, fixture]);

  const handleCopyAttributes = useCallback(() => {
    const payload = buildAttributeClipboardPayload();
    if (!payload) {
      setCopyPasteStatus('Nothing to copy');
      return;
    }

    try {
      window.localStorage.setItem(ATTRIBUTE_CLIPBOARD_STORAGE_KEY, JSON.stringify(payload));
      setAttributeClipboard(payload);
      setCopyPasteStatus(`Copied ${payload.sourceFixtureName}`);
    } catch (err) {
      console.error('Failed to write attribute clipboard:', err);
      setCopyPasteStatus('Copy failed');
    }
  }, [buildAttributeClipboardPayload]);

  const applyAttributePaste = useCallback((clipboard) => {
    if (isViewer || !clipboard || !profile?.controls) return;

    const sourceChannels = clipboard.channelsByName || {};
    const sourceChannelsLower = clipboard.channelsByNameLower || {};
    const sourceValuesByType = clipboard.valuesByType || {};
    const typeCursor = {};
    const updates = {};

    profile.controls.forEach((control) => {
      (control.components || []).forEach((comp) => {
        let value;

        if (Object.prototype.hasOwnProperty.call(sourceChannels, comp.name)) {
          value = sourceChannels[comp.name];
        } else {
          const lowerName = (comp.name || '').toLowerCase();
          if (Object.prototype.hasOwnProperty.call(sourceChannelsLower, lowerName)) {
            value = sourceChannelsLower[lowerName];
          }
        }

        if (value === undefined && comp.type && Array.isArray(sourceValuesByType[comp.type])) {
          const idx = typeCursor[comp.type] || 0;
          if (idx < sourceValuesByType[comp.type].length) {
            value = sourceValuesByType[comp.type][idx];
            typeCursor[comp.type] = idx + 1;
          }
        }

        if (value !== undefined) {
          updates[comp.name] = Number(Math.max(0, Math.min(100, value)));
        }
      });
    });

    const updateKeys = Object.keys(updates);
    if (updateKeys.length === 0) {
      setCopyPasteStatus('No matching attributes to paste');
      return;
    }

    setManuallyAdjusted(prev => {
      const next = { ...prev };
      updateKeys.forEach(key => {
        next[key] = true;
      });
      return next;
    });

    setFrozenChannels(prev => {
      const next = { ...prev };
      updateKeys.forEach(key => {
        delete next[key];
      });
      return next;
    });

    let fixtureHsvPayload;
    const rgbControl = profile.controls.find(c => c.controlType === 'RGB' || c.controlType === 'RGBW');
    const redComp = rgbControl?.components?.find(c => c.type === 'red');
    const greenComp = rgbControl?.components?.find(c => c.type === 'green');
    const blueComp = rgbControl?.components?.find(c => c.type === 'blue');
    if (redComp && greenComp && blueComp) {
      const nextR = Number(updates[redComp.name] ?? htpMetadata?.[redComp.name]?.displayValue ?? fixtureState?.[redComp.name] ?? 0);
      const nextG = Number(updates[greenComp.name] ?? htpMetadata?.[greenComp.name]?.displayValue ?? fixtureState?.[greenComp.name] ?? 0);
      const nextB = Number(updates[blueComp.name] ?? htpMetadata?.[blueComp.name]?.displayValue ?? fixtureState?.[blueComp.name] ?? 0);
      const nextHsv = rgbToHsv(nextR, nextG, nextB);
      setFixtureHsv(fixtureId, nextHsv);
      fixtureHsvPayload = { [fixtureId]: nextHsv };
    }

    applyFixtureChannelUpdates(updates, { fixtureHsvPayload });

    setCopyPasteStatus(`Pasted to ${fixture?.name || fixtureId}`);
  }, [isViewer, profile, applyFixtureChannelUpdates, htpMetadata, fixtureState, setFixtureHsv, fixtureId, fixture]);

  const handlePasteAttributes = useCallback(() => {
    const clipboard = attributeClipboard || readAttributeClipboard();
    if (!clipboard) {
      setCopyPasteStatus('Clipboard is empty');
      return;
    }
    applyAttributePaste(clipboard);
  }, [attributeClipboard, readAttributeClipboard, applyAttributePaste]);

  const canPasteAttributes = Boolean(attributeClipboard && Array.isArray(attributeClipboard.components) && attributeClipboard.components.length > 0);

  const handleClear = () => {
    if (!profile || isViewer) return;

    const hasActiveLook = getActiveLooksForFixture().length > 0;
    const hasActiveCue = Boolean(activeCueForFixture);

    const updates = {};
    if (hasActiveLook || hasActiveCue) {
      // Allow looks/cues to take control by zeroing direct values
      if (profile.controls) {
        profile.controls.forEach(control => {
          control.components?.forEach(comp => {
            updates[comp.name] = 0;
          });
        });
      }
    } else {
      // Apply default values from profile controls
      profile.controls.forEach(control => {
        if (control.components) {
          applyControlDefaults(control, updates);
        }
      });
    }

    sendFixtureUpdate({
      fixtures: { [fixtureId]: updates },
      fixtureHsv: { [fixtureId]: { h: 0, s: 0, v: 100 } },
      overriddenFixtures: { [fixtureId]: null }, // Clear look override
      cueOverrides: { [fixtureId]: null } // Clear cue override
    });

    // Clear overrides, manual adjustments, frozen channels, and overridden looks
    setChannelOverrides({});
    setManuallyAdjusted({});
    setFrozenChannels({});
    setOverriddenLooks([]);
    setFixtureHsv(fixtureId, { h: 0, s: 0, v: 100 });
  };

  // Color map for look indicators
  const colorMap = {
    purple: '#9b4ae2',
    orange: '#e2904a',
    cyan: '#4ae2e2',
    pink: '#e24a90',
    yellow: '#e2e24a',
    blue: '#4a90e2',
    red: '#e24a4a',
    green: '#4ae24a'
  };

  // Render control based on type
  const renderControl = (control) => {
    if (control.controlType === 'RGB' || control.controlType === 'RGBW') {
      const hasIntensityControl = profile?.controls?.some(c => c.controlType === 'Intensity');
      const isLegacyDimmerRgbProfile = Boolean(
        hasIntensityControl &&
        Array.isArray(profile?.controls) &&
        profile.controls.length === 2 &&
        profile.controls.filter(c => c.controlType === 'RGB' || c.controlType === 'RGBW').length === 1
      );
      const isStrictDimmerColor = Boolean(control.brightnessDrivenByIntensity) || isLegacyDimmerRgbProfile;

      // Find RGB components
      const redComp = control.components.find(c => c.type === 'red');
      const greenComp = control.components.find(c => c.type === 'green');
      const blueComp = control.components.find(c => c.type === 'blue');
      if (!redComp || !greenComp || !blueComp) return null;

      const redMeta = htpMetadata[redComp?.name] || { contributors: [], displayValue: 0, hasManualValue: false };
      const greenMeta = htpMetadata[greenComp?.name] || { contributors: [], displayValue: 0, hasManualValue: false };
      const blueMeta = htpMetadata[blueComp?.name] || { contributors: [], displayValue: 0, hasManualValue: false };

      // Combine contributors from all three channels (deduplicate by color)
      const allContributors = [...redMeta.contributors, ...greenMeta.contributors, ...blueMeta.contributors];
      const contributorMap = {};
      allContributors.forEach(c => {
        if (!contributorMap[c.color]) {
          contributorMap[c.color] = { color: c.color, value: c.value };
        } else {
          contributorMap[c.color].value = Math.max(contributorMap[c.color].value, c.value);
        }
      });
      let uniqueContributors = Object.values(contributorMap);

      // Check if any RGB channel is overridden (use metadata for consistency)
      const hasOverrides = redMeta.overridden || greenMeta.overridden || blueMeta.overridden;

      // Check if any RGB channel has been manually adjusted (active control)
      const isActiveControl = manuallyAdjusted[redComp?.name] || manuallyAdjusted[greenComp?.name] || manuallyAdjusted[blueComp?.name];

      // If in override mode but no current contributors (looks were zeroed), use saved overriddenLooks
      if (hasOverrides && uniqueContributors.length === 0 && overriddenLooks.length > 0) {
        uniqueContributors = overriddenLooks.map(look => ({ color: look.color, value: 100 }));
      }

      const selectedColorMode = colorEditModeByControl[control.id] || 'wheel';
      const cachedHsv = hsvCache?.[fixtureId];
      const htpHsv = rgbToHsv(redMeta.displayValue || 0, greenMeta.displayValue || 0, blueMeta.displayValue || 0);
      const displayHue = cachedHsv?.h ?? htpHsv.h;
      const displaySat = cachedHsv?.s ?? htpHsv.s;
      const displayBrightness = isStrictDimmerColor ? 100 : htpHsv.v;
      const hueTrack = 'linear-gradient(to right, #ff0000 0%, #ffff00 17%, #00ff00 33%, #00ffff 50%, #0000ff 67%, #ff00ff 83%, #ff0000 100%)';
      const satStart = hsvToRgb(displayHue, 0, Math.max(displayBrightness, 1));
      const satEnd = hsvToRgb(displayHue, 100, Math.max(displayBrightness, 1));
      const satTrack = `linear-gradient(to right, rgb(${Math.round(satStart.r * 2.55)}, ${Math.round(satStart.g * 2.55)}, ${Math.round(satStart.b * 2.55)}) 0%, rgb(${Math.round(satEnd.r * 2.55)}, ${Math.round(satEnd.g * 2.55)}, ${Math.round(satEnd.b * 2.55)}) 100%)`;
      const valEnd = hsvToRgb(displayHue, displaySat, 100);
      const valTrack = `linear-gradient(to right, #000 0%, rgb(${Math.round(valEnd.r * 2.55)}, ${Math.round(valEnd.g * 2.55)}, ${Math.round(valEnd.b * 2.55)}) 100%)`;

      const applyRgbChannels = (nextRgb, hsvOverride = null) => {
        if (isViewer) return;
        const normalizedRgb = {
          r: Math.max(0, Math.min(100, nextRgb.r ?? 0)),
          g: Math.max(0, Math.min(100, nextRgb.g ?? 0)),
          b: Math.max(0, Math.min(100, nextRgb.b ?? 0))
        };

        const hsvValue = hsvOverride || rgbToHsv(normalizedRgb.r, normalizedRgb.g, normalizedRgb.b);
        setFixtureHsv(fixtureId, hsvValue);

        // Mark channels as manually adjusted
        setManuallyAdjusted(prev => ({
          ...prev,
          [redComp.name]: true,
          [greenComp.name]: true,
          [blueComp.name]: true
        }));

        // If channel was frozen, release it when user manually moves it
        setFrozenChannels(prev => {
          const updated = { ...prev };
          delete updated[redComp.name];
          delete updated[greenComp.name];
          delete updated[blueComp.name];
          return updated;
        });

        const rgbChannelUpdates = {
          [redComp.name]: normalizedRgb.r,
          [greenComp.name]: normalizedRgb.g,
          [blueComp.name]: normalizedRgb.b
        };
        applyFixtureChannelUpdates(rgbChannelUpdates, {
          fixtureHsvPayload: {
            [fixtureId]: hsvValue
          }
        });
      };

      const applyHsvChange = (h, s, v) => {
        const nextH = Math.max(0, Math.min(360, h ?? 0));
        const nextS = Math.max(0, Math.min(100, s ?? 0));
        const nextV = Math.max(0, Math.min(100, v ?? 0));
        const effectiveV = isStrictDimmerColor ? 100 : nextV;
        const hsvValue = { h: nextH, s: nextS, v: effectiveV };
        const rgb = hsvToRgb(nextH, nextS, effectiveV);
        applyRgbChannels(rgb, hsvValue);
      };

      return (
        <div key={control.id} className="control-block">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
            <h3 style={{ margin: 0 }}>{control.label}</h3>
            {/* Look indicator dots - turn grey when overriding */}
            {uniqueContributors.length > 0 && (
              <div style={{ display: 'flex', gap: '4px' }}>
                {uniqueContributors.slice(0, 3).map((contributor, idx) => (
                  <div
                    key={idx}
                    style={{
                      width: '8px',
                      height: '8px',
                      borderRadius: '50%',
                      background: hasOverrides ? '#666' : (colorMap[contributor.color] || '#4a90e2'),
                      opacity: hasOverrides ? 0.7 : (0.5 + ((contributor.value || 0) / 100) * 0.5),
                      flexShrink: 0
                    }}
                  />
                ))}
              </div>
            )}
          </div>
          <div className="color-edit-mode-switch">
            <button
              type="button"
              className={`color-edit-mode-btn ${selectedColorMode === 'wheel' ? 'active' : ''}`}
              onClick={() => updateColorEditMode(control.id, 'wheel')}
            >
              Wheel
            </button>
            <button
              type="button"
              className={`color-edit-mode-btn ${selectedColorMode === 'hsv' ? 'active' : ''}`}
              onClick={() => updateColorEditMode(control.id, 'hsv')}
            >
              HSV
            </button>
            <button
              type="button"
              className={`color-edit-mode-btn ${selectedColorMode === 'rgb' ? 'active' : ''}`}
              onClick={() => updateColorEditMode(control.id, 'rgb')}
            >
              RGB
            </button>
          </div>

          {selectedColorMode === 'wheel' && (
            <ColorWheel
              mode="hsv"
              hue={displayHue}
              sat={displaySat}
              brightness={displayBrightness}
              showBrightnessSlider={!isStrictDimmerColor}
              hasManualValue={hasOverrides || isActiveControl}
              initialHsv={cachedHsv}
              onChange={(h, s, v) => applyHsvChange(h, s, v)}
              disabled={isViewer}
              isOverridden={false}
              isFrozen={false}
              lookContributors={[]}
              lookIntensity={0}
            />
          )}

          {selectedColorMode === 'hsv' && (
            <div className="color-edit-sliders">
              <Slider
                disabled={isViewer}
                label="Hue"
                value={displayHue}
                min={0}
                max={360}
                step={1}
                unit="°"
                onChange={(val) => applyHsvChange(val, displaySat, displayBrightness)}
                color="intensity"
                lookContributors={[]}
                hasManualValue={false}
                isOverridden={false}
                isFrozen={false}
                lookIntensity={0}
                customTrackGradient={hueTrack}
              />
              <Slider
                disabled={isViewer}
                label="Saturation"
                value={displaySat}
                min={0}
                max={100}
                step={1}
                unit="%"
                onChange={(val) => applyHsvChange(displayHue, val, displayBrightness)}
                color="intensity"
                lookContributors={[]}
                hasManualValue={false}
                isOverridden={false}
                isFrozen={false}
                lookIntensity={0}
                customTrackGradient={satTrack}
              />
              {!isStrictDimmerColor && (
                <Slider
                  disabled={isViewer}
                  label="Brightness"
                  value={displayBrightness}
                  min={0}
                  max={100}
                  step={1}
                  unit="%"
                  onChange={(val) => applyHsvChange(displayHue, displaySat, val)}
                  color="intensity"
                  lookContributors={[]}
                  hasManualValue={false}
                  isOverridden={false}
                  isFrozen={false}
                  lookIntensity={0}
                  customTrackGradient={valTrack}
                />
              )}
              {isStrictDimmerColor && (
                <div className="color-edit-note">Brightness is controlled by Dimmer.</div>
              )}
            </div>
          )}

          {selectedColorMode === 'rgb' && (
            <div className="color-edit-sliders">
              <Slider
                disabled={isViewer}
                label="Red"
                value={redMeta.displayValue || 0}
                min={0}
                max={100}
                step={1}
                unit="%"
                onChange={(val) => {
                  applyRgbChannels({
                    r: val,
                    g: greenMeta.displayValue || 0,
                    b: blueMeta.displayValue || 0
                  });
                }}
                color="red"
                lookContributors={[]}
                hasManualValue={false}
                isOverridden={false}
                isFrozen={false}
                lookIntensity={0}
              />
              <Slider
                disabled={isViewer}
                label="Green"
                value={greenMeta.displayValue || 0}
                min={0}
                max={100}
                step={1}
                unit="%"
                onChange={(val) => {
                  applyRgbChannels({
                    r: redMeta.displayValue || 0,
                    g: val,
                    b: blueMeta.displayValue || 0
                  });
                }}
                color="green"
                lookContributors={[]}
                hasManualValue={false}
                isOverridden={false}
                isFrozen={false}
                lookIntensity={0}
              />
              <Slider
                disabled={isViewer}
                label="Blue"
                value={blueMeta.displayValue || 0}
                min={0}
                max={100}
                step={1}
                unit="%"
                onChange={(val) => {
                  applyRgbChannels({
                    r: redMeta.displayValue || 0,
                    g: greenMeta.displayValue || 0,
                    b: val
                  });
                }}
                color="blue"
                lookContributors={[]}
                hasManualValue={false}
                isOverridden={false}
                isFrozen={false}
                lookIntensity={0}
              />
            </div>
          )}
        </div>
      );
    } else if (control.controlType === 'PanTilt' || control.controlType === 'PanTilt16') {
      const is16Bit = control.controlType === 'PanTilt16';
      const axisMax = is16Bit ? 65535 : 255;
      const panComp = control.components.find(c => c.type === 'pan');
      const tiltComp = control.components.find(c => c.type === 'tilt');
      const panFineComp = control.components.find(c => c.type === 'panFine');
      const tiltFineComp = control.components.find(c => c.type === 'tiltFine');
      if (!panComp || !tiltComp) return null;

      const panMeta = htpMetadata[panComp.name] || { displayValue: 0 };
      const tiltMeta = htpMetadata[tiltComp.name] || { displayValue: 0 };
      const panFineMeta = panFineComp ? (htpMetadata[panFineComp.name] || { displayValue: 0 }) : { displayValue: 0 };
      const tiltFineMeta = tiltFineComp ? (htpMetadata[tiltFineComp.name] || { displayValue: 0 }) : { displayValue: 0 };

      const percentToByte = (value) => {
        const normalized = Math.max(0, Math.min(100, value || 0)) / 100;
        return Math.round(normalized * 255);
      };

      const byteToPercent = (value) => (Math.max(0, Math.min(255, value)) / 255) * 100;
      const clamp01 = (value) => Math.max(0, Math.min(1, value));

      const panNormalized = (() => {
        if (!is16Bit) return clamp01((panMeta.displayValue || 0) / 100);
        const coarse = percentToByte(panMeta.displayValue || 0);
        const fine = percentToByte(panFineMeta.displayValue || 0);
        return ((coarse << 8) | fine) / 65535;
      })();

      const tiltNormalized = (() => {
        if (!is16Bit) return clamp01((tiltMeta.displayValue || 0) / 100);
        const coarse = percentToByte(tiltMeta.displayValue || 0);
        const fine = percentToByte(tiltFineMeta.displayValue || 0);
        return ((coarse << 8) | fine) / 65535;
      })();

      const panAxisValue = Math.round(panNormalized * axisMax);
      const tiltAxisValue = Math.round(tiltNormalized * axisMax);
      const touchedChannels = [
        panComp.name,
        ...(panFineComp ? [panFineComp.name] : []),
        tiltComp.name,
        ...(tiltFineComp ? [tiltFineComp.name] : [])
      ];

      const buildPanTiltUpdates = (nextPanNormalized, nextTiltNormalized) => {
        const panNorm = clamp01(nextPanNormalized);
        const tiltNorm = clamp01(nextTiltNormalized);
        const updates = {};

        if (is16Bit) {
          const panRaw = Math.round(panNorm * 65535);
          const tiltRaw = Math.round(tiltNorm * 65535);
          updates[panComp.name] = byteToPercent((panRaw >> 8) & 0xff);
          updates[tiltComp.name] = byteToPercent((tiltRaw >> 8) & 0xff);
          if (panFineComp) updates[panFineComp.name] = byteToPercent(panRaw & 0xff);
          if (tiltFineComp) updates[tiltFineComp.name] = byteToPercent(tiltRaw & 0xff);
        } else {
          updates[panComp.name] = panNorm * 100;
          updates[tiltComp.name] = tiltNorm * 100;
        }

        return updates;
      };

      const applyPanTilt = (nextPanNormalized, nextTiltNormalized) => {
        if (isViewer) return;
        const channelUpdates = buildPanTiltUpdates(nextPanNormalized, nextTiltNormalized);

        setManuallyAdjusted(prev => {
          const updated = { ...prev };
          touchedChannels.forEach(channelName => {
            updated[channelName] = true;
          });
          return updated;
        });

        setFrozenChannels(prev => {
          const updated = { ...prev };
          let changed = false;
          touchedChannels.forEach(channelName => {
            if (updated[channelName] !== undefined) {
              delete updated[channelName];
              changed = true;
            }
          });
          return changed ? updated : prev;
        });

        applyFixtureChannelUpdates(channelUpdates);
      };

      const handlePanSliderChange = (value) => {
        applyPanTilt(Math.max(0, Math.min(axisMax, value)) / axisMax, tiltNormalized);
      };

      const handleTiltSliderChange = (value) => {
        applyPanTilt(panNormalized, Math.max(0, Math.min(axisMax, value)) / axisMax);
      };

      const handlePadPointerDown = (event) => {
        if (isViewer) return;
        event.preventDefault();
        const element = event.currentTarget;

        const applyFromPointer = (pointerEvent) => {
          const rect = element.getBoundingClientRect();
          const pan = clamp01((pointerEvent.clientX - rect.left) / rect.width);
          const tilt = clamp01(1 - ((pointerEvent.clientY - rect.top) / rect.height));
          applyPanTilt(pan, tilt);
        };

        applyFromPointer(event);
        if (element.setPointerCapture) {
          element.setPointerCapture(event.pointerId);
        }

        const handleMove = (moveEvent) => applyFromPointer(moveEvent);
        const handleEnd = (endEvent) => {
          element.removeEventListener('pointermove', handleMove);
          element.removeEventListener('pointerup', handleEnd);
          element.removeEventListener('pointercancel', handleEnd);
          if (element.releasePointerCapture) {
            try {
              element.releasePointerCapture(endEvent.pointerId);
            } catch (err) {
              // no-op
            }
          }
        };

        element.addEventListener('pointermove', handleMove);
        element.addEventListener('pointerup', handleEnd);
        element.addEventListener('pointercancel', handleEnd);
      };

      return (
        <div key={control.id} className="control-block pan-tilt-control-block">
          <h3>{control.label}</h3>
          <div className="pan-tilt-stage">
            <div className="pan-tilt-readout">
              <span>X: {panAxisValue}</span>
              <span>Y: {tiltAxisValue}</span>
              <span className="pan-tilt-depth">{is16Bit ? '16-bit' : '8-bit'}</span>
            </div>

            <div className="pan-tilt-top-slider-wrap">
              <label htmlFor={`${control.id}-pan-slider`}>Pan</label>
              <input
                id={`${control.id}-pan-slider`}
                type="range"
                min={0}
                max={axisMax}
                step={1}
                value={panAxisValue}
                className="pan-tilt-slider pan-tilt-slider-x"
                disabled={isViewer}
                onChange={(e) => handlePanSliderChange(parseInt(e.target.value, 10) || 0)}
              />
            </div>

            <div className="pan-tilt-main-row">
              <div
                className="pan-tilt-pad"
                onPointerDown={handlePadPointerDown}
                aria-disabled={isViewer || undefined}
                style={isViewer ? { opacity: 0.5, cursor: 'not-allowed' } : undefined}
              >
                <div className="pan-tilt-pad-grid" />
                <div
                  className="pan-tilt-pad-handle"
                  style={{
                    left: `${panNormalized * 100}%`,
                    top: `${(1 - tiltNormalized) * 100}%`
                  }}
                />
              </div>

              <div className="pan-tilt-side-slider-wrap">
                <label htmlFor={`${control.id}-tilt-slider`}>Tilt</label>
                <input
                  id={`${control.id}-tilt-slider`}
                  type="range"
                  min={0}
                  max={axisMax}
                  step={1}
                  value={tiltAxisValue}
                  className="pan-tilt-slider pan-tilt-slider-y"
                  disabled={isViewer}
                  onChange={(e) => handleTiltSliderChange(parseInt(e.target.value, 10) || 0)}
                />
              </div>
            </div>
          </div>
        </div>
      );
    } else if (control.controlType === 'Intensity' || control.controlType === 'Generic') {
      // Single slider
      const comp = control.components[0];
      const meta = htpMetadata[comp?.name] || { contributors: [], displayValue: 0, hasManualValue: false };

      return (
        <div key={control.id} className="control-block">
          <h3>{control.label}</h3>
          <Slider
            disabled={isViewer}
            value={meta.displayValue}
            onChange={(val) => {
              // Mark channel as manually adjusted
              setManuallyAdjusted(prev => ({
                ...prev,
                [comp.name]: true
              }));

              // If channel was frozen, release it when user manually moves it
              setFrozenChannels(prev => {
                if (prev[comp.name] !== undefined) {
                  const updated = { ...prev };
                  delete updated[comp.name];
                  return updated;
                }
                return prev;
              });

              const hasActiveLooks = getActiveLooksForFixture().length > 0;
              const seededRgbChannels = (!hasActiveLooks && control.controlType === 'Intensity')
                ? (getStrictDimmerRgbSeed(val) || {})
                : {};
              applyFixtureChannelUpdates({ [comp.name]: val, ...seededRgbChannels });
            }}
            label=""
            ariaLabel={control.label || comp?.name || 'Level'}
            color="intensity"
            lookContributors={[]} // No colored outline from looks
            hasManualValue={false} // No manual value indicator on controls
            isOverridden={false} // No grey outline on controls
            isFrozen={false} // No frozen outline on controls
            lookIntensity={0} // No look intensity indicator
          />
        </div>
      );
    } else if (control.controlType === 'CCT' || control.controlType === 'Tint') {
      // Single slider (0-255 display, stored as 0-100)
      const comp = control.components[0];
      const meta = htpMetadata[comp?.name] || { contributors: [], displayValue: 0, hasManualValue: false };
      const displayValue = Math.round((meta.displayValue || 0) * 2.55);
      const trackGradient = control.controlType === 'CCT'
        ? 'linear-gradient(to right, #ffb36a 0%, #b9dfff 100%)'
        : 'linear-gradient(to right, #ff7ab6 0%, #7dffb2 100%)';

      return (
        <div key={control.id} className="control-block">
          <h3>{control.label}</h3>
          <Slider
            disabled={isViewer}
            value={displayValue}
            min={0}
            max={255}
            step={1}
            unit=""
            onChange={(val) => {
              const scaledValue = Math.max(0, Math.min(255, val)) / 2.55;
              // Mark channel as manually adjusted
              setManuallyAdjusted(prev => ({
                ...prev,
                [comp.name]: true
              }));

              // If channel was frozen, release it when user manually moves it
              setFrozenChannels(prev => {
                if (prev[comp.name] !== undefined) {
                  const updated = { ...prev };
                  delete updated[comp.name];
                  return updated;
                }
                return prev;
              });

              applyFixtureChannelUpdates({ [comp.name]: scaledValue });
            }}
            label=""
            ariaLabel={control.label || comp?.name || 'Level'}
            color="intensity"
            lookContributors={[]}
            hasManualValue={false}
            isOverridden={false}
            isFrozen={false}
            lookIntensity={0}
            customTrackGradient={trackGradient}
          />
        </div>
      );
    } else if (control.controlType === 'Zoom') {
      // Single slider (0-255 display, stored as 0-100)
      const comp = control.components[0];
      const meta = htpMetadata[comp?.name] || { contributors: [], displayValue: 0, hasManualValue: false };
      const displayValue = Math.round((meta.displayValue || 0) * 2.55);

      return (
        <div key={control.id} className="control-block">
          <h3>{control.label}</h3>
          <Slider
            disabled={isViewer}
            value={displayValue}
            min={0}
            max={255}
            step={1}
            unit=""
            onChange={(val) => {
              const scaledValue = Math.max(0, Math.min(255, val)) / 2.55;
              // Mark channel as manually adjusted
              setManuallyAdjusted(prev => ({
                ...prev,
                [comp.name]: true
              }));

              // If channel was frozen, release it when user manually moves it
              setFrozenChannels(prev => {
                if (prev[comp.name] !== undefined) {
                  const updated = { ...prev };
                  delete updated[comp.name];
                  return updated;
                }
                return prev;
              });

              applyFixtureChannelUpdates({ [comp.name]: scaledValue });
            }}
            label=""
            ariaLabel={control.label || comp?.name || 'Level'}
            lookContributors={[]} // No colored outline from looks
            hasManualValue={false} // No manual value indicator on controls
            isOverridden={false} // No grey outline on controls
            isFrozen={false} // No frozen outline on controls
            lookIntensity={0} // No look intensity indicator
          />
        </div>
      );
    } else {
      // Generic fallback - render all components as sliders
      return (
        <div key={control.id} className="control-block">
          <h3>{control.label}</h3>
          {control.components.map((comp, idx) => {
            const meta = htpMetadata[comp.name] || { contributors: [], displayValue: 0, hasManualValue: false };
            return (
              <Slider
                disabled={isViewer}
                key={idx}
                value={meta.displayValue}
                onChange={(val) => {
                  // Mark channel as manually adjusted
                  setManuallyAdjusted(prev => ({
                    ...prev,
                    [comp.name]: true
                  }));

                  // If channel was frozen, release it when user manually moves it
                  setFrozenChannels(prev => {
                    if (prev[comp.name] !== undefined) {
                      const updated = { ...prev };
                      delete updated[comp.name];
                      return updated;
                    }
                    return prev;
                  });

                  applyFixtureChannelUpdates({ [comp.name]: val });
                }}
                label={comp.name}
                lookContributors={[]} // No colored outline from looks
                hasManualValue={false} // No manual value indicator on controls
                isOverridden={false} // No grey outline on controls
                isFrozen={false} // No frozen outline on controls
                lookIntensity={0} // No look intensity indicator
              />
            );
          })}
        </div>
      );
    }
  };

  // Show loading state while waiting for config
  if (!config) {
    return (
      <div className="fixture-detail">
        <div className="fixture-detail-header">
          <button className="back-button" onClick={() => navigate(-1)}>
            ← Back
          </button>
          <h1>{configError ? 'Could not load fixture' : 'Loading...'}</h1>
        </div>
        {configError && (
          <div role="alert" style={{ padding: '16px', color: '#ffbfbf' }}>
            <p style={{ margin: '0 0 12px 0' }}>Failed to load the configuration: {configError}</p>
            <button className="copy-button" onClick={() => { setConfigError(''); fetchConfig(); }}>
              Retry
            </button>
          </div>
        )}
      </div>
    );
  }

  // If config loaded but fixture not found, we'll redirect (handled by useEffect above)
  if (!fixture || !profile) {
    return (
      <div className="fixture-detail">
        <div className="fixture-detail-header">
          <button className="back-button" onClick={() => navigate(-1)}>
            ← Back
          </button>
          <h1>Fixture not found</h1>
        </div>
      </div>
    );
  }

  return (
    <div className="fixture-detail">
      {/* Header */}
      <div className="fixture-detail-header">
        <button className="back-button" onClick={() => navigate(-1)}>
          ← Back
        </button>
        <h1>{fixture.name || fixture.id}</h1>
        <div className="fixture-detail-actions">
          <button
            className={`link-toggle-button ${isProfileLinked ? 'active' : ''}`}
            onClick={toggleProfileLink}
            disabled={isViewer}
            title={isProfileLinked
              ? `↯ Linked to ${linkedFixtureIds.length + 1} fixtures with this profile`
              : '↯ Link fixtures with this profile'}
          >
            <span className="link-toggle-icon">↯</span>
          </button>
          <button className="copy-button" onClick={handleCopyAttributes} title="Copy attributes from this fixture">
            Copy
          </button>
          <button
            className="paste-button"
            onClick={handlePasteAttributes}
            disabled={isViewer || !canPasteAttributes}
            title={canPasteAttributes
              ? `Paste attributes from ${attributeClipboard?.sourceFixtureName || 'clipboard'}`
              : 'No copied attributes available'}
          >
            Paste
          </button>
          <button className="clear-button" onClick={handleClear} disabled={isViewer}>
            Clear
          </button>
        </div>
      </div>
      {copyPasteStatus && (
        <div className="fixture-copy-paste-status">{copyPasteStatus}</div>
      )}
      {isViewer && (
        <div
          role="status"
          style={{ padding: '6px 16px', fontSize: '13px', color: '#9fb5cf' }}
        >
          View only - you do not have permission to control this fixture.
        </div>
      )}

      {/* Tabs */}
      <div className="fixture-detail-tabs">
        <button
          key="All"
          className={`tab ${activeTab === 'All' ? 'active' : ''}`}
          onClick={() => setActiveTab('All')}
        >
          All
        </button>
        {Object.keys(controlsByDomain).map(domain => (
          <button
            key={domain}
            className={`tab ${activeTab === domain ? 'active' : ''}`}
            onClick={() => setActiveTab(domain)}
          >
            {domain}
          </button>
        ))}
      </div>

      {/* Tab Content */}
      <div className="fixture-detail-content">
        {activeTab === 'All'
          ? allControls.map(control => renderControl(control))
          : controlsByDomain[activeTab]?.map(control => renderControl(control))}
      </div>
    </div>
  );
}

export default FixtureDetail;
