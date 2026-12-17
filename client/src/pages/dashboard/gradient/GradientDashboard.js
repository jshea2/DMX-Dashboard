import React, { useMemo, useState } from 'react';
import { LOOK_COLOR_MAP } from '../useDashboardController';
import { buildFixtureCard } from '../fixtureCard';
import FixtureDetail from '../../FixtureDetail';
import { WarpDefs, Smear, Blobs, Icon } from '../../../theme/Smear';
import { DIM_PALETTE, derivePalette, fixtureColor, targetsPalette, paletteStyle, fillGradient } from '../../../theme/palette';
import { useDragLevel } from './useDragLevel';
import { useLookActions } from './useLookActions';
import { Sheet } from './Sheet';
import gradientLogo from '../../../assets/gradient-logo.png';
import { selectLayoutItems } from './layout';
import { LookSheet, NewLookSheet, LookEditor } from './LookSheets';
import { CueDock, CueListView, GoToCueSheet, AddCueSheet, CueSheet } from './CueViews';

const NO_COLOUR = '#8a8a93';

// One look: drag across it to bring it up, tap it for full or off.
function LookTile({ look, level, palette, readOnly, onLevel, onMore }) {
  const { shown, handlers } = useDragLevel({
    value: level,
    disabled: readOnly,
    onChange: (v) => onLevel(look.id, v),
    onTap: () => { if (!readOnly) onLevel(look.id, level > 0 ? 0 : 100); }
  });
  const on = shown > 0;
  return (
    <div
      className={`g-lk g-grain ${on ? 'g-on' : ''} ${readOnly ? 'g-ro' : ''}`}
      style={{ ...paletteStyle(palette), '--v': `${shown}%` }}
      role="slider"
      tabIndex={0}
      aria-label={`${look.name || 'Look'} level`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={shown}
      aria-disabled={readOnly || undefined}
      {...handlers}
    >
      <div className="g-clip"><Blobs seed={look.id} /></div>
      <span className="g-nm">{look.name || 'Untitled look'}</span>
      <span className="g-pc g-x">{shown}</span>
      {onMore && (
        <button type="button" className="g-more" data-nodrag aria-label={`Options for ${look.name || 'look'}`} onClick={() => onMore(look.id)}>
          <Icon.more />
        </button>
      )}
    </div>
  );
}

// One light: drag across it to set it by hand, tap it for its full controls.
function LightRow({ fixture, card, level, colour, source, hold, readOnly, onOpen }) {
  const canDrag = card.sliderAvailable && !readOnly;
  const { shown, handlers } = useDragLevel({
    value: level,
    disabled: !canDrag,
    onChange: (v) => {
      if (card.intensityChannelName) card.handleIntensityChange(v);
      else if (card.rgbHsv) card.handleBrightnessChange(card.rgbHsv.h, card.rgbHsv.s, v);
    },
    onTap: () => onOpen(fixture.id)
  });
  const on = shown > 0;
  const name = fixture.name || fixture.id;
  return (
    <div
      className={`g-row g-grain ${on ? 'g-on' : ''}`}
      style={{ '--v': `${shown}%` }}
      role="slider"
      tabIndex={0}
      aria-label={`${name} level. Press Enter for all controls.`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={shown}
      aria-valuetext={`${shown}, ${source}`}
      {...handlers}
    >
      <div className="g-fill" style={{ background: fillGradient(colour || NO_COLOUR) }} />
      {hold > 0 && <i className="g-hold" style={{ left: `${hold}%` }} />}
      <div className="g-tx">
        <b>{name}</b>
        <span>{source}</span>
      </div>
      <span className="g-pc g-x">{shown}</span>
      {card.showToggle && (
        <button
          type="button"
          className={`g-pw ${on ? 'g-on' : ''}`}
          data-nodrag
          disabled={readOnly}
          aria-label={on ? `Turn ${name} off` : `Turn ${name} on`}
          onClick={card.handleToggle}
        >
          <Icon.power />
        </button>
      )}
    </div>
  );
}

const roleLetter = { editor: 'Editor', moderator: 'Moderator', controller: 'Controller', viewer: 'Viewer' };

function PeopleSheet({ clients, dashboardId, defaultRole, onClose }) {
  return (
    <Sheet title="Connected" subtitle={`${clients.length} ${clients.length === 1 ? 'device' : 'devices'} on this dashboard`} onClose={onClose}>
      <div>
        {clients.map((client) => {
          let role = client.role;
          if (client.role !== 'editor') {
            if (dashboardId && client.dashboardAccess?.[dashboardId]) role = client.dashboardAccess[dashboardId];
            else if (client.role === 'viewer' && dashboardId && defaultRole) role = defaultRole;
          }
          return (
            <div className="g-li" key={client.id}>
              <div className="g-l"><b>{client.nickname || client.shortId}</b></div>
              <span className="g-tag">{roleLetter[role] || role}</span>
            </div>
          );
        })}
      </div>
    </Sheet>
  );
}

const GradientDashboard = ({ controller }) => {
  const {
    config, activeLayout, state, connected, role, shortId, requestAccess, activeClients, isEditorAnywhere, dashboardRole,
    configLoadError, setConfigLoadError, fetchConfigData, dashboardError, setDashboardError, navigate, urlSlug,
    handleBlackout, handleLookChange, handleClearAllLooks, handleClearAllFixtures, handleRecordLook, recordingLook,
    canEditSectionLayout, canRecordLooks, getActiveLooksForFixture, getDisplayedChannelValue, getFixtureChannelNames,
    showCuePage, setShowCuePage, showGoToCueModal, showAddCueModal, activeCue, cuePlayback
  } = controller;

  const lookActions = useLookActions(controller);
  const [openFixtureId, setOpenFixtureId] = useState(null);
  const [lookMenuId, setLookMenuId] = useState(null);
  const [editingLookId, setEditingLookId] = useState(null);
  const [showNewLook, setShowNewLook] = useState(false);
  const [showPeople, setShowPeople] = useState(false);
  const [cueMenuId, setCueMenuId] = useState(null);

  const profilesById = useMemo(() => {
    const map = {};
    (config?.fixtureProfiles || []).forEach((profile) => { if (profile?.id) map[profile.id] = profile; });
    return map;
  }, [config?.fixtureProfiles]);

  // The fixed layout: every look and every light this dashboard lists, in its saved order.
  const { looks, fixtures, hasCueSection } = useMemo(
    () => selectLayoutItems(activeLayout, config),
    [activeLayout, config]
  );

  // A look's colours come from the lights it holds, so there is nothing to pick by hand.
  const lookPalettes = useMemo(() => {
    const map = {};
    (config?.looks || []).forEach((look) => {
      if (look?.id) map[look.id] = targetsPalette(look.targets, config?.fixtures, profilesById, LOOK_COLOR_MAP[look.color]);
    });
    return map;
  }, [config?.looks, config?.fixtures, profilesById]);

  if (!config || !activeLayout) {
    return (
      <div className="g-app">
        <div className="g-pad" style={{ paddingTop: 48 }}>
          <h1 className="g-x" style={{ color: 'var(--g-accent)', fontSize: 24 }}>
            {configLoadError ? 'Could not load the dashboard' : 'Loading'}
          </h1>
          {configLoadError && (
            <div className="g-note g-err" role="alert">
              <div><b>The server did not answer</b><span>{configLoadError}</span></div>
              <button type="button" className="g-k" onClick={() => { setConfigLoadError(''); fetchConfigData(); }}>Try again</button>
            </div>
          )}
        </div>
      </div>
    );
  }

  const isViewer = dashboardRole === 'viewer';
  const blackout = Boolean(state.blackout);
  const lookNames = {};
  (config.looks || []).forEach((look) => { if (look?.id) lookNames[look.id] = look.name || 'Untitled look'; });

  // What each light is doing right now. buildFixtureCard is the same code Classic's cards use.
  const lights = fixtures.map((fixture) => {
    const profile = profilesById[fixture.profileId];
    const card = buildFixtureCard(controller, fixture, profile);
    if (!card) return null;
    const level = Math.round(Math.max(0, Math.min(100, Number(card.brightnessValue) || 0)));
    const shownValues = {};
    getFixtureChannelNames(profile).forEach((channel) => { shownValues[channel] = getDisplayedChannelValue(fixture.id, channel); });
    const colour = fixtureColor(profile, shownValues).color;

    // When a light is set by hand under running looks, mark where the looks would have it.
    let hold = 0;
    if (card.isFixtureOverridden) {
      const channels = card.intensityChannelName
        ? [card.intensityChannelName]
        : [card.redComp?.name, card.greenComp?.name, card.blueComp?.name].filter(Boolean);
      (config.looks || []).forEach((look) => {
        const lookLevel = Number(state.looks?.[look?.id]) || 0;
        if (lookLevel <= 0) return;
        channels.forEach((channel) => {
          hold = Math.max(hold, lookLevel * (Number(look.targets?.[fixture.id]?.[channel]) || 0));
        });
      });
      hold = Math.round(Math.min(100, hold));
    }

    const fromLooks = getActiveLooksForFixture(fixture.id).map((l) => lookNames[l.id]).filter(Boolean);
    let source;
    if (blackout) source = level > 0 ? 'Held by blackout' : 'Off';
    else if (card.isCueOverridden) source = 'Set by hand, over the cue';
    else if (card.isFixtureOverridden) source = hold > 0 ? `Set by hand, looks hold ${hold}` : 'Set by hand';
    else if (fromLooks.length > 0) source = `From ${fromLooks.join(', ')}`;
    else if (card.hasActiveCueForFixture && activeCue) source = `From cue ${activeCue.number ?? ''}`.trim();
    else source = level > 0 ? 'Set by hand' : 'Off';

    return { fixture, card, level, colour, hold, source };
  }).filter(Boolean);

  const lit = lights.filter((l) => l.level > 0);
  const stagePalette = blackout ? null : derivePalette(lit.map((l) => ({ level: l.level, color: l.colour || NO_COLOUR })));
  const brightest = lit.reduce((m, l) => Math.max(m, l.level), 0);
  const smearOpacity = stagePalette ? 0.35 + 0.65 * (brightest / 100) : 0.14;

  let status;
  if (!connected) status = 'Not connected. Trying again.';
  else if (blackout) status = 'Blackout is on. Nothing is being sent.';
  else if (lights.length === 0) status = 'No lights on this dashboard yet';
  else status = lit.length === 0 ? 'All lights off' : `${lit.length} of ${lights.length} ${lights.length === 1 ? 'light' : 'lights'} on`;

  const canOpenSettings = activeLayout.showSettingsButton !== false
    && (isEditorAnywhere || dashboardRole === 'moderator' || role === 'moderator');
  const openSettings = () => navigate(isEditorAnywhere ? '/settings' : '/settings?tab=users', { state: { fromDashboard: urlSlug } });
  const showPeoplePill = activeLayout.showConnectedUsers !== false && Array.isArray(activeClients) && activeClients.length > 0;

  const anyLookUp = looks.some((look) => (Number(state.looks?.[look.id]) || 0) > 0);
  const menuLook = lookMenuId ? looks.find((l) => l.id === lookMenuId) : null;
  const editingLook = editingLookId ? looks.find((l) => l.id === editingLookId) : null;
  const openFixture = openFixtureId ? fixtures.find((f) => f.id === openFixtureId) : null;
  const cueMode = hasCueSection && showCuePage;
  const cueOnStage = Boolean(activeCue && cuePlayback?.status !== 'stopped');

  return (
    <div className={`g-app ${hasCueSection ? 'g-has-dock' : ''} ${blackout ? 'g-bo' : ''}`}>
      <WarpDefs />
      <header className="g-hero g-grain">
        <Smear palette={stagePalette || DIM_PALETTE} opacity={smearOpacity} />
        <div className="g-hero-fade" />
        <div className="g-hero-bar">
          <img className="g-hero-logo" src={activeLayout.logo || gradientLogo} alt="" />
          <div className="g-hero-tt">
            <h1>{activeLayout.showName === false && activeLayout.logo ? '' : (activeLayout.name || 'DMX Dashboard')}</h1>
            <p role="status">{status}</p>
          </div>
          {activeLayout.showReturnToMenuButton === true && (
            <button type="button" className="g-pill g-ic" onClick={() => navigate('/dashboard')} aria-label="All dashboards">
              <Icon.menu /><span className="g-lb">Dashboards</span>
            </button>
          )}
          {showPeoplePill && (
            <button type="button" className="g-pill" onClick={() => setShowPeople(true)} aria-label={`${activeClients.length} connected. Show who.`}>
              <Icon.person />{activeClients.length}
            </button>
          )}
          {canOpenSettings && (
            <button type="button" className="g-pill g-ic" onClick={openSettings} aria-label={isEditorAnywhere ? 'Settings' : 'Users and access'}>
              <Icon.settings /><span className="g-lb">{isEditorAnywhere ? 'Settings' : 'Users'}</span>
            </button>
          )}
          {activeLayout.showBlackoutButton !== false && (
            <button type="button" className={`g-pill ${blackout ? 'g-hot' : ''}`} onClick={handleBlackout} disabled={isViewer} aria-pressed={blackout}>
              {blackout ? 'Restore' : 'Blackout'}
            </button>
          )}
        </div>
      </header>

      <main className="g-pad">
        {dashboardError && (
          <div className="g-note g-err" role="alert">
            <div><b>{dashboardError}</b></div>
            <button type="button" className="g-link" onClick={() => setDashboardError('')}>Dismiss</button>
          </div>
        )}
        {isViewer && (
          <div className="g-note">
            <div><b>Viewing only</b><span>You can watch but not change anything. Your ID is {shortId}.</span></div>
            <button type="button" className="g-k g-primary" onClick={() => requestAccess(activeLayout.id)}>Ask for control</button>
          </div>
        )}

        {hasCueSection && (
          <div className="g-segc" role="tablist" aria-label="View" style={{ marginTop: 14 }}>
            <button type="button" role="tab" aria-selected={!cueMode} className={!cueMode ? 'g-on' : ''} onClick={() => setShowCuePage(false)}>Controls</button>
            <button type="button" role="tab" aria-selected={cueMode} className={cueMode ? 'g-on' : ''} onClick={() => setShowCuePage(true)}>Cue list</button>
          </div>
        )}

        {cueMode ? (
          <CueListView controller={controller} fixtures={config.fixtures} profilesById={profilesById} onMore={setCueMenuId} />
        ) : (
          <>
            {(looks.length > 0 || canEditSectionLayout) && (
              <section aria-label="Looks">
                <div className="g-sechd">
                  <h2 className="g-sec g-x">Looks</h2>
                  {!isViewer && anyLookUp && (
                    <button type="button" className="g-link" onClick={() => handleClearAllLooks(looks.map((l) => l.id))}>Clear all</button>
                  )}
                </div>
                <div className="g-looks">
                  {looks.map((look) => (
                    <LookTile
                      key={look.id}
                      look={look}
                      level={Math.round((Number(state.looks?.[look.id]) || 0) * 100)}
                      palette={lookPalettes[look.id]}
                      readOnly={isViewer}
                      onLevel={handleLookChange}
                      onMore={(canEditSectionLayout || canRecordLooks) ? setLookMenuId : null}
                    />
                  ))}
                  {canEditSectionLayout && (
                    <button type="button" className="g-lk g-newlk" onClick={() => setShowNewLook(true)}>New look</button>
                  )}
                </div>
              </section>
            )}

            <section aria-label="Lights">
              <div className="g-sechd">
                <h2 className="g-sec g-x">Lights</h2>
                {!isViewer && lights.length > 0 && (
                  <button type="button" className="g-link" onClick={() => handleClearAllFixtures(lights.map((l) => l.fixture.id))}>Clear all</button>
                )}
              </div>
              {lights.length === 0 ? (
                <p className="g-empty">
                  This dashboard has no lights on it. Patch fixtures in Settings, then add them to this dashboard.
                </p>
              ) : (
                <div className="g-rows">
                  {lights.map((l) => (
                    <LightRow key={l.fixture.id} {...l} readOnly={isViewer} onOpen={setOpenFixtureId} />
                  ))}
                </div>
              )}
            </section>
          </>
        )}
      </main>

      {hasCueSection && <CueDock controller={controller} cueOnStage={cueOnStage} />}

      {openFixture && (
        <Sheet title={openFixture.name || openFixture.id} subtitle={lights.find((l) => l.fixture.id === openFixture.id)?.source} onClose={() => setOpenFixtureId(null)} wide className="g-fx">
          <FixtureDetail fixtureId={openFixture.id} dashboardId={activeLayout.id} embedded onClose={() => setOpenFixtureId(null)} />
        </Sheet>
      )}
      {menuLook && (
        <LookSheet
          look={menuLook}
          palette={lookPalettes[menuLook.id]}
          actions={lookActions}
          canEdit={canEditSectionLayout}
          canRecord={canRecordLooks}
          recording={recordingLook === menuLook.id}
          recordFailed={Boolean(dashboardError)}
          onRecord={() => handleRecordLook(menuLook.id)}
          onEditLights={() => { setEditingLookId(menuLook.id); setLookMenuId(null); }}
          onClose={() => setLookMenuId(null)}
        />
      )}
      {editingLook && (
        <LookEditor
          look={editingLook}
          controller={controller}
          profilesById={profilesById}
          actions={lookActions}
          onClose={() => setEditingLookId(null)}
        />
      )}
      {showNewLook && (
        <NewLookSheet lights={lights} actions={lookActions} onClose={() => setShowNewLook(false)} />
      )}
      {showPeople && (
        <PeopleSheet
          clients={activeClients || []}
          dashboardId={activeLayout.id}
          defaultRole={activeLayout.accessControl?.defaultRole}
          onClose={() => setShowPeople(false)}
        />
      )}
      {showGoToCueModal && <GoToCueSheet controller={controller} />}
      {showAddCueModal && <AddCueSheet controller={controller} />}
      {cueMenuId && <CueSheet controller={controller} cueId={cueMenuId} onClose={() => setCueMenuId(null)} />}
    </div>
  );
};

export default GradientDashboard;
