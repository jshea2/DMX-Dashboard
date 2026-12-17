import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useWebSocketContext } from '../contexts/WebSocketContext';
import ConnectedUsers from '../components/ConnectedUsers';
import { QRCodeCanvas } from 'qrcode.react';
import { apiFetch } from '../utils/api';

const TABS = [
  { id: 'showlayout', label: 'Dashboard' },
  { id: 'users', label: 'Users and Access' },
  { id: 'network', label: 'Networking / IO' },
  { id: 'profiles', label: 'Fixture Profiles' },
  { id: 'patching', label: 'Patch' },
  { id: 'cuelist', label: 'Cue List' },
  { id: 'export', label: 'Export / Import' },
];

const PATCH_VIEWER_POLL_MS = 250; // ~4 Hz

// ===== Pure helpers (no component state) =====

const uuidv4 = () => {
  // crypto.randomUUID only exists in secure contexts (https / localhost)
  if (typeof window !== 'undefined' && window.crypto && typeof window.crypto.randomUUID === 'function') {
    return window.crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
    const r = Math.random() * 16 | 0;
    const v = c === 'x' ? r : ((r & 0x3) | 0x8);
    return v.toString(16);
  });
};

const clampInt = (value, min, max) => Math.min(max, Math.max(min, value));

// Clients are managed by the server through their own endpoints and are not part of
// what "Save" writes, so they are excluded from the unsaved-changes comparison.
const serializeConfigForCompare = (cfg) => JSON.stringify({ ...cfg, clients: undefined });

const getProfileChannelCount = (profile) => {
  if (!profile) return 1;
  if (profile.controls && Array.isArray(profile.controls)) {
    return profile.controls.reduce((sum, control) => {
      const count = Array.isArray(control?.components) ? control.components.length : 0;
      return sum + count;
    }, 0);
  }
  return profile.channels?.length || 1;
};

const getProfileChannelName = (profile, channelOffset) => {
  if (!profile) return '';
  if (profile.controls && Array.isArray(profile.controls)) {
    for (const control of profile.controls) {
      if (!control || !Array.isArray(control.components)) continue;
      const comp = control.components.find(component => component.offset === channelOffset);
      if (comp) return comp.name || '';
    }
    return '';
  }
  return profile.channels?.[channelOffset]?.name || '';
};

// True for profiles with an RGB / RGBW control block (or legacy red+green+blue channels)
const profileHasRgb = (profile) => {
  if (!profile) return false;
  if (Array.isArray(profile.controls)) {
    const componentKinds = new Set();
    for (const control of profile.controls) {
      if (!control) continue;
      if (control.controlType === 'RGB' || control.controlType === 'RGBW') return true;
      (control.components || []).forEach(comp => {
        if (!comp) return;
        componentKinds.add(comp.type);
        componentKinds.add(comp.name);
      });
    }
    if (componentKinds.has('red') && componentKinds.has('green') && componentKinds.has('blue')) return true;
  }
  if (Array.isArray(profile.channels)) {
    return ['red', 'green', 'blue'].every(name => profile.channels.some(ch => ch?.name === name));
  }
  return false;
};

// Component offsets are absolute within the profile and follow control order.
// Returns new control objects with offsets renumbered 0..n-1.
const resequenceControlOffsets = (controls) => {
  let runningOffset = 0;
  return (controls || []).map(control => {
    if (!control) return control;
    return {
      ...control,
      components: (control.components || []).map(comp => ({ ...comp, offset: runningOffset++ }))
    };
  });
};

// Mirrors server/dmxEngine.js getUniverseKey (keys of GET /api/dmx-output)
const getFixtureUniverseKey = (fixture, protocol) => {
  if (protocol === 'artnet') {
    return `artnet_${fixture.artnetNet || 0}_${fixture.artnetSubnet || 0}_${fixture.artnetUniverse || 0}`;
  }
  return String(fixture.universe);
};

const formatUniverseKey = (key) => {
  const match = /^artnet_(\d+)_(\d+)_(\d+)$/.exec(String(key));
  if (match) return `Net ${match[1]} / Sub ${match[2]} / Univ ${match[3]}`;
  return `Universe ${key}`;
};

// occupied[1..512] === true where a fixture in the given universe already sits
const buildOccupiedChannels = (fixtures, profiles, protocol, universeKey) => {
  const occupied = new Array(513).fill(false);
  (fixtures || []).forEach(f => {
    if (getFixtureUniverseKey(f, protocol) !== universeKey) return;
    const count = getProfileChannelCount(profiles?.find(p => p.id === f.profileId));
    const start = Number(f.startAddress);
    if (!Number.isFinite(start)) return;
    for (let ch = Math.max(1, start); ch < start + count && ch <= 512; ch++) {
      occupied[ch] = true;
    }
  });
  return occupied;
};

// First start address with `count` free channels inside 1..512, searching from `from`
// and then wrapping to the beginning. Returns null when no gap is big enough.
const findFreeAddress = (occupied, count, from = 1) => {
  const size = Math.max(1, count);
  const lastStart = 512 - size + 1;
  if (lastStart < 1) return null;
  const fits = (start) => {
    for (let ch = start; ch < start + size; ch++) {
      if (occupied[ch]) return false;
    }
    return true;
  };
  const begin = clampInt(from, 1, lastStart + 1);
  for (let start = begin; start <= lastStart; start++) {
    if (fits(start)) return start;
  }
  for (let start = 1; start < begin && start <= lastStart; start++) {
    if (fits(start)) return start;
  }
  return null;
};

const markOccupied = (occupied, start, count) => {
  for (let ch = Math.max(1, start); ch < start + count && ch <= 512; ch++) {
    occupied[ch] = true;
  }
};

// navigator.clipboard is undefined on plain-http LAN origins, so fall back to execCommand
const copyTextToClipboard = async (text) => {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (err) {
    // fall through to the legacy path
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-1000px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch (err) {
    return false;
  }
};

// Keyboard / screen-reader support for the collapse arrows without changing their look
const collapseToggleProps = (expanded, onToggle, label) => ({
  role: 'button',
  tabIndex: 0,
  'aria-expanded': expanded,
  'aria-label': label,
  onClick: onToggle,
  onKeyDown: (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onToggle();
    }
  }
});

// ===== Small local components =====

// Number input that keeps a string draft while typing: the field can be cleared and
// retyped without jumping, never commits NaN, and clamps to [min, max] on blur.
const NumberField = ({ value, min, max, onCommit, ...rest }) => {
  const [draft, setDraft] = useState(null);
  const parse = (text) => {
    const parsed = parseInt(text, 10);
    return Number.isFinite(parsed) ? parsed : null;
  };

  return (
    <input
      type="number"
      min={min}
      max={max}
      {...rest}
      value={draft !== null ? draft : (value ?? '')}
      onChange={(e) => {
        const text = e.target.value;
        setDraft(text);
        const parsed = parse(text);
        if (parsed !== null && parsed >= min && parsed <= max && parsed !== value) {
          onCommit(parsed);
        }
      }}
      onBlur={() => {
        if (draft !== null) {
          const parsed = parse(draft);
          // Unparseable input keeps the previous value
          if (parsed !== null) {
            const clamped = clampInt(parsed, min, max);
            if (clamped !== value) onCommit(clamped);
          }
        }
        setDraft(null);
      }}
    />
  );
};

// Nickname input with a local draft; commits on blur / Enter instead of every keystroke.
const ClientNicknameInput = ({ nickname, onCommit, onFocus, onBlur, ...rest }) => {
  const [draft, setDraft] = useState(null);
  const focusedRef = useRef(false);

  const commit = () => {
    if (draft === null) return;
    if (draft === (nickname || '')) {
      setDraft(null);
      return;
    }
    const sent = draft;
    // Keep showing the typed text until the server copy has been refreshed
    Promise.resolve(onCommit(sent)).finally(() => {
      setDraft(current => (current === sent && !focusedRef.current ? null : current));
    });
  };

  return (
    <input
      type="text"
      {...rest}
      value={draft !== null ? draft : (nickname || '')}
      onChange={(e) => setDraft(e.target.value)}
      onFocus={(e) => {
        focusedRef.current = true;
        if (onFocus) onFocus(e);
      }}
      onBlur={(e) => {
        focusedRef.current = false;
        commit();
        if (onBlur) onBlur(e);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.target.blur();
        } else if (e.key === 'Escape') {
          setDraft(null);
        }
      }}
    />
  );
};

const getFixtureColor = (fixtureId) => {
  const hash = String(fixtureId).split('').reduce((a, c) => a + c.charCodeAt(0), 0);
  return `hsl(${hash % 360}, 50%, 35%)`;
};

// Patch viewer grid. Owns its own DMX polling so live values do not re-render the whole
// settings page; only polls while it is on screen and the document is visible.
const PatchViewer = React.memo(({ fixtures, fixtureProfiles, protocol, onMoveFixture }) => {
  const [selectedKey, setSelectedKey] = useState(null);
  const [dmxData, setDmxData] = useState({});
  const [inView, setInView] = useState(true);
  const containerRef = useRef(null);
  const lastPayloadRef = useRef(null);

  const universeOptions = React.useMemo(() => {
    const keys = new Set((fixtures || []).map(f => getFixtureUniverseKey(f, protocol)));
    if (protocol === 'artnet') {
      if (keys.size === 0) keys.add('artnet_0_0_0');
      return [...keys].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    }
    // Always show universes 1-10, plus any that have fixtures
    for (let u = 1; u <= 10; u++) keys.add(String(u));
    return [...keys].filter(k => Number.isFinite(Number(k))).sort((a, b) => Number(a) - Number(b));
  }, [fixtures, protocol]);

  // Keep the user's choice while it is valid; otherwise follow the first fixture's universe
  let universeKey = selectedKey;
  if (universeKey === null || !universeOptions.includes(universeKey)) {
    const firstKey = fixtures?.[0] ? getFixtureUniverseKey(fixtures[0], protocol) : null;
    universeKey = firstKey && universeOptions.includes(firstKey) ? firstKey : universeOptions[0];
  }

  // channel -> fixtures occupying it, computed once per patch change instead of per cell
  const { cells, fixturesInUniverse } = React.useMemo(() => {
    const cellMap = new Array(513).fill(null);
    const inUniverse = [];
    (fixtures || []).forEach(fixture => {
      if (getFixtureUniverseKey(fixture, protocol) !== universeKey) return;
      const profile = fixtureProfiles?.find(p => p.id === fixture.profileId);
      const channelCount = getProfileChannelCount(profile);
      const entry = { fixture, profile, channelCount };
      inUniverse.push(entry);
      const start = Number(fixture.startAddress);
      if (!Number.isFinite(start)) return;
      for (let ch = Math.max(1, start); ch < start + channelCount && ch <= 512; ch++) {
        if (!cellMap[ch]) cellMap[ch] = [];
        cellMap[ch].push(entry);
      }
    });
    return { cells: cellMap, fixturesInUniverse: inUniverse };
  }, [fixtures, fixtureProfiles, protocol, universeKey]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver(entries => {
      if (entries.length > 0) setInView(entries[entries.length - 1].isIntersecting);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!inView) return undefined;
    let cancelled = false;
    let inFlight = false;

    const poll = () => {
      if (document.visibilityState === 'hidden' || inFlight) return;
      inFlight = true;
      apiFetch('/api/dmx-output')
        .then(res => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.text();
        })
        .then(text => {
          // Skip the state update (and re-render) when the output did not change
          if (cancelled || text === lastPayloadRef.current) return;
          const parsed = JSON.parse(text);
          lastPayloadRef.current = text;
          setDmxData(parsed && typeof parsed === 'object' ? parsed : {});
        })
        .catch(err => console.error('Failed to fetch DMX output:', err))
        .finally(() => { inFlight = false; });
    };

    poll();
    const interval = setInterval(poll, PATCH_VIEWER_POLL_MS);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') poll();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      cancelled = true;
      clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [inView]);

  const universeData = dmxData[universeKey] || [];

  return (
    <div ref={containerRef} style={{ marginTop: '24px', borderTop: '1px solid #333', paddingTop: '16px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
        <h4 style={{ margin: 0 }}>Patch Viewer</h4>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <label style={{ fontSize: '12px', color: '#888' }}>Universe:</label>
          <select
            value={universeKey}
            onChange={(e) => setSelectedKey(e.target.value)}
            style={{ padding: '4px 8px', fontSize: '12px' }}
          >
            {universeOptions.map(key => (
              <option key={key} value={key}>{formatUniverseKey(key)}</option>
            ))}
          </select>
        </div>
      </div>

      {/* 512 channel grid - 16 columns x 32 rows */}
      <div className="patch-viewer-grid" style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(16, 1fr)',
        gap: '3px',
        background: '#222',
        padding: '4px',
        borderRadius: '6px',
        fontSize: '11px'
      }}>
        {Array.from({ length: 512 }, (_, i) => {
          const channel = i + 1;
          const entriesAtChannel = cells[channel] || [];
          const hasOverlap = entriesAtChannel.length > 1;
          const entry = entriesAtChannel[0] || null;
          const fixture = entry ? entry.fixture : null;
          const channelCount = entry ? entry.channelCount : 0;
          const channelName = fixture ? getProfileChannelName(entry.profile, channel - fixture.startAddress) : '';

          // Get DMX value for this channel
          const dmxValue = universeData[channel - 1] || 0;

          // Determine border for fixture grouping
          const isFirstChannel = fixture && channel === fixture.startAddress;
          const isLastChannel = fixture && channel === fixture.startAddress + channelCount - 1;

          const borderStyle = {};
          if (fixture && !hasOverlap) {
            if (isFirstChannel) borderStyle.borderLeft = '2px solid rgba(255,255,255,0.8)';
            if (isLastChannel) borderStyle.borderRight = '2px solid rgba(255,255,255,0.8)';
            // Top border for first row of fixture (16 columns)
            if (channel <= fixture.startAddress + 15 && channel >= fixture.startAddress) {
              borderStyle.borderTop = '2px solid rgba(255,255,255,0.8)';
            }
            // Bottom border for last row of fixture (16 columns)
            const lastRowStart = fixture.startAddress + channelCount - ((channelCount - 1) % 16) - 1;
            if (channel >= fixture.startAddress + channelCount - 16 || channel > lastRowStart) {
              borderStyle.borderBottom = '2px solid rgba(255,255,255,0.8)';
            }
          }

          // Calculate intensity overlay for DMX value
          const intensityOpacity = dmxValue / 255 * 0.6;

          return (
            <div
              key={channel}
              style={{
                background: hasOverlap ? '#b86800' : (fixture ? getFixtureColor(fixture.id) : '#1a1a2e'),
                padding: '4px 2px',
                textAlign: 'center',
                color: fixture ? '#fff' : '#555',
                cursor: fixture ? 'grab' : 'default',
                minHeight: '48px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                position: 'relative',
                borderRadius: '3px',
                ...borderStyle
              }}
              title={fixture ? `${fixture.name}\n${channelName} (Ch ${channel})\nValue: ${dmxValue}\nDrag to move` : `Ch ${channel} - Value: ${dmxValue}`}
              draggable={!!fixture}
              onDragStart={(e) => {
                if (fixture) {
                  e.dataTransfer.setData('fixtureId', fixture.id);
                  e.dataTransfer.effectAllowed = 'move';
                }
              }}
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
              }}
              onDrop={(e) => {
                e.preventDefault();
                const fixtureId = e.dataTransfer.getData('fixtureId');
                if (fixtureId) onMoveFixture(fixtureId, channel);
              }}
            >
              {/* DMX value intensity overlay */}
              <div style={{
                position: 'absolute',
                inset: 0,
                background: `rgba(74, 226, 74, ${intensityOpacity})`,
                pointerEvents: 'none'
              }} />
              <span style={{ fontSize: '9px', opacity: 0.7, position: 'relative', zIndex: 1 }}>{channel}</span>
              <span style={{ fontSize: '11px', fontWeight: dmxValue > 0 ? 'bold' : 'normal', position: 'relative', zIndex: 1 }}>{dmxValue}</span>
            </div>
          );
        })}
      </div>

      {/* Legend */}
      <div style={{ marginTop: '12px', display: 'flex', gap: '16px', flexWrap: 'wrap', fontSize: '12px' }}>
        {fixturesInUniverse.map(({ fixture, channelCount }) => (
          <div key={fixture.id} style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <div style={{ width: '12px', height: '12px', background: getFixtureColor(fixture.id), borderRadius: '2px', border: '1px solid rgba(255,255,255,0.5)' }} />
            <span>{fixture.name} ({fixture.startAddress}-{fixture.startAddress + channelCount - 1})</span>
          </div>
        ))}
        {fixturesInUniverse.length === 0 && (
          <span style={{ color: '#666', fontStyle: 'italic' }}>No fixtures patched in this universe</span>
        )}
        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
          <div style={{ width: '12px', height: '12px', background: '#b86800', borderRadius: '2px' }} />
          <span style={{ color: '#b86800' }}>Overlap</span>
        </div>
      </div>
    </div>
  );
});

const SettingsPage = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { activeClients, role, isEditorAnywhere, dashboardAccess, configVersion, connected, shortId: ownShortId } = useWebSocketContext();
  const [config, setConfig] = useState(null);
  const [originalConfig, setOriginalConfig] = useState(null);  // Track original for comparison
  const [saved, setSaved] = useState(false);
  const [errorMessage, setErrorMessage] = useState(null);
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [copyStatus, setCopyStatus] = useState(null);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [showUnsavedModal, setShowUnsavedModal] = useState(false);
  const [pendingNavigation, setPendingNavigation] = useState(null);
  const [networkInterfaces, setNetworkInterfaces] = useState([]);
  const [draggedItem, setDraggedItem] = useState(null);
  const [selectedDashboard, setSelectedDashboard] = useState('global'); // 'global' or dashboardId
  const [lastDashboardSelection, setLastDashboardSelection] = useState(null);
  const [selectedCueListId, setSelectedCueListId] = useState(null);

  // Latest values for async callbacks (fetch responses arrive after renders)
  const configRef = useRef(null);
  const originalConfigRef = useRef(null);
  configRef.current = config;
  originalConfigRef.current = originalConfig;
  // Dashboard id -> slug as last loaded from / saved to the server
  const savedLayoutSlugsRef = useRef(new Map());
  const draggingControlRef = useRef(null);

  const isDirty = () => (
    !!configRef.current &&
    originalConfigRef.current !== null &&
    serializeConfigForCompare(configRef.current) !== originalConfigRef.current
  );

  // Check URL query params for initial tab, or use last visited tab from localStorage
  const queryParams = new URLSearchParams(location.search);
  const tabFromUrl = queryParams.get('tab');
  const lastVisitedTab = localStorage.getItem('settings_last_tab');
  const requestedTab = tabFromUrl || lastVisitedTab || 'showlayout';
  const initialTab = TABS.some(tab => tab.id === requestedTab) ? requestedTab : 'showlayout';
  const [activeTab, setActiveTab] = useState(initialTab);
  const [collapsedSections, setCollapsedSections] = useState({});
  const [collapsedProfiles, setCollapsedProfiles] = useState({});
  const [collapsedFixtures, setCollapsedFixtures] = useState({});
  const [fromDashboardName, setFromDashboardName] = useState(null);
  const [collapsedLayouts, setCollapsedLayouts] = useState({});
  const [showDuplicateModal, setShowDuplicateModal] = useState(false);
  const [duplicateFixtureId, setDuplicateFixtureId] = useState(null);
  const [duplicateCount, setDuplicateCount] = useState(1);
  const [duplicateAddressOffset, setDuplicateAddressOffset] = useState(0);
  const [profileJumpTargetId, setProfileJumpTargetId] = useState(null);

  // Tagging and filtering state
  const [fixtureTagFilter, setFixtureTagFilter] = useState('all');
  const [fixtureDashboardFilter, setFixtureDashboardFilter] = useState('all');
  const [showUnassignedFixtures, setShowUnassignedFixtures] = useState(false);

  const toggleSection = (section) => {
    setCollapsedSections(prev => ({ ...prev, [section]: !prev[section] }));
  };

  const jumpToFixtureProfileEditor = useCallback((profileId) => {
    if (!profileId) return;
    setCollapsedProfiles(prev => ({ ...prev, [profileId]: false }));
    setActiveTab('profiles');
    setProfileJumpTargetId(profileId);
  }, []);

  useEffect(() => {
    if (activeTab !== 'profiles' || !profileJumpTargetId) return;

    const timeout = setTimeout(() => {
      const profileCard = document.getElementById(`fixture-profile-${profileJumpTargetId}`);
      if (profileCard) {
        profileCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      setProfileJumpTargetId(null);
    }, 0);

    return () => clearTimeout(timeout);
  }, [activeTab, profileJumpTargetId, config?.fixtureProfiles, collapsedProfiles]);

  // NOTE: the memos below depend on the `config` object itself, not on config.fixtures /
  // config.showLayouts. Several handlers still mutate nested arrays in place and only
  // replace the top-level object, so the nested references are not a reliable signal.

  // Computed values for fixture tagging and filtering
  const allFixtureTags = React.useMemo(() => {
    if (!config?.fixtures) return [];
    const tags = new Set();
    config.fixtures.forEach(f => f.tags?.forEach(t => tags.add(t)));
    return Array.from(tags).sort();
  }, [config]);

  // Get dashboard assignments for fixtures
  const getFixtureDashboards = React.useCallback((fixtureId) => {
    if (!config?.showLayouts) return [];
    return config.showLayouts.filter(layout =>
      layout.sections?.some(section =>
        section.items?.some(item =>
          item.type === 'fixture' && item.id === fixtureId
        )
      )
    );
  }, [config]);

  const filteredFixtures = React.useMemo(() => {
    if (!config?.fixtures) return [];
    let result = config.fixtures;

    // Custom tag filter
    if (fixtureTagFilter && fixtureTagFilter !== 'all') {
      result = result.filter(f => f.tags?.includes(fixtureTagFilter));
    }

    // Dashboard filter
    if (fixtureDashboardFilter && fixtureDashboardFilter !== 'all') {
      result = result.filter(fixture => {
        const dashboards = getFixtureDashboards(fixture.id);
        return dashboards.some(d => d.id === fixtureDashboardFilter);
      });
    }

    // Unassigned filter
    if (showUnassignedFixtures) {
      result = result.filter(fixture => {
        const dashboards = getFixtureDashboards(fixture.id);
        return dashboards.length === 0;
      });
    }

    return result;
  }, [config, fixtureTagFilter, fixtureDashboardFilter, showUnassignedFixtures, getFixtureDashboards]);

  useEffect(() => {
    fetchConfig();
    fetchNetworkInterfaces();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!Array.isArray(config?.cueLists) || config.cueLists.length === 0) {
      setSelectedCueListId(null);
      return;
    }
    setSelectedCueListId((prevSelectedCueListId) => {
      if (prevSelectedCueListId && config.cueLists.some((cueList) => cueList.id === prevSelectedCueListId)) {
        return prevSelectedCueListId;
      }
      return config.cueLists[0].id;
    });
  }, [config?.cueLists]);

  // Separate useEffect to update fromDashboardName when config loads
  useEffect(() => {
    if (location.state?.fromDashboard && config?.showLayouts) {
      const dashboard = config.showLayouts.find(d => d.urlSlug === location.state.fromDashboard);
      if (dashboard) {
        setFromDashboardName(dashboard.name);
      }
    }
  }, [location.state?.fromDashboard, config?.showLayouts]);

  // Refetch config when active clients change (to update client list and pending requests).
  // fetchConfig never replaces unsaved local edits: while dirty it only merges `clients`.
  useEffect(() => {
    if (activeClients.length > 0) {
      fetchConfig();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeClients]);

  // configUpdated from the server (same dirty-safe behaviour as above)
  useEffect(() => {
    if (configVersion) {
      fetchConfig();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configVersion]);

  // Watch for URL changes and update active tab
  useEffect(() => {
    const handleLocationChange = () => {
      const queryParams = new URLSearchParams(window.location.search);
      const tabFromUrl = queryParams.get('tab');
      if (tabFromUrl && tabFromUrl !== activeTab) {
        const nextTab = TABS.some(tab => tab.id === tabFromUrl) ? tabFromUrl : 'showlayout';
        setActiveTab(nextTab);
      }
    };

    window.addEventListener('popstate', handleLocationChange);
    return () => window.removeEventListener('popstate', handleLocationChange);
  }, [activeTab]);

  // Save active tab to localStorage whenever it changes
  useEffect(() => {
    localStorage.setItem('settings_last_tab', activeTab);
  }, [activeTab]);

  // Poll for config updates when on users tab (to catch pending access requests)
  useEffect(() => {
    if (activeTab !== 'users') return;

    const interval = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      fetchConfig();
    }, 2000); // Check every 2 seconds for pending requests

    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  const fetchNetworkInterfaces = () => {
    apiFetch('/api/network-interfaces')
      .then(res => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then(data => setNetworkInterfaces(Array.isArray(data) ? data : []))
      .catch(err => console.error('Failed to fetch network interfaces:', err));
  };

  // Loads the config from the server. If there are unsaved local edits when the response
  // arrives, only the server-owned `clients` list is merged in; local edits are kept.
  const fetchConfig = () => {
    return apiFetch('/api/config')
      .then(res => {
        if (res.status === 403) {
          setPermissionDenied(true);
          throw new Error('Not permitted (HTTP 403)');
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then(data => {
        // Ensure data has required structure
        if (!data) {
          console.error('[SettingsPage] Config fetch returned null/undefined');
          return;
        }
        setPermissionDenied(false);
        if (!data.fixtureProfiles) {
          console.error('[SettingsPage] Config missing fixtureProfiles');
          data.fixtureProfiles = [];
        }
        if (!data.fixtures) {
          console.error('[SettingsPage] Config missing fixtures');
          data.fixtures = [];
        }

        const current = configRef.current;

        if (isDirty()) {
          if (Array.isArray(data.clients) && JSON.stringify(current.clients) !== JSON.stringify(data.clients)) {
            setConfig(prev => (prev ? { ...prev, clients: data.clients } : prev));
          }
          return;
        }

        // Nothing changed on the server: avoid a pointless full re-render
        if (current && JSON.stringify(current) === JSON.stringify(data)) {
          return;
        }

        const serialized = serializeConfigForCompare(data);
        configRef.current = data;
        originalConfigRef.current = serialized;
        savedLayoutSlugsRef.current = new Map((data.showLayouts || []).map(l => [l.id, l.urlSlug]));
        setConfig(data);
        setOriginalConfig(serialized);
        setHasUnsavedChanges(false);

        // Preserve existing collapsed states, only add new items as collapsed
        setCollapsedProfiles(prev => {
          const updated = { ...prev };
          data.fixtureProfiles?.forEach(profile => {
            if (!(profile.id in updated)) {
              updated[profile.id] = true; // Only collapse new items
            }
          });
          return updated;
        });

        setCollapsedFixtures(prev => {
          const updated = { ...prev };
          data.fixtures?.forEach(fixture => {
            if (!(fixture.id in updated)) {
              updated[fixture.id] = true;
            }
          });
          return updated;
        });

        setCollapsedLayouts(prev => {
          const updated = { ...prev };
          data.showLayouts?.forEach(layout => {
            if (!(layout.id in updated)) {
              updated[layout.id] = true;
            }
          });
          return updated;
        });
      })
      .catch(err => console.error('Failed to fetch config:', err));
  };

  // JSON request helper for admin endpoints: rejects with the server's error text
  const requestJson = (url, options) => {
    return apiFetch(url, options).then(async (res) => {
      let body = null;
      try {
        body = await res.json();
      } catch (err) {
        body = null;
      }
      if (!res.ok || body?.success === false) {
        const fallback = res.status === 403
          ? "You don't have permission to do that."
          : `Request failed (HTTP ${res.status})`;
        throw new Error(body?.error || fallback);
      }
      return body;
    });
  };

  // Runs a client / access change, then refreshes (dirty-safe). Resolves true on success.
  const runClientAction = (failureLabel, url, options) => {
    return requestJson(url, options)
      .then(() => fetchConfig())
      .then(() => true)
      .catch(err => {
        console.error(`${failureLabel}:`, err);
        setErrorMessage(`${failureLabel}: ${err.message}`);
        // Re-sync so controls show what the server actually has
        return fetchConfig().then(() => false);
      });
  };

  const jsonPost = (payload) => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });

  const saveClientNickname = (clientId, nickname) => (
    runClientAction('Failed to update nickname', `/api/clients/${clientId}/nickname`, jsonPost({ nickname }))
  );

  // Role change scoped to one dashboard. "Editor" is global by design, so it is applied
  // to every dashboard after confirmation.
  const changeDashboardRole = (dashboardId, clientId, newRole) => {
    if (newRole === 'editor') {
      if (!window.confirm('Making this user an Editor will grant them Editor access to ALL dashboards. Continue?')) {
        return;
      }
      const layouts = configRef.current?.showLayouts || [];
      Promise.all(layouts.map(layout =>
        requestJson(`/api/dashboards/${layout.id}/clients/${clientId}/role`, jsonPost({ role: 'editor' }))
      ))
        .then(() => fetchConfig())
        .catch(err => {
          console.error('Failed to update roles:', err);
          setErrorMessage(`Failed to update roles: ${err.message}`);
          fetchConfig();
        });
      return;
    }
    runClientAction('Failed to update role', `/api/dashboards/${dashboardId}/clients/${clientId}/role`, jsonPost({ role: newRole }));
  };

  // Resolves true when the server accepted the config, false otherwise
  const handleSave = () => {
    const snapshot = configRef.current;
    if (!snapshot) return Promise.resolve(false);
    return requestJson('/api/config', jsonPost(snapshot))
      .then(() => {
        const serialized = serializeConfigForCompare(snapshot);
        originalConfigRef.current = serialized;
        savedLayoutSlugsRef.current = new Map((snapshot.showLayouts || []).map(l => [l.id, l.urlSlug]));
        setOriginalConfig(serialized);
        setErrorMessage(null);
        setSaved(true);
        setTimeout(() => setSaved(false), 2000);
        return true;
      })
      .catch(err => {
        console.error('Failed to save config:', err);
        setSaved(false);
        setErrorMessage(`Configuration was NOT saved: ${err.message}`);
        return false;
      });
  };

  // Track changes to config
  useEffect(() => {
    if (config && originalConfig) {
      const hasChanges = serializeConfigForCompare(config) !== originalConfig;
      setHasUnsavedChanges(hasChanges);
    }
  }, [config, originalConfig]);

  // Navigation with unsaved changes warning
  const handleNavigation = useCallback((path) => {
    // Check if navigating to dashboard with hidden settings button
    if (path === '/dashboard' && config) {
      const activeLayout = config.showLayouts?.find(l => l.id === config.activeLayoutId) || config.showLayouts?.[0];
      if (activeLayout?.showSettingsButton === false) {
        const confirmed = window.confirm(
          'Warning: To get back to settings page you must manually type it in the URL. Replace "/dashboard" with "/settings".\n\nWould you like to continue?'
        );
        if (!confirmed) {
          return; // Cancel navigation
        }
      }
    }

    if (hasUnsavedChanges) {
      setPendingNavigation(path);
      setShowUnsavedModal(true);
    } else {
      navigate(path);
    }
  }, [hasUnsavedChanges, navigate, config]);

  const handleDiscardChanges = () => {
    setShowUnsavedModal(false);
    setHasUnsavedChanges(false);
    if (pendingNavigation) {
      navigate(pendingNavigation);
    }
  };

  // Only leave once the save has actually succeeded; on failure stay here with the error shown
  const handleSaveAndNavigate = () => {
    const destination = pendingNavigation;
    handleSave().then((ok) => {
      setShowUnsavedModal(false);
      if (ok && destination) {
        navigate(destination);
      }
    });
  };


  const updateConfig = (path, value) => {
    const newConfig = { ...config };
    let current = newConfig;
    const keys = path.split('.');
    for (let i = 0; i < keys.length - 1; i++) {
      // Create nested object if it doesn't exist
      if (!current[keys[i]]) {
        current[keys[i]] = {};
      }
      current = current[keys[i]];
    }
    current[keys[keys.length - 1]] = value;
    setConfig(newConfig);
  };

  const selectedCueList = React.useMemo(() => {
    if (!Array.isArray(config?.cueLists) || config.cueLists.length === 0) return null;
    return config.cueLists.find((cueList) => cueList.id === selectedCueListId) || config.cueLists[0];
  }, [config?.cueLists, selectedCueListId]);

  const updateCueShortcutSetting = (settingKey, value) => {
    if (!config || !selectedCueList) return;
    const newConfig = { ...config };
    newConfig.cueLists = (config.cueLists || []).map((cueList) => {
      if (cueList.id !== selectedCueList.id) return cueList;
      return {
        ...cueList,
        shortcuts: {
          enableSpacebarGo: cueList.shortcuts?.enableSpacebarGo !== false,
          enableShiftSpacebarFastGo: cueList.shortcuts?.enableShiftSpacebarFastGo === true,
          enableOptionSpacebarBackPause: cueList.shortcuts?.enableOptionSpacebarBackPause === true,
          [settingKey]: value
        }
      };
    });
    setConfig(newConfig);
  };

  const updateDefaultNewCueTransitionTimeSetting = (value) => {
    if (!config || !selectedCueList) return;
    const parsedValue = Number.parseInt(String(value), 10);
    const normalizedValue = Number.isFinite(parsedValue) ? Math.max(0, parsedValue) : 5;

    const newConfig = { ...config };
    newConfig.cueLists = (config.cueLists || []).map((cueList) => {
      if (cueList.id !== selectedCueList.id) return cueList;
      return {
        ...cueList,
        defaultNewCueTransitionTime: normalizedValue
      };
    });
    setConfig(newConfig);
  };

  // Fixtures are always addressed by id (never by list index: the list can be filtered)
  const updateFixture = useCallback((fixtureId, field, value) => {
    setConfig(prev => {
      if (!prev?.fixtures) return prev;
      return {
        ...prev,
        fixtures: prev.fixtures.map(f => (f.id === fixtureId ? { ...f, [field]: value } : f))
      };
    });
  }, []);

  // Patch viewer drag-and-drop: move a fixture, refusing footprints that run past 512
  const moveFixtureToAddress = useCallback((fixtureId, startAddress) => {
    const cfg = configRef.current;
    const fixture = cfg?.fixtures?.find(f => f.id === fixtureId);
    if (!fixture) return;
    const channelCount = getProfileChannelCount(cfg.fixtureProfiles?.find(p => p.id === fixture.profileId));
    if (startAddress < 1 || startAddress + channelCount - 1 > 512) {
      alert(`"${fixture.name}" uses ${channelCount} channel(s) and would run past channel 512 from address ${startAddress}. The highest valid start address is ${Math.max(1, 512 - channelCount + 1)}.`);
      return;
    }
    updateFixture(fixtureId, 'startAddress', startAddress);
  }, [updateFixture]);

  // === FIXTURE PROFILE FUNCTIONS ===
  // Helper to generate unique profile name
  const getUniqueProfileName = (baseName, existingProfiles) => {
    const existingNames = existingProfiles.map(p => p.name);
    if (!existingNames.includes(baseName)) return baseName;
    let counter = 1;
    while (existingNames.includes(`${baseName}${counter}`)) {
      counter++;
    }
    return `${baseName}${counter}`;
  };

  const addProfile = () => {
    const newConfig = { ...config };
    if (!newConfig.fixtureProfiles) newConfig.fixtureProfiles = [];
    const newId = `profile-${Date.now()}`;
    const name = getUniqueProfileName('New Profile', newConfig.fixtureProfiles);
    newConfig.fixtureProfiles.push({
      id: newId,
      name,
      controls: [{
        id: `control-${Date.now()}`,
        label: 'Dimmer',
        domain: 'Intensity',
        controlType: 'Intensity',
        channelCount: 1,
        components: [{ type: 'intensity', name: 'intensity', offset: 0 }],
        defaultValue: { type: 'scalar', v: 0.0 }
      }]
    });
    setConfig(newConfig);
  };

  const removeProfile = (index) => {
    const profile = config.fixtureProfiles[index];
    if (!profile) return;
    const usedBy = (config.fixtures || []).filter(f => f.profileId === profile.id).length;
    const message = usedBy > 0
      ? `Delete fixture profile "${profile.name}"?\n\n${usedBy} fixture${usedBy === 1 ? ' still uses' : 's still use'} this profile and will have no channels until given another profile.`
      : `Delete fixture profile "${profile.name}"?`;
    if (!window.confirm(message)) return;
    setConfig({
      ...config,
      fixtureProfiles: config.fixtureProfiles.filter(p => p.id !== profile.id)
    });
  };

  const duplicateProfile = (index) => {
    const original = config.fixtureProfiles[index];
    if (!original) return;
    const name = getUniqueProfileName(original.name, config.fixtureProfiles);
    // Deep copy so the duplicate shares nothing with the original
    const duplicate = {
      ...JSON.parse(JSON.stringify(original)),
      id: `profile-${Date.now()}`,
      name
    };
    if (Array.isArray(duplicate.controls)) {
      duplicate.controls = duplicate.controls.map(control => (control ? { ...control, id: uuidv4() } : control));
    }
    if (!Array.isArray(original.channels)) {
      delete duplicate.channels; // keep legacy channels only when the source has them
    }
    // Insert right after the original
    const fixtureProfiles = [...config.fixtureProfiles];
    fixtureProfiles.splice(index + 1, 0, duplicate);
    setConfig({ ...config, fixtureProfiles });
    setCollapsedProfiles(prev => ({ ...prev, [duplicate.id]: prev[original.id] ?? false }));
  };

  // Drag and drop for profiles
  const handleProfileDragStart = (e, index) => {
    setDraggedItem({ type: 'profile', index });
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleProfileDragOver = (e, index) => {
    e.preventDefault();
    if (draggedItem?.type === 'profile' && draggedItem.index !== index) {
      e.dataTransfer.dropEffect = 'move';
    }
  };

  const handleProfileDrop = (e, targetIndex) => {
    e.preventDefault();
    if (draggedItem?.type === 'profile' && draggedItem.index !== targetIndex) {
      const newConfig = { ...config };
      const [removed] = newConfig.fixtureProfiles.splice(draggedItem.index, 1);
      newConfig.fixtureProfiles.splice(targetIndex, 0, removed);
      setConfig(newConfig);
    }
    setDraggedItem(null);
  };

  // Drag and drop for fixtures
  // Fixtures are identified by id: the visible list may be filtered, so list positions
  // do not match positions in config.fixtures.
  const handleFixtureDragStart = (e, fixtureId) => {
    setDraggedItem({ type: 'fixture', id: fixtureId });
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleFixtureDragOver = (e, fixtureId) => {
    e.preventDefault();
    if (draggedItem?.type === 'fixture' && draggedItem.id !== fixtureId) {
      e.dataTransfer.dropEffect = 'move';
    }
  };

  const handleFixtureDrop = (e, targetFixtureId) => {
    e.preventDefault();
    if (draggedItem?.type === 'fixture' && draggedItem.id !== targetFixtureId) {
      const fromIndex = config.fixtures.findIndex(f => f.id === draggedItem.id);
      const toIndex = config.fixtures.findIndex(f => f.id === targetFixtureId);
      if (fromIndex !== -1 && toIndex !== -1) {
        const fixtures = [...config.fixtures];
        const [removed] = fixtures.splice(fromIndex, 1);
        fixtures.splice(toIndex, 0, removed);
        setConfig({ ...config, fixtures });
      }
    }
    setDraggedItem(null);
  };

  // Drag and drop for channels within a profile
  const handleChannelDragStart = (e, profileIndex, channelIndex) => {
    e.stopPropagation(); // Prevent profile drag from interfering
    setDraggedItem({ type: 'channel', profileIndex, channelIndex });
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleChannelDragOver = (e, profileIndex, channelIndex) => {
    e.preventDefault();
    if (draggedItem?.type === 'channel' && 
        draggedItem.profileIndex === profileIndex && 
        draggedItem.channelIndex !== channelIndex) {
      e.dataTransfer.dropEffect = 'move';
    }
  };

  const handleChannelDrop = (e, profileIndex, targetIndex) => {
    e.preventDefault();
    e.stopPropagation(); // Prevent profile drop from interfering
    if (draggedItem?.type === 'channel' && 
        draggedItem.profileIndex === profileIndex && 
        draggedItem.channelIndex !== targetIndex) {
      const newConfig = { ...config };
      const channels = newConfig.fixtureProfiles[profileIndex].channels;
      const [removed] = channels.splice(draggedItem.channelIndex, 1);
      channels.splice(targetIndex, 0, removed);
      // Recalculate offsets
      channels.forEach((ch, idx) => {
        ch.offset = idx;
      });
      setConfig(newConfig);
    }
    setDraggedItem(null);
  };

  const updateProfile = (index, field, value) => {
    const newConfig = { ...config };
    newConfig.fixtureProfiles[index][field] = value;
    setConfig(newConfig);
  };

  // Preset channel types
  const CHANNEL_TYPES = {
    DimmerRGB: [
      { name: 'intensity', label: 'Intensity' },
      { name: 'red', label: 'Red' },
      { name: 'green', label: 'Green' },
      { name: 'blue', label: 'Blue' }
    ],
    RGB: [
      { name: 'red', label: 'Red' },
      { name: 'green', label: 'Green' },
      { name: 'blue', label: 'Blue' }
    ],
    RGBW: [
      { name: 'red', label: 'Red' },
      { name: 'green', label: 'Green' },
      { name: 'blue', label: 'Blue' },
      { name: 'white', label: 'White' }
    ],
    Intensity: [
      { name: 'intensity', label: 'Intensity' }
    ],
    CCT: [
      { name: 'cct', label: 'CCT' }
    ],
    Tint: [
      { name: 'tint', label: 'Tint' }
    ]
  };

  const addProfileChannel = (profileIndex) => {
    const newConfig = { ...config };
    const channels = newConfig.fixtureProfiles[profileIndex].channels;
    // Offset is simply the index (0-based), channel display is 1-based
    channels.push({ name: '', offset: channels.length });
    setConfig(newConfig);
  };

  const addProfileChannelType = (profileIndex, typeName) => {
    const newConfig = { ...config };
    const channels = newConfig.fixtureProfiles[profileIndex].channels;
    const typeChannels = CHANNEL_TYPES[typeName];
    
    if (!typeChannels) return;

    const startOffset = channels.length;
    const groupId = `${typeName.toLowerCase()}-${Date.now()}`;
    
    typeChannels.forEach((ch, idx) => {
      channels.push({
        name: ch.name,
        offset: startOffset + idx,
        type: typeName,
        groupId: groupId,
        locked: true
      });
    });
    
    setConfig(newConfig);
  };

  const removeProfileChannel = (profileIndex, channelIndex) => {
    const newConfig = { ...config };
    newConfig.fixtureProfiles[profileIndex].channels.splice(channelIndex, 1);
    // Recalculate offsets to keep them sequential
    newConfig.fixtureProfiles[profileIndex].channels.forEach((ch, idx) => {
      ch.offset = idx;
    });
    setConfig(newConfig);
  };

  const updateProfileChannel = (profileIndex, channelIndex, field, value) => {
    const newConfig = { ...config };
    newConfig.fixtureProfiles[profileIndex].channels[channelIndex][field] = value;
    setConfig(newConfig);
  };

  // === CONTROL BLOCK FUNCTIONS ===
  const CONTROL_BLOCK_TYPES = {
    'Intensity': {
      label: 'Dimmer (1ch)',
      domain: 'Intensity',
      controlType: 'Intensity',
      channelCount: 1,
      components: [
        { type: 'intensity', name: 'intensity', offset: 0 }
      ],
      defaultValue: { type: 'scalar', v: 0.0 }
    },
    'RGB': {
      label: 'RGB Color (3ch)',
      domain: 'Color',
      controlType: 'RGB',
      channelCount: 3,
      components: [
        { type: 'red', name: 'red', offset: 0 },
        { type: 'green', name: 'green', offset: 1 },
        { type: 'blue', name: 'blue', offset: 2 }
      ],
      defaultValue: { type: 'rgb', r: 0.0, g: 0.0, b: 0.0 }
    },
    'RGBW': {
      label: 'RGBW Color (4ch)',
      domain: 'Color',
      controlType: 'RGBW',
      channelCount: 4,
      components: [
        { type: 'red', name: 'red', offset: 0 },
        { type: 'green', name: 'green', offset: 1 },
        { type: 'blue', name: 'blue', offset: 2 },
        { type: 'white', name: 'white', offset: 3 }
      ],
      defaultValue: { type: 'rgbw', r: 0.0, g: 0.0, b: 0.0, w: 0.0 }
    },
    'Generic': {
      label: 'Generic (1ch)',
      domain: 'Other',
      controlType: 'Generic',
      channelCount: 1,
      components: [
        { type: 'generic', name: '', offset: 0 }  // Name must be filled by user
      ],
      defaultValue: null
    },
    'Zoom': {
      label: 'Zoom (1ch)',
      domain: 'Beam',
      controlType: 'Zoom',
      channelCount: 1,
      components: [
        { type: 'zoom', name: 'zoom', offset: 0 }
      ],
      defaultValue: { type: 'scalar', v: 127 / 255 }
    },
    'CCT': {
      label: 'CCT (1ch)',
      domain: 'Color',
      controlType: 'CCT',
      channelCount: 1,
      components: [
        { type: 'cct', name: 'cct', offset: 0 }
      ],
      defaultValue: { type: 'scalar', v: 63 / 255 }
    },
    'Tint': {
      label: 'Tint (1ch)',
      domain: 'Color',
      controlType: 'Tint',
      channelCount: 1,
      components: [
        { type: 'tint', name: 'tint', offset: 0 }
      ],
      defaultValue: { type: 'scalar', v: 127 / 255 }
    },
    'PanTilt': {
      label: 'Pan/Tilt (8-bit, 2ch)',
      domain: 'Position',
      controlType: 'PanTilt',
      channelCount: 2,
      components: [
        { type: 'pan', name: 'pan', offset: 0 },
        { type: 'tilt', name: 'tilt', offset: 1 }
      ],
      defaultValue: { type: 'xy', x: 0.5, y: 0.5 }
    },
    'PanTilt16': {
      label: 'Pan/Tilt (16-bit, 4ch)',
      domain: 'Position',
      controlType: 'PanTilt16',
      channelCount: 4,
      components: [
        { type: 'pan', name: 'pan', offset: 0 },
        { type: 'panFine', name: 'panFine', offset: 1 },
        { type: 'tilt', name: 'tilt', offset: 2 },
        { type: 'tiltFine', name: 'tiltFine', offset: 3 }
      ],
      defaultValue: { type: 'xy', x: 0.5, y: 0.5 }
    },
    'DimmerRGB': {
      label: 'Dimmer + RGB (4ch)',
      controls: [
        {
          label: 'Dimmer',
          domain: 'Intensity',
          controlType: 'Intensity',
          channelCount: 1,
          components: [
            { type: 'intensity', name: 'intensity', offset: 0 }
          ],
          defaultValue: { type: 'scalar', v: 0.0 }
        },
        {
          label: 'RGB Color',
          domain: 'Color',
          controlType: 'RGB',
          brightnessDrivenByIntensity: true,
          channelCount: 3,
          components: [
            { type: 'red', name: 'red', offset: 0 },
            { type: 'green', name: 'green', offset: 1 },
            { type: 'blue', name: 'blue', offset: 2 }
          ],
          defaultValue: { type: 'rgb', r: 1.0, g: 1.0, b: 1.0 }
        }
      ]
    }
  };

  const addControlBlock = (profileIndex, typeName) => {
    const newConfig = { ...config };
    const profile = newConfig.fixtureProfiles[profileIndex];

    if (!profile.controls) {
      profile.controls = [];
    }

    const template = CONTROL_BLOCK_TYPES[typeName];
    if (!template) return;

    // Calculate offset based on existing controls
    const currentTotalChannels = profile.controls.reduce((sum, c) => sum + (c.channelCount || 0), 0);

    // Composite templates add multiple controls in one action
    if (Array.isArray(template.controls)) {
      let runningOffset = currentTotalChannels;
      template.controls.forEach(subTemplate => {
        const newControl = {
          id: uuidv4(),
          label: subTemplate.label,
          domain: subTemplate.domain,
          controlType: subTemplate.controlType,
          ...(subTemplate.brightnessDrivenByIntensity ? { brightnessDrivenByIntensity: true } : {}),
          channelCount: subTemplate.channelCount,
          components: subTemplate.components.map(comp => ({
            ...comp,
            offset: runningOffset + comp.offset
          })),
          defaultValue: subTemplate.defaultValue ? { ...subTemplate.defaultValue } : null
        };
        profile.controls.push(newControl);
        runningOffset += subTemplate.channelCount || 0;
      });
      setConfig(newConfig);
      setHasUnsavedChanges(true);
      return;
    }

    // Create new control with updated offsets
    const newControl = {
      id: uuidv4(),
      label: template.label.split('(')[0].trim(),  // Remove channel count from label
      domain: template.domain,
      controlType: template.controlType,
      channelCount: template.channelCount,
      components: template.components.map(comp => ({
        ...comp,
        offset: currentTotalChannels + comp.offset
      })),
      defaultValue: template.defaultValue ? { ...template.defaultValue } : null
    };

    profile.controls.push(newControl);
    setConfig(newConfig);
    setHasUnsavedChanges(true);
  };

  // Applies a change to one profile's control list (immutably) and renumbers the
  // component offsets. Used by both remove and reorder.
  const updateProfileControls = (profileIndex, transform) => {
    setConfig(prev => {
      if (!prev?.fixtureProfiles?.[profileIndex]) return prev;
      return {
        ...prev,
        fixtureProfiles: prev.fixtureProfiles.map((profile, idx) => (
          idx === profileIndex
            ? { ...profile, controls: resequenceControlOffsets(transform(profile.controls || [])) }
            : profile
        ))
      };
    });
    setHasUnsavedChanges(true);
  };

  const removeControlBlock = (profileIndex, controlIndex) => {
    // Remove, then recalculate all offsets
    updateProfileControls(profileIndex, controls => controls.filter((_, idx) => idx !== controlIndex));
  };

  // Move a control block within its profile and recalculate offsets, so the DMX output
  // order follows the order shown in the editor.
  const reorderControlBlock = (profileIndex, fromIndex, toIndex) => {
    updateProfileControls(profileIndex, controls => {
      if (fromIndex < 0 || fromIndex >= controls.length || toIndex < 0 || toIndex >= controls.length) {
        return controls;
      }
      const next = [...controls];
      const [movedControl] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, movedControl);
      return next;
    });
  };

  const updateControlBlockLabel = (profileIndex, controlIndex, newLabel) => {
    const newConfig = { ...config };
    newConfig.fixtureProfiles[profileIndex].controls[controlIndex].label = newLabel;
    setConfig(newConfig);
    setHasUnsavedChanges(true);
  };

  const updateControlBlockComponentName = (profileIndex, controlIndex, componentIndex, newName) => {
    const newConfig = { ...config };
    const control = newConfig.fixtureProfiles[profileIndex].controls[controlIndex];
    control.components[componentIndex].name = newName;
    setConfig(newConfig);
    setHasUnsavedChanges(true);
  };

  // === SHOW LAYOUT FUNCTIONS ===
  const generateUniqueName = (baseName, existingNames = []) => {
    let name = baseName;
    let counter = 2;

    while (existingNames.includes(name)) {
      name = `${baseName} ${counter}`;
      counter++;
    }

    return name;
  };

  const generateUrlSlug = (name, existingSlugs = []) => {
    const baseSlug = name
      .toLowerCase()
      .trim()
      .replace(/[^\w\s-]/g, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .substring(0, 50)
      .replace(/^-+|-+$/g, '') || 'dashboard'; // never produce an empty slug

    const reservedSlugs = ['home', 'settings', 'dmx-output'];
    let slug = baseSlug;
    let counter = 2;

    while (reservedSlugs.includes(slug) || existingSlugs.includes(slug)) {
      slug = `${baseSlug}-${counter}`;
      counter++;
    }

    return slug;
  };

  const addShowLayout = () => {
    const newConfig = { ...config };
    if (!newConfig.showLayouts) newConfig.showLayouts = [];

    const existingNames = newConfig.showLayouts.map(l => l.name);
    const existingSlugs = newConfig.showLayouts.map(l => l.urlSlug);
    const newId = `layout-${Date.now()}`;
    const name = generateUniqueName('New Dashboard', existingNames);
    const urlSlug = generateUrlSlug(name, existingSlugs);

    // After adding this dashboard, there will be at least 2 dashboards (or this is the first)
    const willHaveMultipleDashboards = newConfig.showLayouts.length >= 1;

    const newLayout = {
      id: newId,
      name: name,
      urlSlug: urlSlug,
      showName: true,
      backgroundColor: '#1a1a2e',
      logo: null,
      title: 'Lighting',
      showBlackoutButton: true,
      showLayoutSelector: true,
      showReturnToMenuButton: willHaveMultipleDashboards,  // Only true if there are already other dashboards
      showSettingsButton: true,
      showConnectedUsers: true,
      lockEdits: false,
      accessControl: {
        defaultRole: 'viewer',
        requireExplicitAccess: false  // Allow all users by default
      },
      sections: [
        {
          id: 'section-looks',
          name: 'Looks',
          type: 'static',
          staticType: 'looks',
          showClearButton: true,
          order: 0,
          items: []
        },
        {
          id: 'section-fixtures',
          name: 'Fixtures',
          type: 'static',
          staticType: 'fixtures',
          showClearButton: true,
          order: 1,
          items: newConfig.fixtures.map((fixture, index) => ({
            type: 'fixture',
            id: fixture.id,
            order: index
          }))
        }
      ]
    };

    newConfig.showLayouts.push(newLayout);

    // Set as active if it's the first layout
    if (newConfig.showLayouts.length === 1) {
      newConfig.activeLayoutId = newId;
    }

    // When adding the second dashboard, enable "Return to Menu" button on all dashboards
    if (newConfig.showLayouts.length === 2) {
      newConfig.showLayouts.forEach(layout => {
        if (layout.showReturnToMenuButton === undefined || layout.showReturnToMenuButton === false) {
          layout.showReturnToMenuButton = true;
        }
      });
    }

    setConfig(newConfig);
  };

  const removeShowLayout = (index) => {
    const newConfig = { ...config };
    const layout = newConfig.showLayouts[index];
    if (!layout) return;

    // Prevent deleting active layout
    if (layout.id === newConfig.activeLayoutId && newConfig.showLayouts.length > 1) {
      alert('Cannot delete the active layout. Please set another layout as active first.');
      return;
    }

    const ownedLooks = (newConfig.looks || []).filter(look => look.dashboardId === layout.id).length;
    if (!window.confirm(
      `Delete dashboard "${layout.name}"?` +
      (ownedLooks > 0 ? `\n\nIts ${ownedLooks} look${ownedLooks === 1 ? '' : 's'} will be deleted too.` : '') +
      '\n\nThe change takes effect when you save.'
    )) {
      return;
    }

    // Remove looks owned by this dashboard
    if (Array.isArray(newConfig.looks)) {
      newConfig.looks = newConfig.looks.filter(look => look.dashboardId !== layout.id);
    }

    newConfig.showLayouts = newConfig.showLayouts.filter(l => l.id !== layout.id);

    // If we deleted the active layout and it was the last one, clear activeLayoutId
    if (layout.id === newConfig.activeLayoutId) {
      delete newConfig.activeLayoutId;
    }

    // If only one dashboard remains, disable "Return to Menu" button on it
    if (newConfig.showLayouts.length === 1) {
      newConfig.showLayouts = [{ ...newConfig.showLayouts[0], showReturnToMenuButton: false }];
    }

    setConfig(newConfig);
  };

  const duplicateShowLayout = (index) => {
    const newConfig = { ...config };
    const original = newConfig.showLayouts[index];
    const existingSlugs = newConfig.showLayouts.map(l => l.urlSlug);
    const newLayoutId = `layout-${Date.now()}`;

    const duplicatedLooks = (newConfig.looks || [])
      .filter(look => look.dashboardId === original.id)
      .map((look, lookIndex) => ({
        ...look,
        id: `look-${Date.now()}-${lookIndex + 1}`,
        dashboardId: newLayoutId,
        targets: look.targets ? JSON.parse(JSON.stringify(look.targets)) : {},
        tags: Array.isArray(look.tags) ? [...look.tags] : []
      }));

    const lookIdMap = duplicatedLooks.reduce((acc, look, idx) => {
      const sourceLook = (newConfig.looks || []).filter(l => l.dashboardId === original.id)[idx];
      if (sourceLook) acc[sourceLook.id] = look.id;
      return acc;
    }, {});

    const duplicate = {
      ...original,
      id: newLayoutId,
      name: `${original.name} (Copy)`,
      urlSlug: generateUrlSlug(`${original.name} Copy`, existingSlugs),
      sections: (original.sections || []).map(section => ({
        ...section,
        items: (section.items || []).map(item => {
          if (item?.type === 'look' && lookIdMap[item.id]) {
            return { ...item, id: lookIdMap[item.id] };
          }
          return { ...item };
        })
      }))
    };

    if (!Array.isArray(newConfig.looks)) {
      newConfig.looks = [];
    }
    newConfig.looks.push(...duplicatedLooks);
    newConfig.showLayouts.splice(index + 1, 0, duplicate);
    setConfig(newConfig);
  };

  const updateShowLayout = (index, field, value) => {
    const layout = config.showLayouts[index];
    if (!layout) return;
    const updated = { ...layout, [field]: value };

    // Renaming must not change the URL of a dashboard that has already been saved
    // (printed QR codes / bookmarks point at it). The slug is only generated from the
    // name while the dashboard has no slug yet or has never been saved to the server.
    if (field === 'name') {
      const neverSaved = !savedLayoutSlugsRef.current.has(layout.id);
      if (!layout.urlSlug || neverSaved) {
        const hasSluggableText = /[a-z0-9_]/i.test(String(value || ''));
        if (hasSluggableText) {
          const existingSlugs = config.showLayouts
            .filter((_, i) => i !== index)
            .map(l => l.urlSlug);
          updated.urlSlug = generateUrlSlug(value, existingSlugs);
        } else if (!layout.urlSlug) {
          const existingSlugs = config.showLayouts.map(l => l.urlSlug);
          updated.urlSlug = generateUrlSlug('dashboard', existingSlugs);
        }
        // otherwise (empty name): keep the previous slug
      }
    }

    setConfig({
      ...config,
      showLayouts: config.showLayouts.map((l, i) => (i === index ? updated : l))
    });
  };

  const handleLogoUpload = (layoutIndex, event) => {
    const file = event.target.files[0];
    if (file && file.type.startsWith('image/')) {
      // Check file size (max 500KB recommended)
      if (file.size > 500 * 1024) {
        alert('Logo file is too large. Please use an image smaller than 500KB.');
        return;
      }

      const reader = new FileReader();
      reader.onload = (e) => {
        updateShowLayout(layoutIndex, 'logo', e.target.result);
      };
      reader.readAsDataURL(file);
    }
  };

  // === SECTION MANAGEMENT FUNCTIONS ===
  const addSection = (layoutIndex) => {
    const newConfig = { ...config };
    const layout = newConfig.showLayouts[layoutIndex];
    if (!layout.sections) layout.sections = [];

    const newSection = {
      id: `section-${Date.now()}`,
      name: 'New Section',
      type: 'custom',
      showClearButton: false,
      order: layout.sections.length,
      items: []
    };

    layout.sections.push(newSection);
    setConfig(newConfig);
  };

  const removeSection = (layoutIndex, sectionIndex) => {
    const newConfig = { ...config };
    newConfig.showLayouts[layoutIndex].sections.splice(sectionIndex, 1);
    // Recalculate order values
    newConfig.showLayouts[layoutIndex].sections.forEach((section, idx) => {
      section.order = idx;
    });
    setConfig(newConfig);
  };

  const updateSection = (layoutIndex, sectionIndex, field, value) => {
    const newConfig = { ...config };
    newConfig.showLayouts[layoutIndex].sections[sectionIndex][field] = value;
    setConfig(newConfig);
  };

  const addItemToSection = (layoutIndex, sectionIndex, type, id) => {
    const newConfig = { ...config };
    const section = newConfig.showLayouts[layoutIndex].sections[sectionIndex];

    // Check if item already exists in this section
    const exists = section.items.some(item => item.type === type && item.id === id);
    if (exists) return;

    const newItem = {
      type: type,
      id: id,
      order: section.items.length
    };
    if (type === 'look') {
      newItem.lookUiMode = 'slider';
    }
    section.items.push(newItem);
    setConfig(newConfig);
  };

  const removeItemFromSection = (layoutIndex, sectionIndex, itemIndex) => {
    const newConfig = { ...config };
    const section = newConfig.showLayouts[layoutIndex].sections[sectionIndex];
    section.items.splice(itemIndex, 1);
    // Recalculate order values
    section.items.forEach((item, idx) => {
      item.order = idx;
    });
    setConfig(newConfig);
  };

  const updateSectionItem = (layoutIndex, sectionIndex, itemId, field, value) => {
    const newConfig = { ...config };
    const section = newConfig.showLayouts[layoutIndex].sections[sectionIndex];
    const item = section.items.find(i => i.id === itemId);
    if (item) {
      item[field] = value;
      setConfig(newConfig);
    }
  };

  // Drag and drop for sections
  const handleSectionDragStart = (e, layoutIndex, sectionIndex) => {
    setDraggedItem({ type: 'section', layoutIndex, sectionIndex });
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleSectionDragOver = (e, layoutIndex, sectionIndex) => {
    e.preventDefault();
    if (draggedItem?.type === 'section' &&
        draggedItem.layoutIndex === layoutIndex &&
        draggedItem.sectionIndex !== sectionIndex) {
      e.dataTransfer.dropEffect = 'move';
    }
  };

  const handleSectionDrop = (e, layoutIndex, targetIndex) => {
    e.preventDefault();
    if (draggedItem?.type === 'section' &&
        draggedItem.layoutIndex === layoutIndex &&
        draggedItem.sectionIndex !== targetIndex) {
      const newConfig = { ...config };
      const sections = newConfig.showLayouts[layoutIndex].sections;
      const [removed] = sections.splice(draggedItem.sectionIndex, 1);
      sections.splice(targetIndex, 0, removed);
      // Recalculate order values
      sections.forEach((section, idx) => {
        section.order = idx;
      });
      setConfig(newConfig);
    }
    setDraggedItem(null);
  };

  // Drag and drop for items within a section
  const handleSectionItemDragStart = (e, layoutIndex, sectionIndex, itemIndex) => {
    e.stopPropagation(); // Prevent section drag from interfering
    setDraggedItem({ type: 'sectionItem', layoutIndex, sectionIndex, itemIndex });
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleSectionItemDragOver = (e, layoutIndex, sectionIndex, itemIndex) => {
    e.preventDefault();
    if (draggedItem?.type === 'sectionItem' &&
        draggedItem.layoutIndex === layoutIndex &&
        draggedItem.sectionIndex === sectionIndex &&
        draggedItem.itemIndex !== itemIndex) {
      e.dataTransfer.dropEffect = 'move';
    }
  };

  const handleSectionItemDrop = (e, layoutIndex, sectionIndex, targetIndex) => {
    e.preventDefault();
    if (draggedItem?.type === 'sectionItem' &&
        draggedItem.layoutIndex === layoutIndex &&
        draggedItem.sectionIndex === sectionIndex &&
        draggedItem.itemIndex !== targetIndex) {
      const newConfig = { ...config };
      const items = newConfig.showLayouts[layoutIndex].sections[sectionIndex].items;
      const [removed] = items.splice(draggedItem.itemIndex, 1);
      items.splice(targetIndex, 0, removed);
      // Recalculate order values
      items.forEach((item, idx) => {
        item.order = idx;
      });
      setConfig(newConfig);
    }
    setDraggedItem(null);
  };

  // === FIXTURE FUNCTIONS ===
  // Helper to generate unique fixture name
  const getUniqueFixtureName = (baseName, existingFixtures) => {
    const existingNames = existingFixtures.map(f => f.name);
    if (!existingNames.includes(baseName)) return baseName;
    let counter = 1;
    while (existingNames.includes(`${baseName}${counter}`)) {
      counter++;
    }
    return `${baseName}${counter}`;
  };

  // Adds an empty target entry for the given fixture ids to every look (immutably)
  const withLookTargetsFor = (looks, fixtureIds) => {
    if (!Array.isArray(looks)) return looks;
    return looks.map(look => {
      const targets = { ...(look.targets || {}) };
      fixtureIds.forEach(id => { targets[id] = {}; });
      return { ...look, targets };
    });
  };

  const addFixture = () => {
    const fixtures = config.fixtures || [];
    const protocol = config.network?.protocol;
    const newId = `fixture-${Date.now()}`;
    const defaultProfile = config.fixtureProfiles?.[0]?.id || 'intensity-1ch';
    const channelCount = getProfileChannelCount(config.fixtureProfiles?.find(p => p.id === defaultProfile));

    // Get universe from last fixture, or default to 1
    const lastFixture = fixtures[fixtures.length - 1];
    const universe = lastFixture?.universe || 1;

    const newFixture = {
      id: newId,
      name: getUniqueFixtureName('New Fixture', fixtures),
      profileId: defaultProfile,
      universe,
      startAddress: 1,
      showOnMain: true
    };

    // Next address after the highest patched channel; if that would run past 512,
    // use the first gap that is big enough.
    const occupied = buildOccupiedChannels(fixtures, config.fixtureProfiles, protocol, getFixtureUniverseKey(newFixture, protocol));
    let highest = 0;
    for (let ch = 512; ch >= 1; ch--) {
      if (occupied[ch]) { highest = ch; break; }
    }
    let needsPatching = false;
    let startAddress = highest + 1;
    if (startAddress + channelCount - 1 > 512) {
      const gap = findFreeAddress(occupied, channelCount, 1);
      if (gap === null) {
        startAddress = 1;
        needsPatching = true;
      } else {
        startAddress = gap;
      }
    }
    newFixture.startAddress = startAddress;

    setConfig({
      ...config,
      fixtures: [...fixtures, newFixture],
      // Initialize look targets for new fixture
      looks: withLookTargetsFor(config.looks, [newId])
    });

    if (needsPatching) {
      alert(`There is no free space for ${channelCount} channel(s) in this universe. "${newFixture.name}" was added at address 1 and overlaps another fixture - give it a new universe or address.`);
    }
  };

  const removeFixture = (fixtureId) => {
    const fixture = config.fixtures.find(f => f.id === fixtureId);
    if (!fixture) return;
    if (!window.confirm(`Delete fixture "${fixture.name}"? It will also be removed from all looks and dashboards.`)) {
      return;
    }
    setConfig({
      ...config,
      fixtures: config.fixtures.filter(f => f.id !== fixtureId),
      // Remove from look targets
      looks: Array.isArray(config.looks)
        ? config.looks.map(look => {
            if (!look.targets || !(fixtureId in look.targets)) return look;
            const targets = { ...look.targets };
            delete targets[fixtureId];
            return { ...look, targets };
          })
        : config.looks,
      // Remove from all layout sections
      showLayouts: config.showLayouts?.map(layout => ({
        ...layout,
        sections: layout.sections?.map(section => ({
          ...section,
          items: (section.items || []).filter(item => !(item.type === 'fixture' && item.id === fixtureId))
        }))
      }))
    });
  };

  // Open duplicate modal
  const openDuplicateModal = (fixtureId) => {
    const fixture = config.fixtures.find(f => f.id === fixtureId);
    if (!fixture) return;
    const profile = config.fixtureProfiles?.find(p => p.id === fixture.profileId);
    const channelCount = getProfileChannelCount(profile);
    setDuplicateFixtureId(fixtureId);
    setDuplicateCount(1);
    setDuplicateAddressOffset(channelCount); // Default offset is channel count
    setShowDuplicateModal(true);
  };

  const closeDuplicateModal = () => {
    setShowDuplicateModal(false);
    setDuplicateFixtureId(null);
  };

  // Execute fixture duplication.
  // Each copy is addressed relative to the SOURCE fixture (then the previous copy):
  //  - offset > 0: previous start + offset, when the whole footprint fits within 1..512
  //  - otherwise (or offset 0 = auto): the next free gap in the same universe
  //  - no gap left: the copy keeps the source address and the user is told to re-patch it
  const duplicateFixture = () => {
    const copies = parseInt(duplicateCount, 10);
    const sourceFixture = config.fixtures.find(f => f.id === duplicateFixtureId);
    if (!sourceFixture || !copies || copies <= 0) {
      closeDuplicateModal();
      return;
    }

    const protocol = config.network?.protocol;
    const profile = config.fixtureProfiles?.find(p => p.id === sourceFixture.profileId);
    const channelCount = getProfileChannelCount(profile);
    const addressOffset = parseInt(duplicateAddressOffset, 10) || 0;
    const sourceStart = Number.isFinite(Number(sourceFixture.startAddress)) ? Number(sourceFixture.startAddress) : 1;
    const occupied = buildOccupiedChannels(
      config.fixtures,
      config.fixtureProfiles,
      protocol,
      getFixtureUniverseKey(sourceFixture, protocol)
    );

    const fixtures = [...config.fixtures];
    const newIds = [];
    const stamp = Date.now();
    let previousStart = sourceStart;
    let unplaced = 0;

    for (let i = 0; i < copies; i++) {
      const newId = `fixture-${stamp}-${i}`;
      const newName = getUniqueFixtureName(sourceFixture.name, fixtures);

      let newAddress = null;
      if (addressOffset > 0) {
        const candidate = previousStart + addressOffset;
        if (candidate >= 1 && candidate + channelCount - 1 <= 512) {
          newAddress = candidate;
        }
      }
      if (newAddress === null) {
        newAddress = findFreeAddress(occupied, channelCount, previousStart + channelCount);
      }
      if (newAddress === null) {
        newAddress = sourceStart;
        unplaced++;
      } else {
        markOccupied(occupied, newAddress, channelCount);
        previousStart = newAddress;
      }

      fixtures.push({
        id: newId,
        name: newName,
        profileId: sourceFixture.profileId,
        universe: sourceFixture.universe,
        artnetNet: sourceFixture.artnetNet,
        artnetSubnet: sourceFixture.artnetSubnet,
        artnetUniverse: sourceFixture.artnetUniverse,
        startAddress: newAddress,
        showOnMain: sourceFixture.showOnMain
      });
      newIds.push(newId);
    }

    setConfig({
      ...config,
      fixtures,
      // Initialize look targets for new fixtures
      looks: withLookTargetsFor(config.looks, newIds)
    });
    closeDuplicateModal();

    if (unplaced > 0) {
      alert(`${unplaced} of ${copies} duplicate${copies === 1 ? '' : 's'} could not be placed: there is no free block of ${channelCount} channel(s) left in this universe. ${unplaced === 1 ? 'It was' : 'They were'} left at the source address (${sourceStart}) and must be re-patched.`);
    }
  };

  // === QR CODE FUNCTIONS ===
  const downloadQRCode = (interfaceAddress, dashboardSlug = null) => {
    // For dashboard-specific QR codes, generate on-the-fly
    if (dashboardSlug) {
      // Create a temporary canvas to generate the QR code
      const tempCanvas = document.createElement('canvas');
      const qrCodeUrl = getQRCodeURL(interfaceAddress, dashboardSlug);

      // Import QRCode library dynamically
      import('qrcode').then(QRCode => {
        QRCode.toCanvas(tempCanvas, qrCodeUrl, { width: 300, margin: 2 }, (error) => {
          if (error) {
            console.error('QR Code generation error:', error);
            return;
          }
          const url = tempCanvas.toDataURL('image/png');
          const link = document.createElement('a');
          link.download = `${dashboardSlug}-${interfaceAddress}.png`;
          link.href = url;
          link.click();
        });
      }).catch(() => {
        // Fallback: try to find the canvas element directly
        alert('Please try again. QR code download is processing...');
      });
    } else {
      // Original behavior for global QR codes
      const canvas = document.getElementById(`qr-canvas-${interfaceAddress}`)?.querySelector('canvas');
      if (canvas) {
        const url = canvas.toDataURL('image/png');
        const link = document.createElement('a');
        link.download = `dmx-control-${interfaceAddress}.png`;
        link.href = url;
        link.click();
      }
    }
  };

  // Single source of truth for the server port: configured port, else the port this
  // page was loaded from, else the default.
  const getServerPort = () => {
    const port = Number(config?.server?.port || window.location.port || 5120);
    return Number.isFinite(port) && port > 0 ? port : 5120;
  };

  const handleCopyDashboardUrl = async (layoutId, url) => {
    const ok = await copyTextToClipboard(url);
    setCopyStatus({ layoutId, ok });
    setTimeout(() => {
      setCopyStatus(current => (current && current.layoutId === layoutId ? null : current));
    }, ok ? 2000 : 6000);
  };

  const getQRCodeURL = (interfaceAddress, dashboardSlug = null) => {
    const scheme = window.location.protocol === 'https:' ? 'https:' : 'http:';
    const configuredPort = getServerPort();
    const defaultPort = scheme === 'https:' ? 443 : 80;
    const includePort = configuredPort !== defaultPort;
    let url = `${scheme}//${interfaceAddress}${includePort ? `:${configuredPort}` : ''}`;

    if (dashboardSlug) {
      url += `/dashboard/${dashboardSlug}`;
    }

    return url;
  };

  if (!config) {
    return (
      <div className="settings-page settings-modern">
        <div className="settings-header settings-modern-header centered">
          <h1 className="settings-modern-title">{permissionDenied ? 'Settings' : 'Loading...'}</h1>
        </div>
        {permissionDenied && (
          <div className="card" style={{ textAlign: 'center' }}>
            <p style={{ marginBottom: '16px' }}>You don't have permission to view settings.</p>
            <button className="btn btn-secondary" onClick={() => navigate('/dashboard')}>
              Back to Dashboard Menu
            </button>
          </div>
        )}
      </div>
    );
  }

  // Tabs this client may use. The server enforces permissions; this only keeps the UI honest.
  const isModeratorAnywhere = role === 'moderator' ||
    (dashboardAccess && Object.values(dashboardAccess).some(r => r === 'moderator' || r === 'editor'));
  const visibleTabs = TABS.filter(tab => {
    // Editors (anywhere) see all tabs
    if (isEditorAnywhere) return true;
    // Moderators (on any dashboard) can only see Users and Access tab
    if (isModeratorAnywhere) return tab.id === 'users';
    // Viewers/controllers see no settings tabs
    return false;
  });
  // Until the socket has told us our role, don't claim "no permission"
  const roleKnown = connected && !!ownShortId;
  const canViewActiveTab = !roleKnown || visibleTabs.some(tab => tab.id === activeTab);
  const canSave = isEditorAnywhere;
  const duplicateSourceFixture = duplicateFixtureId !== null
    ? config.fixtures.find(f => f.id === duplicateFixtureId)
    : null;

  return (
    <div className="settings-page settings-modern">
      {/* Unsaved Changes Modal */}
      {showUnsavedModal && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(0, 0, 0, 0.7)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 1000
        }}>
          <div style={{
            background: '#2a2a3e',
            padding: '24px',
            borderRadius: '12px',
            maxWidth: '400px',
            textAlign: 'center'
          }}>
            <h3 style={{ margin: '0 0 16px 0' }}>Unsaved Changes</h3>
            <p style={{ color: '#aaa', marginBottom: '24px' }}>
              You have unsaved changes. Would you like to save before leaving?
            </p>
            <div style={{ display: 'flex', gap: '12px', justifyContent: 'center' }}>
              <button className="btn btn-primary" onClick={handleSaveAndNavigate}>
                Save & Leave
              </button>
              <button className="btn btn-danger" onClick={handleDiscardChanges}>
                Discard
              </button>
              <button className="btn btn-secondary" onClick={() => setShowUnsavedModal(false)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Duplicate Fixture Modal */}
      {showDuplicateModal && duplicateSourceFixture && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(0, 0, 0, 0.7)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 1000
        }}>
          <div style={{
            background: '#2a2a3e',
            padding: '24px',
            borderRadius: '12px',
            maxWidth: '400px',
            width: '90%'
          }}>
            <h3 style={{ margin: '0 0 16px 0' }}>Duplicate Fixture</h3>
            <p style={{ color: '#aaa', marginBottom: '16px' }}>
              Duplicating: <strong>{duplicateSourceFixture.name}</strong>
            </p>
            
            <div className="form-group" style={{ marginBottom: '16px' }}>
              <label>Number of Copies</label>
              <input
                type="text"
                value={duplicateCount}
                onChange={(e) => {
                  const val = e.target.value;
                  // Allow empty or numeric input
                  if (val === '' || /^\d+$/.test(val)) {
                    setDuplicateCount(val === '' ? '' : parseInt(val));
                  }
                }}
                onBlur={(e) => {
                  // On blur, ensure we have a valid number (default to 1 if empty/0)
                  const val = parseInt(e.target.value) || 0;
                  setDuplicateCount(val);
                }}
                style={{ width: '100%' }}
                placeholder="Enter number of copies"
              />
            </div>
            
            <div className="form-group" style={{ marginBottom: '24px' }}>
              <label>Address Offset</label>
              <input
                type="number"
                min="0"
                max="512"
                value={duplicateAddressOffset}
                onChange={(e) => setDuplicateAddressOffset(Math.max(0, parseInt(e.target.value) || 0))}
                style={{ width: '100%' }}
              />
              <small style={{ color: '#888' }}>
                0 = auto (next free gap), or specify channel offset between fixtures. Copies that would run past channel 512 are moved to the next free gap.
              </small>
            </div>
            
            <div style={{ display: 'flex', gap: '12px', justifyContent: 'flex-end' }}>
              <button className="btn btn-secondary" onClick={closeDuplicateModal}>
                Cancel
              </button>
              <button className="btn btn-primary" onClick={duplicateFixture}>
                Duplicate
              </button>
            </div>
          </div>
        </div>
      )}

      <div className={`settings-header settings-modern-header ${config?.showLayouts?.length > 0 ? 'has-back' : 'centered'}`}>
        <h1 className="settings-modern-title">Settings</h1>
        {config?.showLayouts?.length > 0 && (
          <button
            className="btn settings-modern-back-btn"
            onClick={() => {
              if (location.state?.fromDashboard && config?.showLayouts) {
                // Check if the dashboard still exists
                const dashboardExists = config.showLayouts.some(d => d.urlSlug === location.state.fromDashboard);
                if (dashboardExists) {
                  handleNavigation(`/dashboard/${location.state.fromDashboard}`);
                } else {
                  // Dashboard was deleted, go to menu instead
                  handleNavigation('/dashboard');
                }
              } else {
                handleNavigation('/dashboard');
              }
            }}
          >
            ← Back to {fromDashboardName || 'Dashboard Menu'}
          </button>
        )}
      </div>

      {saved && (
        <div className="card settings-modern-save-banner">
          <p style={{ margin: 0, fontSize: '16px' }}>✓ Configuration saved successfully!</p>
        </div>
      )}

      {/* Error banner (failed save / failed access change). Fixed so it is visible wherever the page is scrolled. */}
      {errorMessage && (
        <div
          role="alert"
          style={{
            position: 'fixed',
            top: '12px',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 1100,
            maxWidth: 'min(640px, calc(100vw - 24px))',
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
            padding: '12px 16px',
            background: '#4a1f1f',
            color: '#ffd9d9',
            border: '1px solid #e24a4a',
            borderRadius: '8px',
            boxShadow: '0 6px 24px rgba(0, 0, 0, 0.5)',
            fontSize: '14px'
          }}
        >
          <span style={{ flex: 1 }}>{errorMessage}</span>
          <button
            className="btn btn-secondary btn-small"
            onClick={() => setErrorMessage(null)}
            aria-label="Dismiss error"
            style={{ padding: '4px 10px' }}
          >
            ×
          </button>
        </div>
      )}

      {/* Fixed Save Button - matches dashboard settings button size. Only editors can save. */}
      {canSave && (
      <button
        onClick={() => handleSave()}
        title={hasUnsavedChanges ? "Save Configuration (Unsaved Changes)" : "Save Configuration"}
        aria-label="Save Configuration"
        className={`settings-modern-save-fab ${hasUnsavedChanges ? 'has-unsaved' : 'is-synced'}`}
      >
        <svg width="28" height="28" viewBox="0 0 24 24" fill={hasUnsavedChanges ? 'white' : '#000'}>
          <path d="M17 3H5c-1.11 0-2 .9-2 2v14c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2V7l-4-4zm-5 16c-1.66 0-3-1.34-3-3s1.34-3 3-3 3 1.34 3 3-1.34 3-3 3zm3-10H5V5h10v4z"/>
        </svg>
      </button>
      )}

      {/* Mobile Dropdown Navigation */}
      <div className="settings-modern-mobile-nav">
        <select
          value={activeTab}
          onChange={(e) => setActiveTab(e.target.value)}
          className="mobile-tab-selector settings-modern-mobile-select"
        >
          {visibleTabs.map(tab => (
            <option key={tab.id} value={tab.id}>
              {tab.label}
            </option>
          ))}
        </select>
      </div>

      {/* Main Layout: Tabs on Left, Content on Right */}
      <div className="settings-modern-layout">
        {/* Vertical Tab Navigation - Desktop Only */}
        <div className="tabs-container desktop-tabs settings-modern-tabs">
          {visibleTabs.map(tab => (
            <button
              key={tab.id}
              className={`btn tab-btn settings-modern-tab-btn ${activeTab === tab.id ? 'active' : ''}`}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Tab Content - Scrollable */}
        <div className="settings-modern-content">

      {!canViewActiveTab && (
        <div className="card">
          <div className="settings-section">
            <h3>You don't have permission</h3>
            <p style={{ color: '#888', fontSize: '14px' }}>
              Your role does not allow access to this part of the settings.
              {visibleTabs.length > 0 ? ' Choose one of the available tabs.' : ' Ask an editor for access.'}
            </p>
          </div>
        </div>
      )}

      {/* Network / Output Tab */}
      {canViewActiveTab && activeTab === 'network' && (
      <div className="card">
        <div className="settings-section">
          <h3 style={{ display: 'flex', alignItems: 'center' }}>
            <span
              {...collapseToggleProps(!collapsedSections.network, () => toggleSection('network'))}
              style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px', flex: 1 }}
            >
              <span aria-hidden="true" style={{ transition: 'transform 0.2s', transform: collapsedSections.network ? 'rotate(-90deg)' : 'rotate(0deg)' }}>▼</span>
              Network / DMX Output
            </span>
          </h3>

          {!collapsedSections.network && (
            <>
              <div className="form-group">
            <label>Protocol</label>
            <select
              value={config.network.protocol}
              onChange={(e) => updateConfig('network.protocol', e.target.value)}
            >
              <option value="sacn">sACN (E1.31)</option>
              <option value="artnet">Art-Net</option>
            </select>
          </div>

          {config.network.protocol === 'sacn' && (
            <>
              <div className="form-group">
                <label>Priority</label>
                <NumberField
                  min={0}
                  max={200}
                  value={config.network.sacn.priority}
                  onCommit={(value) => updateConfig('network.sacn.priority', value)}
                />
                <small>Default: 100</small>
              </div>

              <div className="form-group checkbox-group">
                <input
                  type="checkbox"
                  id="multicast"
                  checked={config.network.sacn.multicast}
                  onChange={(e) => updateConfig('network.sacn.multicast', e.target.checked)}
                />
                <label htmlFor="multicast">Use Multicast</label>
              </div>

              {!config.network.sacn.multicast && (
                <div className="form-group">
                  <label>Unicast Destinations (comma-separated IPs)</label>
                  <input
                    type="text"
                    value={config.network.sacn.unicastDestinations.join(', ')}
                    onChange={(e) => updateConfig(
                      'network.sacn.unicastDestinations',
                      e.target.value.split(',').map(s => s.trim()).filter(s => s)
                    )}
                  />
                </div>
              )}

              <div className="form-group">
                <label>Bind to Network Interfacee</label>
                <select
                  value={config.network.sacn.bindAddress || ''}
                  onChange={(e) => updateConfig('network.sacn.bindAddress', e.target.value)}
                >
                  <option value="">Auto (All Interfaces)</option>
                  {networkInterfaces.map((iface) => (
                    <option key={iface.address} value={iface.address}>
                      {iface.label}
                    </option>
                  ))}
                </select>
                <small>Bind sACN output to specific network interface</small>
              </div>
            </>
          )}

          {config.network.protocol === 'artnet' && (
            <>
              <div className="form-group">
                <label>Destination IP</label>
                <input
                  type="text"
                  value={config.network.artnet.destination}
                  onChange={(e) => updateConfig('network.artnet.destination', e.target.value)}
                />
                <small>Use 255.255.255.255 for broadcast</small>
              </div>

              <div className="form-group">
                <label>Bind to Network Interface</label>
                <select
                  value={config.network.artnet.bindAddress || ''}
                  onChange={(e) => updateConfig('network.artnet.bindAddress', e.target.value)}
                >
                  <option value="">Auto (All Interfaces)</option>
                  {networkInterfaces.map((iface) => (
                    <option key={iface.address} value={iface.address}>
                      {iface.label}
                    </option>
                  ))}
                </select>
                <small>Bind Art-Net output to specific network interface</small>
              </div>
            </>
          )}

          <div className="form-group">
            <label>Output FPS</label>
            <NumberField
              min={1}
              max={44}
              value={config.network.outputFps}
              onCommit={(value) => updateConfig('network.outputFps', value)}
            />
            <small>Recommended: 30-40 (1-44; DMX cannot refresh faster than 44 Hz)</small>
          </div>

          <div style={{ marginTop: '20px' }}>
            <h4 style={{ marginBottom: '8px', fontSize: '15px', color: '#4a90e2' }}>Updates</h4>
            <div className="form-group checkbox-group">
              <input
                type="checkbox"
                id="autoUpdateCheck"
                checked={config.webServer?.autoUpdateCheck !== false}
                onChange={(e) => updateConfig('webServer.autoUpdateCheck', e.target.checked)}
              />
              <label htmlFor="autoUpdateCheck">Auto check for updates on launch</label>
            </div>
            <small>If there’s no internet connection, the app will skip the update check.</small>
          </div>

          <div style={{ marginTop: '20px' }} className="settings-appearance">
            <h4 style={{ marginBottom: '8px', fontSize: '15px', color: '#4a90e2' }}>Appearance</h4>
            <div className="form-group">
              <label htmlFor="uiTheme">Interface</label>
              <select
                id="uiTheme"
                value={config.webServer?.uiTheme === 'gradient' ? 'gradient' : 'classic'}
                onChange={(e) => updateConfig('webServer.uiTheme', e.target.value)}
              >
                <option value="gradient">Gradient (new)</option>
                <option value="classic">Classic</option>
              </select>
              <small>
                Applies to every device once you save. Gradient shows all looks as dimmable tiles, then all lights;
                custom sections and toggle or radio looks are only used by Classic.
              </small>
            </div>
            {config.webServer?.uiTheme === 'gradient' && (
              <>
                <div className="form-group checkbox-group">
                  <input
                    type="checkbox"
                    id="uiMotion"
                    checked={config.webServer?.uiMotion !== false}
                    onChange={(e) => updateConfig('webServer.uiMotion', e.target.checked)}
                  />
                  <label htmlFor="uiMotion">Subtle motion</label>
                </div>
                <small>The slow drift in the header and look tiles. Turn it off on slow devices.</small>
                <div className="form-group" style={{ marginTop: '12px' }}>
                  <label htmlFor="uiAccent">Accent colour</label>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <input
                      type="color"
                      id="uiAccent"
                      value={/^#[0-9a-f]{6}$/i.test(config.webServer?.uiAccent || '') ? config.webServer.uiAccent : '#b3a6ff'}
                      onChange={(e) => updateConfig('webServer.uiAccent', e.target.value)}
                      style={{ width: '56px', height: '40px', padding: '2px' }}
                    />
                    <button
                      type="button"
                      className="btn btn-secondary btn-small"
                      onClick={() => updateConfig('webServer.uiAccent', '#b3a6ff')}
                    >
                      Reset to lavender
                    </button>
                  </div>
                  <small>Used for the title, the Go button and switches.</small>
                </div>
              </>
            )}
          </div>
            </>
          )}
        </div>
      </div>
      )}

      {/* Users and Access Tab */}
      {canViewActiveTab && activeTab === 'users' && (
      <div className="card">
        {/* Dashboard Selector */}
        <div className="settings-section" style={{ marginBottom: '24px' }}>
          <h3 style={{ marginBottom: '12px' }}>Select Dashboard</h3>
          <div className="form-group">
            <select
              value={selectedDashboard}
              onChange={(e) => {
                const nextValue = e.target.value;
                setSelectedDashboard(nextValue);
                if (nextValue !== 'global') {
                  setLastDashboardSelection(nextValue);
                }
              }}
              style={{
                padding: '12px',
                fontSize: '14px',
                background: '#1a1a2e',
                color: '#f0f0f0',
                border: '2px solid #4a90e2',
                borderRadius: '8px',
                cursor: 'pointer'
              }}
            >
              {/* Global matrix only for editors */}
              {isEditorAnywhere && <option value="global">Global Access Matrix</option>}

              {/* Show only dashboards user can moderate/edit */}
              {config?.showLayouts?.map((layout) => {
                const dashboardRole = dashboardAccess?.[layout.id] || role;
                const canModerate = isEditorAnywhere || dashboardRole === 'moderator' || dashboardRole === 'editor';

                if (canModerate) {
                  return (
                    <option key={layout.id} value={layout.id}>
                      {layout.name}
                    </option>
                  );
                }
                return null;
              })}
            </select>
            <small>
              {selectedDashboard === 'global'
                ? 'View and manage user access across all dashboards'
                : 'Manage users and settings for this specific dashboard'}
            </small>
          </div>
        </div>

        {/* Global Access Matrix View */}
        {selectedDashboard === 'global' && (
          <div className="settings-section">
            <h3 style={{ marginBottom: '16px' }}>Global Access Matrix</h3>
            <p style={{ fontSize: '14px', color: '#888', marginBottom: '20px' }}>
              View and manage user access across all dashboards. Click a cell to change a user's role for that dashboard.
            </p>

            {(!config?.clients || config.clients.length === 0) && (
              <p style={{ fontSize: '13px', color: '#666', fontStyle: 'italic', padding: '16px', background: '#1a1a2e', borderRadius: '6px' }}>
                No clients have connected yet. The matrix will appear here when clients connect.
              </p>
            )}

            {config?.clients && config.clients.length > 0 && config?.showLayouts && config.showLayouts.length > 0 && (
              <div style={{ overflowX: 'auto', marginTop: '16px' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                  <thead>
                    <tr style={{ background: '#1a1a2e' }}>
                      <th style={{ padding: '12px', textAlign: 'left', borderBottom: '2px solid #333', position: 'sticky', left: 0, background: '#1a1a2e', zIndex: 2, minWidth: '250px' }}>
                        Client
                      </th>
                      {config.showLayouts.map((layout) => (
                        <th key={layout.id} style={{ padding: '12px', textAlign: 'center', borderBottom: '2px solid #333', minWidth: '100px' }}>
                          {layout.name}
                        </th>
                      ))}
                      <th style={{ padding: '12px', textAlign: 'center', borderBottom: '2px solid #333', minWidth: '80px' }}>
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {config.clients.map((client) => {
                      const shortId = (client.shortId || client.id.substring(0, 6).toUpperCase());
                      const isActive = activeClients.some(ac => ac.id === client.id);
                      const lastSeenDate = client.lastSeen ? new Date(client.lastSeen).toLocaleDateString() : 'Never';
                      const lastSeenTime = client.lastSeen ? new Date(client.lastSeen).toLocaleTimeString() : '';
                      const isLocalServer = client.lastIp === '127.0.0.1' ||
                        client.lastIp === '::1' ||
                        client.lastIp === '::ffff:127.0.0.1' ||
                        client.nickname === 'Server';
                      const clientIsEditor = client.role === 'editor' ||
                        Object.values(client.dashboardAccess || {}).includes('editor');

                      return (
                        <tr key={client.id} style={{ borderBottom: '1px solid #2a2a2a' }}>
                          <td style={{ padding: '12px', position: 'sticky', left: 0, background: '#16213e', borderRight: '2px solid #333' }}>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                <div
                                  style={{
                                    width: '8px',
                                    height: '8px',
                                    borderRadius: '50%',
                                    background: isActive ? '#4ae24a' : '#666',
                                    flexShrink: 0
                                  }}
                                />
                                <ClientNicknameInput
                                  nickname={client.nickname}
                                  placeholder={shortId}
                                  aria-label={`Nickname for client ${shortId}`}
                                  onCommit={(nickname) => saveClientNickname(client.id, nickname)}
                                  style={{
                                    padding: '4px 8px',
                                    fontSize: '12px',
                                    fontWeight: '600',
                                    background: '#252538',
                                    color: '#f0f0f0',
                                    border: '1px solid #333',
                                    borderRadius: '4px',
                                    outline: 'none',
                                    flex: 1,
                                    minWidth: '120px'
                                  }}
                                  onFocus={(e) => {
                                    e.target.style.borderColor = '#4a90e2';
                                  }}
                                  onBlur={(e) => {
                                    e.target.style.borderColor = '#333';
                                  }}
                                />
                              </div>
                              <div style={{ fontSize: '10px', color: '#888', paddingLeft: '16px' }}>
                                <div>ID: {shortId}</div>
                                <div>Last seen: {lastSeenDate} {lastSeenTime}</div>
                                {client.lastIp && <div>IP: {client.lastIp}</div>}
                              </div>
                            </div>
                          </td>
                          {config.showLayouts.map((layout) => {
                            const dashboardRole = client.dashboardAccess?.[layout.id] ||
                              (client.role === 'editor' ? 'editor' : (client.role !== 'viewer' ? client.role : (layout.accessControl?.defaultRole || 'viewer')));
                            const hasPendingRequest = client.dashboardPendingRequests?.[layout.id];
                            const isEditorTarget = dashboardRole === 'editor' || client.role === 'editor';
                            const disableRoleEdit = isLocalServer || (role === 'moderator' && isEditorTarget);
                            const roleEditTitle = isLocalServer
                              ? 'Local server role is fixed.'
                              : (role === 'moderator' && isEditorTarget ? 'Moderators cannot edit editor roles.' : undefined);
                            const roleColors = {
                              editor: { bg: '#2a4a2a', color: '#4ae24a', label: 'E' },
                              moderator: { bg: '#4a2a4a', color: '#e24ae2', label: 'M' },
                              controller: { bg: '#4a3a2a', color: '#e2904a', label: 'C' },
                              viewer: { bg: '#2a2a4a', color: '#4a90e2', label: 'V' }
                            };
                            const roleStyle = roleColors[dashboardRole] || roleColors.viewer;

                            return (
                              <td key={layout.id} style={{ padding: '8px', textAlign: 'center' }}>
                                {hasPendingRequest ? (
                                  // Show approve/deny buttons for pending requests
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'center' }}>
                                    <div style={{ fontSize: '10px', color: '#e2904a', fontStyle: 'italic', marginBottom: '2px' }}>
                                      Requesting
                                    </div>
                                    <div style={{ display: 'flex', gap: '4px' }}>
                                      <button
                                        onClick={() => {
                                          runClientAction('Failed to approve access request', `/api/dashboards/${layout.id}/clients/${client.id}/approve`, { method: 'POST' });
                                        }}
                                        style={{
                                          padding: '4px 8px',
                                          fontSize: '10px',
                                          fontWeight: '600',
                                          background: '#2a4a2a',
                                          color: '#4ae24a',
                                          border: '1px solid #4ae24a',
                                          borderRadius: '3px',
                                          cursor: 'pointer'
                                        }}
                                      >
                                        ✓
                                      </button>
                                      <button
                                        onClick={() => {
                                          runClientAction('Failed to deny access request', `/api/dashboards/${layout.id}/clients/${client.id}/deny`, { method: 'POST' });
                                        }}
                                        style={{
                                          padding: '4px 8px',
                                          fontSize: '10px',
                                          fontWeight: '600',
                                          background: '#4a2a2a',
                                          color: '#e24a4a',
                                          border: '1px solid #e24a4a',
                                          borderRadius: '3px',
                                          cursor: 'pointer'
                                        }}
                                      >
                                        ✗
                                      </button>
                                    </div>
                                  </div>
                                ) : (
                                  // Show role selector
                                  <select
                                  value={dashboardRole}
                                  disabled={disableRoleEdit}
                                  title={roleEditTitle}
                                  onChange={(e) => changeDashboardRole(layout.id, client.id, e.target.value)}
                                  style={{
                                    padding: '6px 8px',
                                    fontSize: '11px',
                                    fontWeight: '600',
                                    background: roleStyle.bg,
                                    color: roleStyle.color,
                                    border: `1px solid ${roleStyle.color}`,
                                    borderRadius: '4px',
                                    cursor: disableRoleEdit ? 'not-allowed' : 'pointer',
                                    opacity: disableRoleEdit ? 0.5 : 1,
                                    width: '100%'
                                  }}
                                >
                                  <option value="viewer">Viewer</option>
                                  <option value="controller">Controller</option>
                                  <option value="moderator">Moderator</option>
                                  <option value="editor">Editor</option>
                                </select>
                                )}
                              </td>
                            );
                          })}
                          <td style={{ padding: '8px', textAlign: 'center' }}>
                            <button
                              onClick={() => {
                                if (isLocalServer) {
                                  alert('The local server client cannot be removed.');
                                  return;
                                }
                                if (role === 'moderator' && clientIsEditor) {
                                  alert('Moderators cannot remove editor clients.');
                                  return;
                                }
                                if (window.confirm(`Are you sure you want to remove client "${client.nickname || shortId}"? This will delete them from all dashboards.`)) {
                                  runClientAction('Failed to remove client', `/api/clients/${client.id}`, { method: 'DELETE' });
                                }
                              }}
                              style={{
                                padding: '6px 12px',
                                fontSize: '11px',
                                background: '#dc3545',
                                color: 'white',
                                border: 'none',
                                borderRadius: '4px',
                                cursor: isLocalServer || (role === 'moderator' && clientIsEditor) ? 'not-allowed' : 'pointer',
                                fontWeight: '600',
                                opacity: isLocalServer || (role === 'moderator' && clientIsEditor) ? 0.5 : 1
                              }}
                              disabled={isLocalServer || (role === 'moderator' && clientIsEditor)}
                            >
                              Remove
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Conditional rendering based on selection */}
        {selectedDashboard !== 'global' && (
          <div className="settings-section">
            <h3 style={{ display: 'flex', alignItems: 'center' }}>
              <span
                {...collapseToggleProps(!collapsedSections.server, () => toggleSection('server'))}
                style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px', flex: 1 }}
              >
                <span aria-hidden="true" style={{ transition: 'transform 0.2s', transform: collapsedSections.server ? 'rotate(-90deg)' : 'rotate(0deg)' }}>▼</span>
                Network Access QR Codes
              </span>
            </h3>

          {!collapsedSections.server && (
            <>
              <div className="form-group">
            <label>Server Port</label>
            <NumberField
              min={1}
              max={65535}
              value={getServerPort()}
              onCommit={(value) => updateConfig('server.port', value)}
              disabled={role === 'moderator'}
              style={{ opacity: role === 'moderator' ? 0.6 : 1, cursor: role === 'moderator' ? 'not-allowed' : 'text' }}
            />
            <small>Set to 80 for no-port URL (restart required)</small>
          </div>

          <div className="form-group">
            <label>Server Bind Address</label>
            <input
              type="text"
              value={config.server?.bindAddress || '0.0.0.0'}
              onChange={(e) => updateConfig('server.bindAddress', e.target.value)}
              disabled={role === 'moderator'}
              style={{ opacity: role === 'moderator' ? 0.6 : 1, cursor: role === 'moderator' ? 'not-allowed' : 'text' }}
              placeholder="0.0.0.0"
            />
            <small>0.0.0.0 = all interfaces, or specify IP for one interface (restart required)</small>
          </div>

          <div className="form-group">
            <p style={{ fontSize: '13px', color: '#888', marginBottom: '12px' }}>
              Scan QR codes with mobile devices for easy access to the control interface
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {networkInterfaces.map((iface) => (
                <div
                  key={iface.address}
                  style={{
                    padding: '12px',
                    background: '#1a1a2e',
                    borderRadius: '8px',
                    border: '2px solid #333'
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                    <span style={{ fontSize: '14px', fontWeight: '600' }}>
                      {iface.label}
                    </span>
                  </div>

                  <div style={{ textAlign: 'center', marginTop: '12px' }}>
                    <div
                      id={`qr-canvas-${iface.address}`}
                      style={{
                        background: 'white',
                        padding: '12px',
                        borderRadius: '8px',
                        display: 'inline-block',
                        marginBottom: '12px'
                      }}
                    >
                      <QRCodeCanvas
                        value={getQRCodeURL(iface.address, config.showLayouts?.find(l => l.id === selectedDashboard)?.urlSlug)}
                        size={150}
                        level="M"
                      />
                    </div>
                    <p style={{ fontSize: '12px', color: '#888', marginBottom: '12px', fontFamily: 'monospace' }}>
                      {getQRCodeURL(iface.address, config.showLayouts?.find(l => l.id === selectedDashboard)?.urlSlug)}
                    </p>
                    <button
                      onClick={() => downloadQRCode(iface.address)}
                      style={{
                        padding: '6px 12px',
                        fontSize: '12px',
                        background: '#4ae24a',
                        color: 'white',
                        border: 'none',
                        borderRadius: '6px',
                        cursor: 'pointer',
                        fontWeight: '600'
                      }}
                    >
                      Download PNG
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
            </>
          )}
        </div>
        )}

        {/* Client Access Control - Hidden for moderators */}
        {selectedDashboard !== 'global' && role === 'editor' && (
        <div className="settings-section">
          <h3 style={{ display: 'flex', alignItems: 'center' }}>
            <span
              {...collapseToggleProps(!collapsedSections.webServer, () => toggleSection('webServer'))}
              style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px', flex: 1 }}
            >
              <span aria-hidden="true" style={{ transition: 'transform 0.2s', transform: collapsedSections.webServer ? 'rotate(-90deg)' : 'rotate(0deg)' }}>▼</span>
              Client Access Control
            </span>
          </h3>

          {!collapsedSections.webServer && (
            <>
              <div className="form-group">
                <label>New Clients Default Role</label>
                <select
                  value={config.webServer?.defaultClientRole || 'viewer'}
                  onChange={(e) => updateConfig('webServer.defaultClientRole', e.target.value)}
                >
                  <option value="viewer">Viewer (View Only)</option>
                  <option value="controller">Controller (Can Control Lights)</option>
                  <option value="moderator">Moderator (Can Manage Users)</option>
                  <option value="editor">Editor (Full Access)</option>
                </select>
                <small>New clients will be assigned this role by default (Localhost is always Editor)</small>
              </div>

              <div style={{ marginTop: '16px' }}>
                <h4 style={{ marginBottom: '12px', fontSize: '15px' }}>Client List</h4>
                <p style={{ fontSize: '13px', color: '#888', marginBottom: '12px' }}>
                  Manage which devices can view or edit your lighting control. Localhost is always Editor.
                </p>

                {(!config.clients || config.clients.length === 0) && (
                  <p style={{ fontSize: '13px', color: '#666', fontStyle: 'italic', padding: '16px', background: '#1a1a2e', borderRadius: '6px' }}>
                    No clients have connected yet. Clients will appear here when they access the app.
                  </p>
                )}

                {config.clients && config.clients.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {config.clients.map((client) => {
                      const isActive = activeClients.some(ac => ac.id === client.id);
                      const isLocalServer = client.nickname === 'Server' ||
                        client.lastIp === '127.0.0.1' ||
                        client.lastIp === '::1' ||
                        client.lastIp === '::ffff:127.0.0.1';
                      const shortId = (client.shortId || client.id.substring(0, 6).toUpperCase());
                      const selectedLayout = selectedDashboard !== 'global'
                        ? config.showLayouts?.find(layout => layout.id === selectedDashboard)
                        : null;
                      const dashboardRole = selectedLayout && client.dashboardAccess?.[selectedLayout.id];
                      const displayRole = isLocalServer
                        ? 'editor'
                        : (dashboardRole ||
                          (client.role === 'editor' ? 'editor' :
                            (client.role !== 'viewer' ? client.role : (selectedLayout?.accessControl?.defaultRole || 'viewer'))));

                      return (
                        <div
                          key={client.id}
                          style={{
                            padding: '12px',
                            background: '#1a1a2e',
                            borderRadius: '6px',
                            border: `2px solid ${isActive ? '#4ae24a' : '#333'}`,
                            display: 'flex',
                            alignItems: 'center',
                            gap: '12px'
                          }}
                        >
                          {/* Status indicator */}
                          <div
                            style={{
                              width: '10px',
                              height: '10px',
                              borderRadius: '50%',
                              background: isActive ? '#4ae24a' : '#666',
                              flexShrink: 0
                            }}
                            title={isActive ? 'Connected' : 'Disconnected'}
                          />

                          {/* Client info */}
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                              <span style={{ fontWeight: '600', fontSize: '13px' }}>
                                {shortId}
                              </span>
                              {client.nickname && (
                                <span style={{ color: '#888', fontSize: '12px' }}>
                                  - {client.nickname}
                                </span>
                              )}
                              <span
                                style={{
                                  fontSize: '11px',
                                  padding: '2px 6px',
                                  borderRadius: '3px',
                                  background: displayRole === 'editor' ? '#2a4a2a' : displayRole === 'controller' ? '#4a3a2a' : displayRole === 'moderator' ? '#4a2a4a' : '#2a2a4a',
                                  color: displayRole === 'editor' ? '#4ae24a' : displayRole === 'controller' ? '#e2904a' : displayRole === 'moderator' ? '#e24ae2' : '#4a90e2'
                                }}
                              >
                                {displayRole.toUpperCase()}
                              </span>
                            </div>
                            <div style={{ fontSize: '11px', color: '#666' }}>
                              Last seen: {new Date(client.lastSeen).toLocaleString()} • IP: {client.lastIp}
                            </div>

                            {/* Nickname input */}
                            <ClientNicknameInput
                              nickname={client.nickname}
                              aria-label={`Nickname for client ${shortId}`}
                              onCommit={(nickname) => saveClientNickname(client.id, nickname)}
                              placeholder="Add nickname..."
                              style={{
                                marginTop: '8px',
                                width: '100%',
                                padding: '6px 8px',
                                fontSize: '12px',
                                background: '#252538',
                                border: '1px solid #333',
                                borderRadius: '4px',
                                color: '#f0f0f0'
                              }}
                            />
                          </div>

                          {/* Actions */}
                          <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                            {client.pendingRequest && (
                              <>
                                <button
                                  className="btn btn-primary"
                                  onClick={() => {
                                    runClientAction('Failed to approve access request', `/api/clients/${client.id}/approve`, { method: 'POST' });
                                  }}
                                  style={{
                                    padding: '6px 12px',
                                    fontSize: '12px',
                                    background: '#4ae24a',
                                    color: '#000'
                                  }}
                                >
                                  Approve
                                </button>
                                <button
                                  className="btn btn-danger"
                                  onClick={() => {
                                    runClientAction('Failed to deny access request', `/api/clients/${client.id}/deny`, { method: 'POST' });
                                  }}
                                  style={{
                                    padding: '6px 12px',
                                    fontSize: '12px',
                                    background: '#e24a4a',
                                    color: '#fff'
                                  }}
                                >
                                  Deny
                                </button>
                              </>
                            )}

                            {!client.pendingRequest && (
                              <select
                                value={displayRole}
                                title={
                                  isLocalServer
                                    ? 'Local server role is fixed.'
                                    : (role === 'moderator' && client.role === 'editor' ? 'Moderators cannot edit editor roles.' : undefined)
                                }
                                onChange={(e) => {
                                  const newRole = e.target.value;
                                  if (selectedLayout) {
                                    // This list is shown for one dashboard and displays the role
                                    // for that dashboard, so change that dashboard's role.
                                    changeDashboardRole(selectedLayout.id, client.id, newRole);
                                  } else {
                                    runClientAction('Failed to update role', `/api/clients/${client.id}/role`, jsonPost({ role: newRole }));
                                  }
                                }}
                                disabled={isLocalServer || (role === 'moderator' && client.role === 'editor')}
                                style={{
                                  padding: '6px 8px',
                                  fontSize: '12px',
                                  background: '#252538',
                                  border: '1px solid #333',
                                  borderRadius: '4px',
                                  color: '#f0f0f0',
                                  opacity: isLocalServer || (role === 'moderator' && client.role === 'editor') ? 0.5 : 1,
                                  cursor: isLocalServer || (role === 'moderator' && client.role === 'editor') ? 'not-allowed' : 'pointer'
                                }}
                              >
                                <option value="viewer">Viewer</option>
                                <option value="controller">Controller</option>
                                {role === 'editor' && <option value="moderator">Moderator</option>}
                                {role === 'editor' && <option value="editor">Editor</option>}
                              </select>
                            )}

                            <button
                              className="btn btn-danger btn-small"
                              onClick={() => {
                                if (isLocalServer) {
                                  alert('The local server client cannot be removed.');
                                  return;
                                }
                                if (role === 'moderator' && client.role === 'editor') {
                                  alert('Moderators cannot remove editor clients.');
                                  return;
                                }
                                if (window.confirm(`Remove client ${shortId}?`)) {
                                  runClientAction('Failed to remove client', `/api/clients/${client.id}`, { method: 'DELETE' });
                                }
                              }}
                              style={{ padding: '6px 8px', fontSize: '12px' }}
                              disabled={isLocalServer || (role === 'moderator' && client.role === 'editor')}
                              title="Remove Client"
                            >
                              ×
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
        )}
      </div>
      )}

      {/* Fixture Profiles Tab */}
      {canViewActiveTab && activeTab === 'profiles' && (
      <div className="card settings-fixture-profiles-modern">
        <div className="settings-section">
          <h3>Fixture Profiles</h3>
          <p className="settings-modern-tab-description">
                Define reusable fixture types with channel configurations
              </p>

              {(config?.fixtureProfiles || []).map((profile, profileIndex) => {
                const isCollapsed = collapsedProfiles[profile.id];

                // Generate channel summary from Control Blocks
                let channels = [];
                let totalChannelCount = 0;
                if (profile.controls && Array.isArray(profile.controls)) {
                  profile.controls.forEach(control => {
                    if (control) {
                      totalChannelCount += control.channelCount || control.components?.length || 0;
                      if (control.components && Array.isArray(control.components)) {
                        control.components.forEach(comp => {
                          if (comp && comp.name && !channels.includes(comp.name)) {
                            channels.push(comp.name);
                          }
                        });
                      }
                    }
                  });
                } else if (profile.channels && Array.isArray(profile.channels)) {
                  // Legacy fallback
                  totalChannelCount = profile.channels.length;
                  channels = profile.channels.filter(ch => ch && ch.name).map(ch => ch.name).filter((v, i, a) => a.indexOf(v) === i);
                }

                const channelSummary = totalChannelCount + ' ch: ' +
                  channels.slice(0, 4).join(', ') +
                  (channels.length > 4 ? '...' : '');
                
                return (
            <div 
              key={profile.id} 
              id={`fixture-profile-${profile.id}`}
              className="fixture-editor settings-modern-editor-card settings-profile-editor-card" 
              style={{ position: 'relative', padding: isCollapsed ? '12px' : '16px' }}
              draggable
              onDragStart={(e) => handleProfileDragStart(e, profileIndex)}
              onDragOver={(e) => handleProfileDragOver(e, profileIndex)}
              onDrop={(e) => handleProfileDrop(e, profileIndex)}
            >
              {/* Header row - always visible */}
              <div>
                <div className="settings-modern-editor-header" style={{ marginBottom: isCollapsed ? '8px' : 0 }}>
                  <div className="settings-modern-drag-handle" title="Drag to reorder">⋮⋮</div>
                  <span
                    {...collapseToggleProps(!isCollapsed, () => setCollapsedProfiles(prev => ({ ...prev, [profile.id]: !prev[profile.id] })), `${isCollapsed ? 'Expand' : 'Collapse'} profile ${profile.name}`)}
                    className="settings-modern-collapse-toggle"
                    style={{ transform: isCollapsed ? 'rotate(-90deg)' : 'rotate(0deg)' }}
                  >▼</span>
                  <input
                    type="text"
                    value={profile.name}
                    onChange={(e) => updateProfile(profileIndex, 'name', e.target.value)}
                    onClick={(e) => e.stopPropagation()}
                    className="settings-modern-editor-name-input"
                  />
                  <div className="settings-modern-editor-actions">
                    <button
                      className="btn btn-secondary btn-small"
                      onClick={() => duplicateProfile(profileIndex)}
                      style={{ padding: '6px 10px', fontSize: '14px' }}
                      title="Duplicate Profile"
                    >⧉</button>
                    <button
                      className="btn btn-danger btn-small"
                      onClick={() => removeProfile(profileIndex)}
                      style={{ padding: '8px 12px', fontSize: '18px', lineHeight: 1 }}
                      title="Delete Profile"
                    >×</button>
                  </div>
                </div>
                {isCollapsed && (
                  <div className="settings-modern-editor-summary">{channelSummary}</div>
                )}
              </div>

              {/* Channels - collapsible */}
              {!isCollapsed && (
              <>
              {profile.controls && Array.isArray(profile.controls) ? (
                // New Control Blocks display (editable)
                <div style={{ marginTop: '12px' }}>
                  <label style={{ display: 'block', marginBottom: '8px', fontWeight: '500' }}>
                    Control Blocks
                  </label>
                  {profile.controls.map((control, idx) => {
                    if (!control) return null;
                    const startCh = profile.controls.slice(0, idx).reduce((sum, c) => sum + (c?.channelCount || 0), 0) + 1;
                    const endCh = startCh + (control.channelCount || 1) - 1;
                    const chRange = startCh === endCh ? `Ch ${startCh}` : `Ch ${startCh}-${endCh}`;

                    return (
                      <div
                        key={control.id || idx}
                        style={{
                          marginBottom: '8px',
                          background: '#142746',
                          borderRadius: '6px',
                          border: '1px solid #3a5f93'
                        }}
                        draggable="true"
                        onDragStart={(e) => {
                          // Don't let the surrounding profile card treat this as a profile drag
                          e.stopPropagation();
                          e.dataTransfer.setData('text/plain', idx);
                          draggingControlRef.current = { profileIndex, controlIndex: idx };
                        }}
                        onDragEnd={() => { draggingControlRef.current = null; }}
                        onDragOver={(e) => {
                          e.preventDefault();
                          e.currentTarget.style.borderColor = '#4a90e2';
                        }}
                        onDragLeave={(e) => {
                          e.currentTarget.style.borderColor = '#3a5f93';
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          e.currentTarget.style.borderColor = '#3a5f93';
                          const dragging = draggingControlRef.current;
                          draggingControlRef.current = null;
                          // Only handle control-block drags that started in this same profile
                          if (!dragging || dragging.profileIndex !== profileIndex) return;
                          e.stopPropagation();
                          if (dragging.controlIndex !== idx) {
                            // Also recalculates component offsets
                            reorderControlBlock(profileIndex, dragging.controlIndex, idx);
                          }
                        }}
                      >
                        {/* Main Row */}
                        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', padding: '8px 12px' }}>
                          <div
                            style={{
                              color: '#888',
                              cursor: 'grab',
                              padding: '4px',
                              fontSize: '16px',
                              userSelect: 'none'
                            }}
                          >
                            ⋮⋮
                          </div>
                          <span style={{ color: '#4a90e2', fontWeight: '500', minWidth: '50px', fontSize: '13px' }}>{chRange}</span>
                          <input
                            type="text"
                            value={control.label || ''}
                            onChange={(e) => updateControlBlockLabel(profileIndex, idx, e.target.value)}
                            placeholder="Label"
                            style={{
                              flex: 1,
                              padding: '6px 10px',
                              background: '#2a2a2a',
                              border: '1px solid #444',
                              borderRadius: '4px',
                              color: '#fff',
                              fontSize: '14px',
                              minWidth: 0
                            }}
                          />
                          <span style={{ color: '#666', fontSize: '11px', whiteSpace: 'nowrap' }}>({control.controlType})</span>
                          <button
                            className="btn btn-danger btn-small"
                            onClick={() => removeControlBlock(profileIndex, idx)}
                            style={{ padding: '4px 8px', fontSize: '14px', lineHeight: 1 }}
                            title="Delete"
                          >×</button>
                        </div>

                        {/* Default Value Row */}
                        <div style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '8px',
                          padding: '0 12px 8px 12px',
                          paddingLeft: '44px' // Align with input above
                        }}>
                          <label style={{ color: '#888', fontSize: '12px', minWidth: '50px' }}>Default:</label>

                          {/* RGB/RGBW: Color picker */}
                          {(control.controlType === 'RGB' || control.controlType === 'RGBW') && (
                            <input
                              type="color"
                              value={(() => {
                                const dv = control.defaultValue;
                                if (dv?.type === 'rgb' || dv?.type === 'rgbw') {
                                  const r = Math.round((dv.r || 0) * 255);
                                  const g = Math.round((dv.g || 0) * 255);
                                  const b = Math.round((dv.b || 0) * 255);
                                  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
                                }
                                return '#ffffff';
                              })()}
                              onChange={(e) => {
                                const hex = e.target.value;
                                const r = parseInt(hex.slice(1, 3), 16) / 255;
                                const g = parseInt(hex.slice(3, 5), 16) / 255;
                                const b = parseInt(hex.slice(5, 7), 16) / 255;
                                const newConfig = { ...config };
                                const targetControl = newConfig.fixtureProfiles[profileIndex].controls[idx];
                                targetControl.defaultValue = {
                                  type: control.controlType === 'RGBW' ? 'rgbw' : 'rgb',
                                  r, g, b,
                                  ...(control.controlType === 'RGBW' && { w: targetControl.defaultValue?.w || 1.0 })
                                };
                                setConfig(newConfig);
                                setHasUnsavedChanges(true);
                              }}
                              style={{ width: '50px', height: '32px', cursor: 'pointer', border: '1px solid #444', borderRadius: '4px' }}
                            />
                          )}

                          {/* Pan/Tilt defaults: X + Y (8-bit: 0-255, 16-bit: 0-65535) */}
                          {(control.controlType === 'PanTilt' || control.controlType === 'PanTilt16') && (
                            <>
                              {(() => {
                                const is16Bit = control.controlType === 'PanTilt16';
                                const axisMax = is16Bit ? 65535 : 255;
                                const defaultX = Math.round((control.defaultValue?.x ?? 0.5) * axisMax);
                                const defaultY = Math.round((control.defaultValue?.y ?? 0.5) * axisMax);

                                return (
                                  <>
                                    <span style={{ color: '#888', fontSize: '12px' }}>Pan</span>
                                    <input
                                      type="number"
                                      min="0"
                                      max={axisMax}
                                      value={defaultX}
                                      onChange={(e) => {
                                        const panValue = Math.max(0, Math.min(axisMax, parseInt(e.target.value, 10) || 0));
                                        const newConfig = { ...config };
                                        const targetControl = newConfig.fixtureProfiles[profileIndex].controls[idx];
                                        targetControl.defaultValue = {
                                          type: 'xy',
                                          x: panValue / axisMax,
                                          y: targetControl.defaultValue?.y ?? 0.5
                                        };
                                        setConfig(newConfig);
                                        setHasUnsavedChanges(true);
                                      }}
                                      style={{
                                        width: '84px',
                                        padding: '6px 8px',
                                        background: '#2a2a2a',
                                        border: '1px solid #444',
                                        borderRadius: '4px',
                                        color: '#fff',
                                        fontSize: '13px',
                                        textAlign: 'center'
                                      }}
                                    />
                                    <span style={{ color: '#888', fontSize: '12px' }}>Tilt</span>
                                    <input
                                      type="number"
                                      min="0"
                                      max={axisMax}
                                      value={defaultY}
                                      onChange={(e) => {
                                        const tiltValue = Math.max(0, Math.min(axisMax, parseInt(e.target.value, 10) || 0));
                                        const newConfig = { ...config };
                                        const targetControl = newConfig.fixtureProfiles[profileIndex].controls[idx];
                                        targetControl.defaultValue = {
                                          type: 'xy',
                                          x: targetControl.defaultValue?.x ?? 0.5,
                                          y: tiltValue / axisMax
                                        };
                                        setConfig(newConfig);
                                        setHasUnsavedChanges(true);
                                      }}
                                      style={{
                                        width: '84px',
                                        padding: '6px 8px',
                                        background: '#2a2a2a',
                                        border: '1px solid #444',
                                        borderRadius: '4px',
                                        color: '#fff',
                                        fontSize: '13px',
                                        textAlign: 'center'
                                      }}
                                    />
                                    <span style={{ color: '#666', fontSize: '12px' }}>DMX ({is16Bit ? '0-65535' : '0-255'})</span>
                                  </>
                                );
                              })()}
                            </>
                          )}

                          {/* Intensity/Generic: Number input (0-255) */}
                          {(control.controlType === 'Intensity' || control.controlType === 'Generic' || control.controlType === 'Zoom' || control.controlType === 'CCT' || control.controlType === 'Tint') && (
                            <>
                              <input
                                type="number"
                                min="0"
                                max="255"
                                value={Math.round((control.defaultValue?.v || 0) * 255)}
                                onChange={(e) => {
                                  const dmxValue = parseInt(e.target.value) || 0;
                                  const v = Math.max(0, Math.min(255, dmxValue)) / 255;
                                  const newConfig = { ...config };
                                  newConfig.fixtureProfiles[profileIndex].controls[idx].defaultValue = {
                                    type: 'scalar',
                                    v
                                  };
                                  setConfig(newConfig);
                                  setHasUnsavedChanges(true);
                                }}
                                style={{
                                  width: '70px',
                                  padding: '6px 10px',
                                  background: '#2a2a2a',
                                  border: '1px solid #444',
                                  borderRadius: '4px',
                                  color: '#fff',
                                  fontSize: '14px',
                                  textAlign: 'center'
                                }}
                              />
                              <span style={{ color: '#666', fontSize: '12px' }}>DMX (0-255)</span>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}

                  {/* Add Control dropdown */}
                  <div style={{ marginTop: '12px' }}>
                    <select
                      className="input"
                      style={{ width: '200px', cursor: 'pointer' }}
                      value=""
                      onChange={(e) => {
                        if (e.target.value) {
                          addControlBlock(profileIndex, e.target.value);
                          e.target.value = '';
                        }
                      }}
                    >
                      <option value="">+ Add Control</option>
                      <option value="DimmerRGB">Dimmer + RGB (4ch)</option>
                      <option value="Intensity">Intensity (1ch)</option>
                      <option value="RGB">RGB (3ch)</option>
                      <option value="RGBW">RGBW (4ch)</option>
                      <option value="PanTilt">Pan/Tilt (8-bit, 2ch)</option>
                      <option value="PanTilt16">Pan/Tilt (16-bit, 4ch)</option>
                      <option value="Generic">Generic (1ch)</option>
                      <option value="Zoom">Zoom (1ch)</option>
                      <option value="CCT">CCT (1ch)</option>
                      <option value="Tint">Tint (1ch)</option>
                    </select>
                  </div>
                </div>
              ) : (
                // Legacy channels display
                <>
              <label style={{ display: 'block', marginTop: '12px', marginBottom: '8px', fontWeight: '500' }}>
                Channels
              </label>

              {(() => {
                // Group consecutive channels by groupId for display
                const displayItems = [];
                let i = 0;
                while (i < (profile.channels?.length || 0)) {
                  const channel = profile.channels[i];
                  if (channel.groupId) {
                    // Find all channels in this group
                    const groupChannels = [];
                    const groupId = channel.groupId;
                    let j = i;
                    while (j < profile.channels.length && profile.channels[j].groupId === groupId) {
                      groupChannels.push({ ...profile.channels[j], originalIndex: j });
                      j++;
                    }
                    displayItems.push({ type: 'group', channels: groupChannels, typeName: channel.type, startIndex: i });
                    i = j;
                  } else {
                    displayItems.push({ type: 'single', channel, index: i });
                    i++;
                  }
                }

                return displayItems.map((item, displayIndex) => {
                  if (item.type === 'group') {
                    const startCh = item.startIndex + 1;
                    const endCh = item.startIndex + item.channels.length;
                    return (
                      <div 
                        key={`group-${displayIndex}`} 
                        style={{ 
                          display: 'flex', 
                          gap: '12px', 
                          alignItems: 'center', 
                          marginBottom: '8px', 
                          background: '#142746', 
                          padding: '10px 12px', 
                          borderRadius: '6px',
                          border: '1px solid #3a5f93'
                        }}
                        onDragOver={(e) => { e.preventDefault(); handleChannelDragOver(e, profileIndex, item.startIndex); }}
                        onDrop={(e) => handleChannelDrop(e, profileIndex, item.startIndex)}
                      >
                        <div 
                          draggable="true"
                          onDragStart={(e) => {
                            e.dataTransfer.setData('text/plain', item.startIndex);
                            handleChannelDragStart(e, profileIndex, item.startIndex);
                          }}
                          style={{ 
                            color: '#888', 
                            cursor: 'grab', 
                            padding: '8px 4px',
                            fontSize: '18px',
                            userSelect: 'none'
                          }}
                          title="Drag to reorder"
                        >☰</div>
                        <span style={{ minWidth: '80px', fontWeight: '500', color: '#888' }}>
                          Ch {startCh}{item.channels.length > 1 ? ` - ${endCh}` : ''}
                        </span>
                        <span style={{ flex: 1, color: '#8dc4ff', fontWeight: '500' }}>
                          {item.typeName}
                        </span>
                        <button
                          className="btn btn-danger btn-small"
                          onClick={() => {
                            // Remove all channels in this group
                            const newConfig = { ...config };
                            newConfig.fixtureProfiles[profileIndex].channels = 
                              newConfig.fixtureProfiles[profileIndex].channels.filter(ch => ch.groupId !== item.channels[0].groupId);
                            // Recalculate offsets
                            newConfig.fixtureProfiles[profileIndex].channels.forEach((ch, idx) => {
                              ch.offset = idx;
                            });
                            setConfig(newConfig);
                          }}
                          style={{ padding: '4px 8px', fontSize: '12px' }}
                        >
                          ×
                        </button>
                      </div>
                    );
                  } else {
                    return (
                      <div 
                        key={`single-${item.index}`} 
                        style={{ 
                          display: 'flex', 
                          gap: '12px', 
                          alignItems: 'center', 
                          marginBottom: '8px',
                          background: '#252538',
                          padding: '10px 12px',
                          borderRadius: '6px',
                          border: '1px solid #333'
                        }}
                        onDragOver={(e) => { e.preventDefault(); handleChannelDragOver(e, profileIndex, item.index); }}
                        onDrop={(e) => handleChannelDrop(e, profileIndex, item.index)}
                      >
                        <div 
                          draggable="true"
                          onDragStart={(e) => {
                            e.dataTransfer.setData('text/plain', item.index);
                            handleChannelDragStart(e, profileIndex, item.index);
                          }}
                          style={{ 
                            color: '#888', 
                            cursor: 'grab', 
                            padding: '8px 4px',
                            fontSize: '18px',
                            userSelect: 'none'
                          }}
                          title="Drag to reorder"
                        >☰</div>
                        <span style={{ minWidth: '50px', fontWeight: '500', color: '#888' }}>
                          Ch {item.index + 1}
                        </span>
                        <input
                          type="text"
                          placeholder="e.g. Strobe, Gobo, Pan"
                          value={item.channel.name}
                          onChange={(e) => updateProfileChannel(profileIndex, item.index, 'name', e.target.value)}
                          style={{ flex: 1, background: '#1a1a2e', border: '1px solid #333', borderRadius: '4px', padding: '8px 12px', color: '#f0f0f0', fontSize: '14px' }}
                        />
                        <button
                          className="btn btn-danger btn-small"
                          onClick={() => removeProfileChannel(profileIndex, item.index)}
                          style={{ padding: '4px 8px', fontSize: '12px' }}
                        >
                          ×
                        </button>
                      </div>
                    );
                  }
                });
              })()}

              <div style={{ display: 'flex', gap: '8px', marginTop: '12px', flexWrap: 'wrap' }}>
                <select
                  className="btn btn-secondary btn-small"
                  style={{ cursor: 'pointer' }}
                  value=""
                  onChange={(e) => {
                    if (e.target.value) {
                      addProfileChannelType(profileIndex, e.target.value);
                      e.target.value = '';
                    }
                  }}
                >
                  <option value="">+ Add Type</option>
                  <option value="DimmerRGB">Dimmer + RGB (4 ch)</option>
                  <option value="RGB">RGB (3 ch)</option>
                  <option value="RGBW">RGBW (4 ch)</option>
                  <option value="Intensity">Intensity (1 ch)</option>
                  <option value="CCT">CCT (1 ch)</option>
                  <option value="Tint">Tint (1 ch)</option>
                </select>
                <button
                  className="btn btn-secondary btn-small"
                  onClick={() => addProfileChannel(profileIndex)}
                >
                  + Add Custom
                </button>
              </div>
              </>
              )}
              </>
              )}
            </div>
          );
          })}

              <button className="btn btn-primary" onClick={addProfile} style={{ marginTop: '12px', fontSize: '24px', padding: '20px 40px' }}>
                + Add Profile
              </button>
        </div>
      </div>
      )}

      {/* Patching Tab */}
      {canViewActiveTab && activeTab === 'patching' && (
      <div className="card settings-patching-modern">
        <div className="settings-section">
          <h3>Fixture Patching</h3>
          <p className="settings-modern-tab-description settings-patching-description">
            Configure DMX fixtures and their addresses. Each fixture requires a profile (defines channels)
            and DMX address. Use tags to organize fixtures by location or type. Assign fixtures to
            dashboards to control their visibility. The Patch Viewer below shows the DMX channel layout.
          </p>

          {/* Filter Controls */}
          <div className="settings-patching-filter-panel" style={{ marginBottom: '20px', padding: '16px' }}>
            <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap', alignItems: 'flex-start' }}>
              <div className="form-group" style={{ marginBottom: 0, minWidth: '200px' }}>
                <label style={{ marginBottom: '4px' }}>Filter by Purpose</label>
                <select
                  value={fixtureTagFilter || 'all'}
                  onChange={(e) => setFixtureTagFilter(e.target.value)}
                  style={{ width: '100%' }}
                >
                  <option value="all">All Fixtures</option>
                  {allFixtureTags.map(tag => (
                    <option key={tag} value={tag}>{tag}</option>
                  ))}
                </select>
              </div>

              <div className="form-group" style={{ marginBottom: 0, minWidth: "200px" }}>
                <label style={{ marginBottom: "4px" }}>Filter by Dashboard</label>
                <select
                  value={fixtureDashboardFilter || "all"}
                  onChange={(e) => setFixtureDashboardFilter(e.target.value)}
                  style={{ width: "100%" }}
                >
                  <option value="all">All Dashboards</option>
                  {config?.showLayouts?.map(layout => (
                    <option key={layout.id} value={layout.id}>{layout.name}</option>
                  ))}
                </select>
              </div>

              <div className="checkbox-group" style={{ width: '100%' }}>
                <input
                  type="checkbox"
                  id="showUnassignedFixtures"
                  checked={showUnassignedFixtures}
                  onChange={(e) => setShowUnassignedFixtures(e.target.checked)}
                />
                <label htmlFor="showUnassignedFixtures" style={{ margin: 0, cursor: 'pointer' }}>
                  Show only unassigned to any dashboard
                </label>
              </div>
            </div>
          </div>

          {filteredFixtures.map((fixture) => {
                const profile = config.fixtureProfiles?.find(p => p.id === fixture.profileId);
                const isCollapsed = collapsedFixtures[fixture.id];

                // Calculate channel count from Control Blocks or legacy channels
                let channelCount = 0;
                if (profile?.controls) {
                  channelCount = profile.controls.reduce((sum, c) => sum + (c?.channelCount || 0), 0);
                } else if (profile?.channels) {
                  channelCount = profile.channels.length;
                }
                const endAddress = fixture.startAddress + channelCount - 1;
                // Footprint check uses the same channel count as the patch viewer / server output
                const footprintChannels = getProfileChannelCount(profile);
                const footprintOverflows = Number.isFinite(fixture.startAddress) &&
                  (fixture.startAddress < 1 || fixture.startAddress + footprintChannels - 1 > 512);
                const addressSummary = config.network.protocol === 'artnet'
                  ? `Net${fixture.artnetNet || 0}:Sub${fixture.artnetSubnet || 0}:U${fixture.artnetUniverse || 0}`
                  : `U${fixture.universe}`;
                const summary = `${profile?.name || 'No Profile'} • ${addressSummary} • Ch ${fixture.startAddress}${channelCount > 1 ? `-${endAddress}` : ''}`;

                return (
                  <div
                    key={fixture.id}
                    className="fixture-editor settings-modern-editor-card settings-patch-fixture-card"
                    style={{ position: 'relative', padding: isCollapsed ? '12px' : '16px' }}
                    draggable
                    onDragStart={(e) => handleFixtureDragStart(e, fixture.id)}
                    onDragOver={(e) => handleFixtureDragOver(e, fixture.id)}
                    onDrop={(e) => handleFixtureDrop(e, fixture.id)}
                  >
                    {/* Header row - always visible */}
                    <div>
                      <div className="settings-modern-editor-header" style={{ marginBottom: isCollapsed ? '8px' : 0 }}>
                        <div className="settings-modern-drag-handle" title="Drag to reorder">⋮⋮</div>
                        <span
                          {...collapseToggleProps(!isCollapsed, () => setCollapsedFixtures(prev => ({ ...prev, [fixture.id]: !prev[fixture.id] })), `${isCollapsed ? 'Expand' : 'Collapse'} fixture ${fixture.name}`)}
                          className="settings-modern-collapse-toggle"
                          style={{ transform: isCollapsed ? 'rotate(-90deg)' : 'rotate(0deg)' }}
                        >▼</span>
                        <input
                          type="text"
                          value={fixture.name}
                          onChange={(e) => updateFixture(fixture.id, 'name', e.target.value)}
                          onClick={(e) => e.stopPropagation()}
                          className="settings-modern-editor-name-input"
                        />
                        <button
                          className="btn btn-secondary btn-small"
                          onClick={() => openDuplicateModal(fixture.id)}
                          style={{ padding: '6px 10px', fontSize: '14px' }}
                          title="Duplicate Fixture"
                        >⧉</button>
                        <button
                          className="btn btn-danger btn-small"
                          onClick={() => removeFixture(fixture.id)}
                          style={{ padding: '8px 12px', fontSize: '18px', lineHeight: 1 }}
                          title="Delete"
                        >×</button>
                      </div>
                      {isCollapsed && (
                        <div className="settings-modern-editor-summary">{summary}</div>
                      )}
                    </div>

                    {/* Expanded content */}
                    {!isCollapsed && (
                    <>
                    {/* Row 1: Profile and Tags */}
                    <div style={{ display: 'flex', gap: '12px', marginTop: '12px', marginBottom: '12px' }}>
                      <div className="form-group" style={{ marginBottom: 0, flex: 1 }}>
                        <label>Profile</label>
                        <select
                          value={fixture.profileId || ''}
                          onChange={(e) => updateFixture(fixture.id, 'profileId', e.target.value)}
                        >
                          {(config.fixtureProfiles || []).map(p => (
                            <option key={p.id} value={p.id}>{p.name}</option>
                          ))}
                        </select>
                        <button
                          className="btn btn-secondary btn-small"
                          style={{ marginTop: '8px', width: '100%' }}
                          onClick={() => jumpToFixtureProfileEditor(fixture.profileId)}
                          disabled={!fixture.profileId}
                        >
                          Edit Fixture Profile
                        </button>
                      </div>

                      <div className="form-group" style={{ marginBottom: 0, flex: 1 }}>
                        <label>Purpose</label>
                        <input
                          key={`fixture-tags-${fixture.id}-${fixture.tags?.join(',') || 'empty'}`}
                          type="text"
                          defaultValue={fixture.tags?.[0] || ''}
                          onBlur={(e) => {
                            const purpose = e.target.value.trim();
                            updateFixture(fixture.id, 'tags', purpose ? [purpose] : []);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              const purpose = e.target.value.trim();
                              updateFixture(fixture.id, 'tags', purpose ? [purpose] : []);
                              e.target.blur();
                            }
                          }}
                          placeholder="e.g. Front Wash, Back Light"
                          style={{ width: '100%' }}
                        />
                      </div>
                    </div>

                    {/* Color Mode Dropdown (for RGB fixtures) */}
                    {(() => {
                      // Control-block profiles (RGB / RGBW) and legacy channel profiles
                      if (!profileHasRgb(profile)) return null;

                      return (
                        <div className="form-group" style={{ marginBottom: '12px' }}>
                          <label>Color Mode</label>
                          <select
                            value={fixture.colorMode || 'rgb'}
                            onChange={(e) => updateFixture(fixture.id, 'colorMode', e.target.value)}
                          >
                            <option value="rgb">RGB (Red/Green/Blue channels)</option>
                            <option value="hsv">HSV (Hue/Saturation/Brightness)</option>
                          </select>
                          <div style={{ fontSize: '10px', color: '#666', marginTop: '4px', fontStyle: 'italic' }}>
                            HSV mode eliminates color drift when using color wheels
                          </div>
                        </div>
                      );
                    })()}

                    {/* Dashboard Assignments */}
                    {config?.showLayouts && config.showLayouts.length > 0 && (
                      <div style={{ marginBottom: '12px', padding: '8px', background: '#252538', borderRadius: '4px', border: '1px solid #333' }}>
                        <div style={{ fontSize: '11px', color: '#888', marginBottom: '6px', fontWeight: '600' }}>Assign to Dashboards:</div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                          {config.showLayouts.map(dashboard => {
                            const fixtureSection = dashboard.sections?.find(s => s.type === 'static' && s.staticType === 'fixtures');
                            const isAssigned = fixtureSection?.items?.some(item => item.type === 'fixture' && item.id === fixture.id);

                            return (
                              <div key={dashboard.id} className="checkbox-group" style={{ marginBottom: 0 }}>
                                <input
                                  type="checkbox"
                                  id={`fixture-${fixture.id}-dashboard-${dashboard.id}`}
                                  checked={isAssigned || false}
                                  onChange={(e) => {
                                    const layoutIndex = config.showLayouts.findIndex(l => l.id === dashboard.id);
                                    const sectionIndex = config.showLayouts[layoutIndex].sections.findIndex(s => s.type === 'static' && s.staticType === 'fixtures');

                                    if (e.target.checked) {
                                      // Add to fixtures section
                                      if (sectionIndex >= 0) {
                                        addItemToSection(layoutIndex, sectionIndex, 'fixture', fixture.id);
                                      }
                                    } else {
                                      // Remove from ALL sections on this dashboard
                                      const newConfig = { ...config };
                                      newConfig.showLayouts[layoutIndex].sections.forEach(section => {
                                        section.items = section.items.filter(item => !(item.type === 'fixture' && item.id === fixture.id));
                                      });
                                      setConfig(newConfig);
                                    }
                                  }}
                                />
                                <label
                                  htmlFor={`fixture-${fixture.id}-dashboard-${dashboard.id}`}
                                  style={{
                                    fontSize: '12px',
                                    padding: '2px 6px',
                                    borderRadius: '3px',
                                    background: isAssigned ? (dashboard.backgroundColor || '#1a1a2e') : 'transparent',
                                    border: isAssigned ? '1px solid #4a90e2' : 'none',
                                    cursor: 'pointer'
                                  }}
                                >
                                  {dashboard.name}
                                </label>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Row 2: Universe/Address */}
                    <div style={{ display: 'flex', gap: '12px', marginBottom: '12px', flexWrap: 'wrap' }}>
                      {config.network.protocol === 'artnet' ? (
                        <>
                          <div className="form-group" style={{ width: '80px', marginBottom: 0 }}>
                            <label>Net</label>
                            <NumberField
                              min={0}
                              max={127}
                              value={fixture.artnetNet || 0}
                              onCommit={(value) => updateFixture(fixture.id, 'artnetNet', value)}
                            />
                          </div>
                          <div className="form-group" style={{ width: '80px', marginBottom: 0 }}>
                            <label>Subnet</label>
                            <NumberField
                              min={0}
                              max={15}
                              value={fixture.artnetSubnet || 0}
                              onCommit={(value) => updateFixture(fixture.id, 'artnetSubnet', value)}
                            />
                          </div>
                          <div className="form-group" style={{ width: '80px', marginBottom: 0 }}>
                            <label>Universe</label>
                            <NumberField
                              min={0}
                              max={15}
                              value={fixture.artnetUniverse || 0}
                              onCommit={(value) => updateFixture(fixture.id, 'artnetUniverse', value)}
                            />
                          </div>
                        </>
                      ) : (
                        <div className="form-group" style={{ width: '100px', marginBottom: 0 }}>
                          <label>Universe</label>
                          <NumberField
                            min={1}
                            max={63999}
                            value={fixture.universe}
                            onCommit={(value) => updateFixture(fixture.id, 'universe', value)}
                          />
                        </div>
                      )}
                      <div className="form-group" style={{ width: '120px', marginBottom: 0 }}>
                        <label>Start Address</label>
                        <NumberField
                          min={1}
                          max={512}
                          value={fixture.startAddress}
                          onCommit={(value) => updateFixture(fixture.id, 'startAddress', value)}
                          style={footprintOverflows ? { borderColor: '#e24a4a' } : undefined}
                          aria-invalid={footprintOverflows || undefined}
                        />
                      </div>
                    </div>
                    {footprintOverflows && (
                      <div role="alert" style={{ color: '#ff8a8a', fontSize: '12px', marginTop: '-4px', marginBottom: '12px' }}>
                        This fixture uses {footprintChannels} channels, so from address {fixture.startAddress} it would end at {fixture.startAddress + footprintChannels - 1}, past channel 512.
                        The highest valid start address is {Math.max(1, 512 - footprintChannels + 1)}.
                      </div>
                    )}

                    {profile && (
                      <div style={{ color: '#888', fontSize: '12px', marginBottom: '12px' }}>
                        Channels: {profile.controls ? (
                          // Control Blocks format
                          profile.controls.flatMap(control =>
                            // comp.offset is already absolute within the profile (same as server/dmxEngine.js)
                            (control?.components || []).map(comp => `${comp.name}: ${fixture.startAddress + comp.offset}`)
                          ).join(', ')
                        ) : profile.channels ? (
                          // Legacy channels format
                          profile.channels.map(ch => `${ch.name}: ${fixture.startAddress + ch.offset}`).join(', ')
                        ) : 'No channels defined'}
                      </div>
                    )}

                    </>
                    )}
                  </div>
                );
              })}

              <button className="btn btn-primary" onClick={addFixture} style={{ marginTop: '12px', fontSize: '24px', padding: '20px 40px' }}>
                + Add Fixture
              </button>

              {/* Patch Viewer */}
              <PatchViewer
                fixtures={config.fixtures}
                fixtureProfiles={config.fixtureProfiles}
                protocol={config.network?.protocol}
                onMoveFixture={moveFixtureToAddress}
              />
        </div>
      </div>
      )}

      {/* Show Layout Editor Tab */}
      {canViewActiveTab && activeTab === 'showlayout' && (
      <div className="card settings-layout-editor">
        <div className="settings-section">
          <h3>Dashboard Layout Editor</h3>
          <p className="settings-layout-editor-description">
            Create custom layouts that control what appears on the main lighting control page.
            Each layout can have its own branding, colors, and selection of looks/fixtures.
            Access layouts at <code>/home</code> or <code>/layout-name</code>.
          </p>

          {(config.showLayouts || []).map((layout, layoutIndex) => {
            const isCollapsed = collapsedLayouts[layout.id];

            return (
              <div
                key={layout.id}
                className="fixture-editor settings-layout-card"
                style={{
                  position: 'relative',
                  padding: isCollapsed ? '12px' : '16px',
                  marginBottom: '12px'
                }}
              >
                {/* Header row - always visible */}
                <div>
                  <div className="settings-layout-card-header" style={{ marginBottom: isCollapsed ? '8px' : 0 }}>
                    <span
                      {...collapseToggleProps(!isCollapsed, () => setCollapsedLayouts(prev => ({ ...prev, [layout.id]: !prev[layout.id] })), `${isCollapsed ? 'Expand' : 'Collapse'} dashboard ${layout.name}`)}
                      className="settings-layout-collapse-toggle"
                      style={{ transform: isCollapsed ? 'rotate(-90deg)' : 'rotate(0deg)' }}
                    >▼</span>
                    <input
                      type="text"
                      value={layout.name}
                      onChange={(e) => updateShowLayout(layoutIndex, 'name', e.target.value)}
                      onClick={(e) => e.stopPropagation()}
                      className="settings-layout-name-input"
                      style={{ flex: 1, minWidth: 0 }}
                    />
                    <div className="settings-layout-card-actions">
                      <button
                        className="btn btn-secondary btn-small"
                        onClick={() => duplicateShowLayout(layoutIndex)}
                        style={{ padding: '6px 10px', fontSize: '14px' }}
                        title="Duplicate Dashboard"
                      >⧉</button>
                      <button
                        className="btn btn-danger btn-small"
                        onClick={() => removeShowLayout(layoutIndex)}
                        style={{ padding: '8px 12px', fontSize: '18px', lineHeight: 1 }}
                        title="Delete Dashboard"
                      >×</button>
                    </div>
                  </div>
                  {isCollapsed && (
                    <div className="settings-layout-card-summary" style={{ paddingLeft: '32px' }}>
                      {(layout.sections || []).length} sections
                    </div>
                  )}
                </div>

                {/* Expanded content */}
                {!isCollapsed && (
                <>
                  {/* Layout Properties */}
                  <div className="settings-layout-panel settings-layout-properties-panel" style={{ marginTop: '16px' }}>
                    <h4 className="settings-layout-panel-title">Layout Properties</h4>

                    {/* Logo Upload */}
                    <div className="form-group">
                      <label>Logo Header</label>
                      <div className="settings-layout-inline-row">
                        <label className="btn btn-secondary btn-small" style={{ marginBottom: 0, cursor: 'pointer' }}>
                          Upload Image
                          <input
                            type="file"
                            accept="image/png,image/jpeg,image/jpg"
                            onChange={(e) => handleLogoUpload(layoutIndex, e)}
                            style={{ display: 'none' }}
                          />
                        </label>
                        {layout.logo && (
                          <>
                            <button
                              className="btn btn-danger btn-small"
                              onClick={() => updateShowLayout(layoutIndex, 'logo', null)}
                              style={{ marginBottom: 0 }}
                            >
                              Remove Logo
                            </button>
                            <img
                              src={layout.logo}
                              alt="Logo preview"
                              style={{ maxHeight: '40px', maxWidth: '200px', borderRadius: '4px' }}
                            />
                          </>
                        )}
                      </div>
                      <small>Displayed as banner above the title on main page (max 500KB)</small>
                    </div>

                    {/* Background Color */}
                    <div className="form-group">
                      <label>Background Color</label>
                      <div className="settings-layout-inline-row">
                        <input
                          type="color"
                          value={layout.backgroundColor || '#1a1a2e'}
                          onChange={(e) => updateShowLayout(layoutIndex, 'backgroundColor', e.target.value)}
                          className="settings-layout-color-picker"
                          style={{ width: '40px', height: '32px', cursor: 'pointer', padding: 0 }}
                        />
                        <input
                          type="text"
                          value={layout.backgroundColor || '#1a1a2e'}
                          onChange={(e) => updateShowLayout(layoutIndex, 'backgroundColor', e.target.value)}
                          className="settings-layout-color-input"
                          style={{ width: '90px', fontFamily: 'monospace', fontSize: '13px' }}
                        />
                        <button
                          className="btn btn-secondary btn-small"
                          onClick={() => updateShowLayout(layoutIndex, 'backgroundColor', '#1a1a2e')}
                          style={{ padding: '6px 10px', fontSize: '12px' }}
                        >
                          Default
                        </button>
                      </div>
                      <small>Main page background color</small>
                    </div>

                    {/* Show/Hide Options */}
                    <div className="form-group checkbox-group">
                      <input
                        type="checkbox"
                        id={`showName-${layout.id}`}
                        checked={layout.showName === true}
                        onChange={(e) => updateShowLayout(layoutIndex, 'showName', e.target.checked)}
                      />
                      <label htmlFor={`showName-${layout.id}`}>Show Layout Name</label>
                    </div>

                    <div className="form-group checkbox-group">
                      <input
                        type="checkbox"
                        id={`showBlackout-${layout.id}`}
                        checked={layout.showBlackoutButton !== false}
                        onChange={(e) => updateShowLayout(layoutIndex, 'showBlackoutButton', e.target.checked)}
                      />
                      <label htmlFor={`showBlackout-${layout.id}`}>Show Blackout Button</label>
                    </div>

                    <div className="form-group checkbox-group">
                      <input
                        type="checkbox"
                        id={`showConnectedUsers-${layout.id}`}
                        checked={layout.showConnectedUsers !== false}
                        onChange={(e) => updateShowLayout(layoutIndex, 'showConnectedUsers', e.target.checked)}
                      />
                      <label htmlFor={`showConnectedUsers-${layout.id}`}>Show Connected Users</label>
                    </div>

                    <div className="form-group checkbox-group">
                      <input
                        type="checkbox"
                        id={`lockEdits-${layout.id}`}
                        checked={layout.lockEdits === true}
                        onChange={(e) => updateShowLayout(layoutIndex, 'lockEdits', e.target.checked)}
                      />
                      <label htmlFor={`lockEdits-${layout.id}`}>Lock Edits for Controller/Viewer</label>
                    </div>

                    {config.showLayouts && config.showLayouts.length > 1 && (
                      <div className="form-group checkbox-group">
                        <input
                          type="checkbox"
                          id={`showReturnToMenuButton-${layout.id}`}
                          checked={layout.showReturnToMenuButton !== false}
                          onChange={(e) => updateShowLayout(layoutIndex, 'showReturnToMenuButton', e.target.checked)}
                        />
                        <label htmlFor={`showReturnToMenuButton-${layout.id}`}>Show Return to Menu Button</label>
                      </div>
                    )}
                  </div>

                  {/* Dashboard URL and QR Code */}
                  <div className="settings-layout-panel" style={{ marginTop: '16px' }}>
                    <h4 className="settings-layout-panel-title">Dashboard Access</h4>

                    <div className="form-group">
                      <label>Dashboard URL</label>
                      <div className="settings-layout-inline-row">
                        <input
                          type="text"
                          value={`${window.location.origin}/dashboard/${layout.urlSlug}`}
                          readOnly
                          className="settings-layout-url-input"
                          style={{ flex: 1, fontFamily: 'monospace', fontSize: '12px' }}
                        />
                        <button
                          className="btn btn-secondary btn-small"
                          onClick={() => handleCopyDashboardUrl(layout.id, `${window.location.origin}/dashboard/${layout.urlSlug}`)}
                          style={{ padding: '8px 12px', fontSize: '12px' }}
                        >
                          {copyStatus?.layoutId === layout.id && copyStatus.ok ? 'Copied' : 'Copy'}
                        </button>
                      </div>
                      {copyStatus?.layoutId === layout.id && !copyStatus.ok && (
                        <div role="alert" style={{ color: '#ff8a8a', fontSize: '12px', marginTop: '4px' }}>
                          Could not copy automatically. Select the URL above and copy it manually.
                        </div>
                      )}
                      <small>Direct link to this dashboard</small>
                    </div>

                    {/* QR Code for each network interface */}
                    {networkInterfaces.length > 0 && (
                      <div style={{ marginTop: '12px' }}>
                        <label className="settings-layout-inline-label">QR Codes</label>
                        <div className="settings-layout-qr-grid">
                          {networkInterfaces.map((iface) => (
                            <div
                              key={iface.address}
                              className="settings-layout-qr-card"
                            >
                              <div style={{ fontSize: '11px', fontWeight: '600', marginBottom: '6px', color: '#888' }}>
                                {iface.name}
                              </div>
                              <div style={{ background: 'white', padding: '8px', borderRadius: '4px', display: 'inline-block' }}>
                                <QRCodeCanvas
                                  value={getQRCodeURL(iface.address, layout.urlSlug)}
                                  size={100}
                                  level="M"
                                />
                              </div>
                              <div style={{ fontSize: '10px', color: '#666', marginTop: '4px', fontFamily: 'monospace' }}>
                                {getQRCodeURL(iface.address, layout.urlSlug)}
                              </div>
                              <button
                                onClick={() => downloadQRCode(iface.address, layout.urlSlug)}
                                style={{
                                  marginTop: '6px',
                                  padding: '4px 8px',
                                  fontSize: '10px',
                                  background: '#4ae24a',
                                  color: '#000',
                                  border: 'none',
                                  borderRadius: '4px',
                                  cursor: 'pointer',
                                  fontWeight: '600'
                                }}
                              >
                                Download
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Dashboard Users */}
                  <div className="settings-layout-panel" style={{ marginTop: '16px' }}>
                    <h4 className="settings-layout-panel-title">Users with Access</h4>
                    <p style={{ fontSize: '12px', color: '#888', marginBottom: '12px' }}>
                      Manage which users can access this dashboard. Click a user to change their role.
                    </p>

                    {config.clients && config.clients.filter(client => {
                      // User has access if they have explicit dashboard access OR dashboard doesn't require explicit access
                      const hasExplicitAccess = client.dashboardAccess && client.dashboardAccess[layout.id];
                      const dashboardAllowsAll = !layout.accessControl?.requireExplicitAccess;
                      return hasExplicitAccess || dashboardAllowsAll;
                    }).length > 0 ? (
                      <div className="settings-layout-user-list">
                        {config.clients.filter(client => {
                          const hasExplicitAccess = client.dashboardAccess && client.dashboardAccess[layout.id];
                          const dashboardAllowsAll = !layout.accessControl?.requireExplicitAccess;
                          return hasExplicitAccess || dashboardAllowsAll;
                        }).map((client) => {
                          const shortId = (client.shortId || client.id.substring(0, 6).toUpperCase());
                          const isActive = activeClients.some(ac => ac.id === client.id);
                          // Use explicit dashboard role if set, otherwise use dashboard's default role
                          const isLocalServer = client.lastIp === '127.0.0.1' ||
                            client.lastIp === '::1' ||
                            client.lastIp === '::ffff:127.0.0.1' ||
                            client.nickname === 'Server';
                          const dashboardRole = client.dashboardAccess?.[layout.id] ||
                            (client.role === 'editor' ? 'editor' : (client.role !== 'viewer' ? client.role : (layout.accessControl?.defaultRole || 'viewer')));
                          const disableRoleEdit = isLocalServer || (role === 'moderator' && (dashboardRole === 'editor' || client.role === 'editor'));
                          const roleEditTitle = isLocalServer
                            ? 'Local server role is fixed.'
                            : (role === 'moderator' && (dashboardRole === 'editor' || client.role === 'editor') ? 'Moderators cannot edit editor roles.' : undefined);

                          return (
                            <div
                              key={client.id}
                              className={`settings-layout-user-row ${isActive ? 'is-active' : ''}`}
                              style={{ fontSize: '12px' }}
                            >
                              <div
                                style={{
                                  width: '6px',
                                  height: '6px',
                                  borderRadius: '50%',
                                  background: isActive ? '#4ae24a' : '#666',
                                  flexShrink: 0
                                }}
                              />
                              <span style={{ fontWeight: '600', flex: 1 }}>
                                {client.nickname || shortId}
                                {client.dashboardPendingRequests?.[layout.id] && (
                                  <span style={{ fontSize: '10px', color: '#e2904a', marginLeft: '8px', fontStyle: 'italic' }}>
                                    (requesting access)
                                  </span>
                                )}
                              </span>

                              {client.dashboardPendingRequests?.[layout.id] ? (
                                // Show approve/deny buttons if there's a pending request for this dashboard
                                <div style={{ display: 'flex', gap: '6px' }}>
                                  <button
                                    className="btn btn-primary"
                                    onClick={() => {
                                      runClientAction('Failed to approve access request', `/api/dashboards/${layout.id}/clients/${client.id}/approve`, { method: 'POST' });
                                    }}
                                    style={{
                                      padding: '4px 10px',
                                      fontSize: '11px',
                                      background: '#4ae24a',
                                      color: '#000',
                                      border: 'none',
                                      borderRadius: '3px',
                                      cursor: 'pointer'
                                    }}
                                  >
                                    Approve
                                  </button>
                                  <button
                                    className="btn btn-danger"
                                    onClick={() => {
                                      runClientAction('Failed to deny access request', `/api/dashboards/${layout.id}/clients/${client.id}/deny`, { method: 'POST' });
                                    }}
                                    style={{
                                      padding: '4px 10px',
                                      fontSize: '11px',
                                      background: '#e24a4a',
                                      color: '#fff',
                                      border: 'none',
                                      borderRadius: '3px',
                                      cursor: 'pointer'
                                    }}
                                  >
                                    Deny
                                  </button>
                                </div>
                              ) : (
                                // Show role selector if no pending request
                                <select
                                  value={dashboardRole}
                                  disabled={disableRoleEdit}
                                  title={roleEditTitle}
                                  onChange={(e) => changeDashboardRole(layout.id, client.id, e.target.value)}
                                  style={{
                                    padding: '4px 6px',
                                    fontSize: '11px',
                                    background: '#1a1a2e',
                                    border: '1px solid #333',
                                    borderRadius: '3px',
                                    color: '#f0f0f0',
                                    cursor: disableRoleEdit ? 'not-allowed' : 'pointer',
                                    opacity: disableRoleEdit ? 0.5 : 1
                                  }}
                                >
                                  <option value="viewer">Viewer</option>
                                  <option value="controller">Controller</option>
                                  <option value="moderator">Moderator</option>
                                  <option value="editor">Editor</option>
                                </select>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="settings-layout-empty-note" style={{ fontSize: '12px', fontStyle: 'italic', padding: '8px' }}>
                        No users have access to this dashboard yet.
                      </p>
                    )}
                  </div>

                  {/* Sections Configuration */}
                  <div className="settings-layout-sections-wrap" style={{ marginTop: '16px' }}>
                    <h4 className="settings-layout-panel-title">Sections</h4>
                    <p className="settings-layout-section-description">
                      Sections organize your layout. Static sections (Looks/Fixtures) can only contain their type. Custom sections can mix any items.
                    </p>

                    {/* Sections List */}
                    {(layout.sections || [])
                      .sort((a, b) => a.order - b.order)
                      .map((section, sectionIndex) => {
                        const isStatic = section.type === 'static';

                        return (
                          <div
                            key={section.id}
                            draggable
                            onDragStart={(e) => handleSectionDragStart(e, layoutIndex, sectionIndex)}
                            onDragOver={(e) => handleSectionDragOver(e, layoutIndex, sectionIndex)}
                            onDrop={(e) => handleSectionDrop(e, layoutIndex, sectionIndex)}
                            className={`settings-layout-section-card ${isStatic ? 'is-static' : 'is-custom'}`}
                          >
                            {/* Section Header */}
                            <div className="settings-layout-section-header">
                              <div className="settings-layout-drag-handle">☰</div>
                              <input
                                type="text"
                                value={section.name}
                                onChange={(e) => updateSection(layoutIndex, sectionIndex, 'name', e.target.value)}
                                disabled={isStatic}
                                className="settings-layout-section-name-input"
                              />
                              {!isStatic && (
                                <button
                                  className="btn btn-danger btn-small settings-layout-section-remove-btn"
                                  onClick={() => removeSection(layoutIndex, sectionIndex)}
                                  title="Delete Section"
                                >×</button>
                              )}
                            </div>

                            {/* Add Item Dropdown - for both custom and static sections */}
                            <div className="settings-layout-section-add-wrap">
                              <select
                                onChange={(e) => {
                                  const value = e.target.value;
                                  if (value === 'all:looks') {
                                    config.looks.forEach(look => {
                                      if (!section.items.find(i => i.type === 'look' && i.id === look.id)) {
                                        addItemToSection(layoutIndex, sectionIndex, 'look', look.id);
                                      }
                                    });
                                  } else if (value === 'all:fixtures') {
                                    config.fixtures.forEach(fixture => {
                                      if (!section.items.find(i => i.type === 'fixture' && i.id === fixture.id)) {
                                        addItemToSection(layoutIndex, sectionIndex, 'fixture', fixture.id);
                                      }
                                    });
                                  } else {
                                    const [type, id] = value.split(':');
                                    if (type && id) {
                                      addItemToSection(layoutIndex, sectionIndex, type, id);
                                    }
                                  }
                                  e.target.value = '';
                                }}
                                className="settings-layout-section-add-select"
                              >
                                <option value="">+ Add Item to Section...</option>
                                {/* For static sections, only show relevant type */}
                                {isStatic && section.staticType === 'looks' && (
                                  <>
                                    <option value="all:looks" style={{ fontWeight: 'bold' }}>➕ Add All Looks</option>
                                    <optgroup label="Looks">
                                      {config.looks.map(look => (
                                        <option key={look.id} value={`look:${look.id}`}>
                                          {look.name}
                                        </option>
                                      ))}
                                    </optgroup>
                                  </>
                                )}
                                {isStatic && section.staticType === 'fixtures' && (
                                  <>
                                    <option value="all:fixtures" style={{ fontWeight: 'bold' }}>➕ Add All Fixtures</option>
                                    <optgroup label="Fixtures">
                                      {config.fixtures.map(fixture => (
                                        <option key={fixture.id} value={`fixture:${fixture.id}`}>
                                          {fixture.name}
                                        </option>
                                      ))}
                                    </optgroup>
                                  </>
                                )}
                                {/* For custom sections, show everything */}
                                {!isStatic && (
                                  <>
                                    <option value="all:looks" style={{ fontWeight: 'bold' }}>➕ Add All Looks</option>
                                    <option value="all:fixtures" style={{ fontWeight: 'bold' }}>➕ Add All Fixtures</option>
                                    <optgroup label="Looks">
                                      {config.looks.map(look => (
                                        <option key={look.id} value={`look:${look.id}`}>
                                          {look.name}
                                    </option>
                                  ))}
                                </optgroup>
                                <optgroup label="Fixtures">
                                  {config.fixtures.map(fixture => (
                                    <option key={fixture.id} value={`fixture:${fixture.id}`}>
                                      {fixture.name}
                                    </option>
                                  ))}
                                </optgroup>
                                  </>
                                )}
                              </select>
                            </div>

                            {/* Items in Section */}
                            <div className="settings-layout-items-list">
                              {section.items.length === 0 && (
                                <p className="settings-layout-items-empty">
                                  No items in this section
                                </p>
                              )}
                              {section.items
                                .sort((a, b) => a.order - b.order)
                                .map((item, itemIndex) => {
                                  let itemName = '';
                                  let itemType = item.type;

                                  if (item.type === 'look') {
                                    const look = config.looks.find(l => l.id === item.id);
                                    itemName = look?.name || `Look ${item.id}`;
                                  } else {
                                    const fixture = config.fixtures.find(f => f.id === item.id);
                                    itemName = fixture?.name || `Fixture ${item.id}`;
                                  }

                                  return (
                                    <div
                                      key={item.id}
                                      draggable
                                      onDragStart={(e) => handleSectionItemDragStart(e, layoutIndex, sectionIndex, itemIndex)}
                                      onDragOver={(e) => handleSectionItemDragOver(e, layoutIndex, sectionIndex, itemIndex)}
                                      onDrop={(e) => handleSectionItemDrop(e, layoutIndex, sectionIndex, itemIndex)}
                                      className={`settings-layout-item-row ${itemType === 'look' ? 'is-look' : 'is-fixture'}`}
                                    >
                                      <div className="settings-layout-item-drag">☰</div>
                                      <span className={`settings-layout-item-type ${itemType === 'look' ? 'is-look' : 'is-fixture'}`}>
                                        {itemType}
                                      </span>
                                      <span className="settings-layout-item-name">
                                        {itemName}
                                      </span>
                                      {/* UI mode dropdown for look items */}
                                      {item.type === 'look' && (
                                        <select
                                          value={item.lookUiMode || 'slider'}
                                          onChange={(e) => updateSectionItem(layoutIndex, sectionIndex, item.id, 'lookUiMode', e.target.value)}
                                          className="settings-layout-item-select"
                                          title="Look UI Mode"
                                        >
                                          <option value="slider">Slider</option>
                                          <option value="toggle">Toggle</option>
                                          <option value="radio">Radio</option>
                                        </select>
                                      )}
                                      {/* Display Mode dropdown for RGB fixtures */}
                                      {item.type === 'fixture' && (() => {
                                        const fixture = config.fixtures.find(f => f.id === item.id);
                                        const profile = config.fixtureProfiles?.find(p => p.id === fixture?.profileId);

                                        // RGB fixture: RGB / RGBW control block, or legacy red+green+blue channels
                                        if (!profileHasRgb(profile)) return null;

                                        return (
                                          <select
                                            value={item.displayMode || 'sliders'}
                                            onChange={(e) => updateSectionItem(layoutIndex, sectionIndex, item.id, 'displayMode', e.target.value)}
                                            className="settings-layout-item-select"
                                            title="Display Mode"
                                          >
                                            <option value="sliders">Sliders</option>
                                            <option value="colorwheel">Wheel</option>
                                          </select>
                                        );
                                      })()}

                                      <button
                                        className="btn btn-danger btn-small settings-layout-item-remove-btn"
                                        onClick={() => removeItemFromSection(layoutIndex, sectionIndex, itemIndex)}
                                        title="Remove from Section"
                                      >×</button>
                                    </div>
                                  );
                                })}
                            </div>
                          </div>
                        );
                      })}

                    <button
                      className="btn btn-secondary btn-small"
                      onClick={() => addSection(layoutIndex)}
                      style={{ marginTop: '8px' }}
                    >
                      + Add Custom Section
                    </button>
                  </div>
                </>
                )}
              </div>
            );
          })}

          <button className="btn btn-primary" onClick={addShowLayout} style={{ marginTop: '12px', fontSize: '24px', padding: '20px 40px' }}>
            + Add Dashboard
          </button>
        </div>
      </div>
      )}

      {/* Cue List Tab */}
      {canViewActiveTab && activeTab === 'cuelist' && (
      <div className="card">
        <div className="settings-section">
          <h3>Cue List</h3>
          {!config?.cueLists?.length && (
            <div style={{ color: '#aaa', fontSize: '14px' }}>No cue lists are configured.</div>
          )}

          {config?.cueLists?.length > 0 && (
            <>
              <div className="form-group" style={{ maxWidth: '420px', marginBottom: '16px' }}>
                <label>Select Cue List</label>
                <select
                  value={selectedCueList?.id || ''}
                  onChange={(e) => setSelectedCueListId(e.target.value)}
                >
                  {config.cueLists.map((cueList) => (
                    <option key={cueList.id} value={cueList.id}>
                      {cueList.name}
                    </option>
                  ))}
                </select>
              </div>

              {selectedCueList && (
                <div
                  style={{
                    border: '1px solid #3f4f6a',
                    borderRadius: '10px',
                    padding: '14px',
                    background: '#1c2236',
                    maxWidth: '520px'
                  }}
                >
                  <div style={{ fontSize: '14px', fontWeight: 700, color: '#dce9ff', marginBottom: '10px' }}>
                    Keyboard Shortcuts
                  </div>
                  <div className="form-group checkbox-group">
                    <input
                      type="checkbox"
                      id="cue-shortcut-spacebar-go"
                      checked={selectedCueList.shortcuts?.enableSpacebarGo !== false}
                      onChange={(e) => updateCueShortcutSetting('enableSpacebarGo', e.target.checked)}
                    />
                    <label htmlFor="cue-shortcut-spacebar-go">Enable Spacebar GO</label>
                  </div>
                  <div className="form-group checkbox-group">
                    <input
                      type="checkbox"
                      id="cue-shortcut-shift-spacebar-fast-go"
                      checked={selectedCueList.shortcuts?.enableShiftSpacebarFastGo === true}
                      onChange={(e) => updateCueShortcutSetting('enableShiftSpacebarFastGo', e.target.checked)}
                    />
                    <label htmlFor="cue-shortcut-shift-spacebar-fast-go">Enable Shift-Spacebar Fast GO</label>
                  </div>
                  <div className="form-group checkbox-group" style={{ marginBottom: '6px' }}>
                    <input
                      type="checkbox"
                      id="cue-shortcut-option-spacebar-back-pause"
                      checked={selectedCueList.shortcuts?.enableOptionSpacebarBackPause === true}
                      onChange={(e) => updateCueShortcutSetting('enableOptionSpacebarBackPause', e.target.checked)}
                    />
                    <label htmlFor="cue-shortcut-option-spacebar-back-pause">Enable Option-Spacebar for Back/Pause</label>
                  </div>
                  <div className="form-group" style={{ marginTop: '12px', marginBottom: '8px' }}>
                    <label htmlFor="cue-default-new-transition-time-input">Default New Cue Transition Time (seconds)</label>
                    <input
                      id="cue-default-new-transition-time-input"
                      type="number"
                      min={0}
                      step={1}
                      value={Number.isFinite(Number(selectedCueList.defaultNewCueTransitionTime))
                        ? Math.max(0, Math.round(Number(selectedCueList.defaultNewCueTransitionTime)))
                        : 5}
                      onChange={(e) => updateDefaultNewCueTransitionTimeSetting(e.target.value)}
                    />
                  </div>
                  <small style={{ color: '#9fb0cc' }}>
                    These shortcuts apply when a Cue List section is visible on a dashboard and text inputs are not focused.
                  </small>
                </div>
              )}
            </>
          )}
        </div>
      </div>
      )}

      {/* Export / Import Tab */}
      {canViewActiveTab && activeTab === 'export' && (
        <div className="card">
          <div className="settings-section">
            <h3>Project Files</h3>
            <p style={{ color: '#888', marginBottom: '24px' }}>
              Save this dashboard project to a <code>.dmxd</code> file or load a previously saved project file. App-level preferences such as connected clients and local server settings are not included.
            </p>

            <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap' }}>
              <div style={{ flex: '1', minWidth: '250px' }}>
                <h4 style={{ marginBottom: '12px' }}>Save Project File</h4>
                <p style={{ fontSize: '14px', color: '#aaa', marginBottom: '12px' }}>
                  Download the current project as a portable <code>.dmxd</code> file.
                </p>
                <button
                  className="btn btn-primary"
                  onClick={() => {
                    const project = {
                      fixtureProfiles: config?.fixtureProfiles || [],
                      fixtures: config?.fixtures || [],
                      looks: config?.looks || [],
                      cueLists: config?.cueLists || [],
                      showLayouts: config?.showLayouts || [],
                      ...(config?.activeLayoutId ? { activeLayoutId: config.activeLayoutId } : {})
                    };
                    if (config?.network) {
                      project.network = config.network;
                    }
                    const projectDocument = {
                      format: 'dmx-dashboard-project',
                      version: 1,
                      exportedAt: new Date().toISOString(),
                      project
                    };
                    const dataStr = JSON.stringify(projectDocument, null, 2);
                    const dataBlob = new Blob([dataStr], { type: 'application/json' });
                    const url = URL.createObjectURL(dataBlob);
                    const link = document.createElement('a');
                    link.href = url;
                    link.download = `dmx-dashboard-${new Date().toISOString().split('T')[0]}.dmxd`;
                    link.click();
                    URL.revokeObjectURL(url);
                  }}
                >
                  📥 Save Project File
                </button>
              </div>

              <div style={{ flex: '1', minWidth: '250px' }}>
                <h4 style={{ marginBottom: '12px' }}>Open Project File</h4>
                <p style={{ fontSize: '14px', color: '#aaa', marginBottom: '12px' }}>
                  Load a saved project file. This will replace the current fixtures, looks, cue lists, layouts, and network output settings.
                </p>
                <label className="btn btn-secondary" style={{ cursor: 'pointer', display: 'inline-block' }}>
                  📤 Open Project File
                  <input
                    type="file"
                    accept=".dmxd,.json"
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      const file = e.target.files[0];
                      if (file) {
                        const reader = new FileReader();
                        reader.onload = (event) => {
                          try {
                            const parsed = JSON.parse(event.target.result);
                            if (window.confirm('This will replace the current project loaded in the app. Are you sure?')) {
                              requestJson('/api/config/import', jsonPost(parsed))
                                .then((result) => {
                                  if (result?.config) {
                                    setConfig(result.config);
                                  }
                                  alert('Project file loaded successfully!');
                                  window.location.reload();
                                })
                                .catch(err => {
                                  console.error('Failed to save imported project:', err);
                                  alert(`The project file was not loaded: ${err.message}`);
                                });
                            }
                          } catch (err) {
                            alert('Invalid project file. Please check the file and try again.');
                            console.error('Project import error:', err);
                          }
                        };
                        reader.readAsText(file);
                      }
                      e.target.value = ''; // Reset file input
                    }}
                  />
                </label>
              </div>
            </div>

            <div style={{ marginTop: '24px' }}>
              <h4 style={{ marginBottom: '12px' }}>Reset to Defaults</h4>
              <p style={{ fontSize: '14px', color: '#aaa', marginBottom: '12px' }}>
                This will restore the app to its default settings and reload the page.
              </p>
              <button
                className="btn btn-danger"
                onClick={() => {
                  if (window.confirm('Reset all settings to defaults? This cannot be undone.')) {
                    requestJson('/api/config/reset', { method: 'POST' })
                      .then(() => {
                        alert('Settings reset to defaults.');
                        window.location.reload();
                      })
                      .catch(err => {
                        console.error('Failed to reset config:', err);
                        alert(`Reset failed: ${err.message}`);
                      });
                  }
                }}
              >
                ♻️ Reset to Defaults
              </button>
            </div>

            <div style={{ marginTop: '32px', padding: '16px', background: '#1a2a3a', borderRadius: '8px', borderLeft: '4px solid #4a90e2' }}>
              <h4 style={{ marginTop: 0, marginBottom: '8px' }}>⚠️ Important Notes</h4>
              <ul style={{ marginBottom: 0, paddingLeft: '20px', color: '#aaa' }}>
                <li><code>.dmxd</code> project files include fixture profiles, fixtures, looks, cue lists, layouts, and network output settings.</li>
                <li>Project files do not include connected clients, local passcodes, or Electron app preferences.</li>
                <li>Opening a project file replaces the current project loaded in the app.</li>
                <li>Use <strong>File &gt; Save</strong>, <strong>Save As</strong>, <strong>Open Project...</strong>, and <strong>Load Demo</strong> in the desktop app for the normal workflow.</li>
              </ul>
            </div>
          </div>
        </div>
      )}

        </div>{/* End Tab Content */}
      </div>{/* End Main Layout */}

      <ConnectedUsers
        activeClients={activeClients}
        show={true}
        dashboardId={selectedDashboard !== 'global'
          ? selectedDashboard
          : (lastDashboardSelection || config?.showLayouts?.[0]?.id || null)}
        defaultRole={(selectedDashboard !== 'global'
          ? config?.showLayouts?.find(layout => layout.id === selectedDashboard)?.accessControl?.defaultRole
          : config?.showLayouts?.find(layout => layout.id === lastDashboardSelection)?.accessControl?.defaultRole) || null}
      />
    </div>
  );
};

export default SettingsPage;
