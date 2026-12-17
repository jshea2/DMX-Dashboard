import React from 'react';
import Slider from '../../components/Slider';
import ColorWheel from '../../components/ColorWheel';
import ConnectedUsers from '../../components/ConnectedUsers';
import dashboardLogo from '../../assets/dashboard-logo.png';
import { buildFixtureCard } from './fixtureCard';
import { LOOK_COLOR_MAP, LOOK_COLORS, CUE_ACCENT_COLOR } from './useDashboardController';

// The original dashboard markup, unchanged. All state and handlers come from useDashboardController.
const ClassicDashboard = ({ controller }) => {
  const {
    navigate, urlSlug, state, connected, role, shortId, requestAccess, activeClients, isEditorAnywhere,
    config, configLoadError, setConfigLoadError, dashboardError, setDashboardError, activeLayout,
    recordingLook, recordingCueId, setSelectedCueId, cueNumberDrafts, setCueNumberDrafts, cueNameDrafts,
    setCueNameDrafts, cueFadeDrafts, setCueFadeDrafts, goToCueInput, setGoToCueInput, addCueNumberInput,
    setAddCueNumberInput, addCueNameInput, setAddCueNameInput, showGoToCueModal, setShowGoToCueModal,
    showAddCueModal, setShowAddCueModal, showCuePage, setShowCuePage, editingCueId, setEditingCueId,
    cueUiError, setCueUiError, cueTransitionProgress, dashboardRole, showFixtureEditor,
    fixtureEditorSectionName, fixtureEditorDraft, fixtureEditorSaving, fixtureEditorError, showLookEditor,
    lookEditorSectionName, lookEditorDraft, lookEditorSaving, lookEditorError, cueListScrollContainerRef,
    canEditSectionLayout, canRecordLooks, canControlCues, canRecordCues, isCompactCueLayout,
    isMobileCueLayout, activeCueList, cuePlayback, activeCueIndex, activeCue, selectedCueIndex, selectedCue,
    hasActiveCueOverrides, isCueTransitioning, cueGoButtonLabel, setCueRowRef, toggleFixtureProfileLink,
    fetchConfigData, handleBlackout, goToSettingsTab, closeFixtureSectionEditor, openFixtureSectionEditor,
    updateFixtureDraftName, moveFixtureDraftItem, saveFixtureSectionEditor, closeLookSectionEditor,
    lookEditorFixtureDefinitions, openLookSectionEditor, updateLookDraftField, updateLookDraftTarget,
    toggleLookDraftExpanded, moveLookDraftItem, addLookToEditor, removeLookFromEditor, captureLookFromEditor,
    saveLookSectionEditor, handleLookChange, handleLookToggleButton, handleLookRadioButton, handleRecordLook,
    handleClearAllLooks, handleClearAllFixtures, goCueHome, handleCueGo, handleCuePauseOrBack,
    openGoToCueModal, openAddCueModal, goToCueByNumber, recordCue, updateActiveCue, addCueToActiveList,
    saveCueEdits, deleteCue,
  } = controller;

  if (!config || !activeLayout) {
    return (
      <div className="app dashboard-modern">
        <div className="header dashboard-modern-header">
          <h1>{configLoadError ? 'Could not load dashboard' : 'Loading...'}</h1>
        </div>
        {configLoadError && (
          <div className="card" role="alert" style={{ background: '#321a1a', border: '1px solid #8a3a3a' }}>
            <p style={{ margin: '0 0 12px 0', fontSize: '15px', color: '#ffbfbf' }}>
              Failed to load the configuration from the server: {configLoadError}
            </p>
            <button
              className="btn btn-primary"
              onClick={() => {
                setConfigLoadError('');
                fetchConfigData();
              }}
            >
              Retry
            </button>
          </div>
        )}
      </div>
    );
  }

  const orderedSections = (activeLayout.sections || [])
    .slice()
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const visibleSections = orderedSections.filter(section => section && section.visible !== false);
  const cueSection = visibleSections.find(section => section.type === 'static' && section.staticType === 'cues');
  const hasCueSection = Boolean(cueSection);
  const sectionsToRender = showCuePage
    ? visibleSections.filter(section => section.type === 'static' && section.staticType === 'cues')
    : visibleSections.filter(section => !(section.type === 'static' && section.staticType === 'cues'));
  const cueList = activeCueList;
  const hasCueEntries = Boolean(cueList && cueList.cues.length > 0);
  const formatCueSeconds = (secondsValue) => {
    const safeSeconds = Number.isFinite(Number(secondsValue)) ? Math.max(0, Number(secondsValue)) : 0;
    const rounded = Math.round(safeSeconds * 10) / 10;
    const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
    return `${text}s`;
  };
  const activeCueFadeTimeSeconds = Number.isFinite(Number(activeCue?.fadeTime))
    ? Math.max(0, Number(activeCue.fadeTime))
    : 0;
  const selectedCueFadeTimeSeconds = Number.isFinite(Number(selectedCue?.fadeTime))
    ? Math.max(0, Number(selectedCue.fadeTime))
    : 0;
  const activeCueLabel = activeCue && cuePlayback.status !== 'stopped'
    ? `${activeCue.number || activeCueIndex + 1} | ${activeCue.name || `Cue ${activeCueIndex + 1}`} • ${formatCueSeconds(activeCueFadeTimeSeconds)}`
    : `Cue Out • ${formatCueSeconds(0)}`;
  const selectedCueLabel = selectedCue
    ? `${selectedCue.number || selectedCueIndex + 1} | ${selectedCue.name || `Cue ${selectedCueIndex + 1}`} • ${formatCueSeconds(selectedCueFadeTimeSeconds)}`
    : `-- • ${formatCueSeconds(0)}`;
  const cueTransitionProgressNormalized = Math.max(0, Math.min(1, Number(cueTransitionProgress) || 0));
  const showCueCardTransitionFill = cueTransitionProgressNormalized > 0
    && (isCueTransitioning || cuePlayback.status === 'paused');
  const cueTransitionFillWidthPercent = cueTransitionProgressNormalized * 100;
  const canOpenSettings = activeLayout?.showSettingsButton !== false
    && (isEditorAnywhere || dashboardRole === 'moderator' || role === 'moderator');
  const cueRefreshIcon = (
    <svg className="cue-btn-svg-icon cue-btn-svg-refresh" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M3 12a9 9 0 0 1 15.35-6.36" />
      <path d="M21 12a9 9 0 0 1-15.35 6.36" />
      <path d="M18.35 5.64V9.5h3.85" />
      <path d="M5.65 18.36V14.5H1.8" />
    </svg>
  );
  const cueSearchIcon = (
    <svg className="cue-btn-svg-icon cue-btn-svg-search" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <circle cx="11" cy="11" r="5.5" />
      <path d="m15.5 15.5 4 4" />
    </svg>
  );

  return (
    <div className={`app dashboard-modern ${state.blackout ? 'blackout-active' : ''} ${hasCueSection ? 'dashboard-has-cue-dock' : ''} ${showCuePage ? 'dashboard-cue-page-open' : ''}`}>
      <div className="header dashboard-modern-header">
        <div className="dashboard-modern-brand">
          {activeLayout.logo ? (
            <img
              src={activeLayout.logo}
              alt="Logo"
              className="dashboard-modern-logo dashboard-modern-logo-default"
            />
          ) : (
            <img
              src={dashboardLogo}
              alt="DMX Dashboard"
              className="dashboard-modern-logo dashboard-modern-logo-default"
            />
          )}
          {activeLayout.showName && (
            <h1>{activeLayout.name}</h1>
          )}
        </div>
        <div className="dashboard-modern-header-actions">
          {activeLayout.showBlackoutButton !== false && (
            <button
              className={`blackout-btn ${state.blackout ? 'active' : ''}`}
              onClick={handleBlackout}
              disabled={dashboardRole === 'viewer'}
              style={{
                opacity: dashboardRole === 'viewer' ? 0.5 : 1,
                cursor: dashboardRole === 'viewer' ? 'not-allowed' : 'pointer'
              }}
            >
              {state.blackout ? 'Restore' : 'Blackout'}
            </button>
          )}
          {canOpenSettings && (
            <button
              className="dashboard-modern-settings-btn"
              onClick={() => {
                if (isEditorAnywhere) {
                  navigate('/settings', { state: { fromDashboard: urlSlug } });
                  return;
                }
                navigate('/settings?tab=users', { state: { fromDashboard: urlSlug } });
              }}
              title={isEditorAnywhere ? 'Settings' : 'Users and Access'}
              aria-label={isEditorAnywhere ? 'Open settings' : 'Open users and access'}
            >
              <span className="dashboard-modern-settings-icon" aria-hidden="true">
                {isEditorAnywhere ? '⚙' : '👤'}
              </span>
            </button>
          )}
        </div>
      </div>

      {!connected && (
        <div className="card" style={{ background: '#6c4a00', marginBottom: '16px' }}>
          <p style={{ margin: 0, fontSize: '16px' }}>⚠ Disconnected - Reconnecting...</p>
        </div>
      )}

      {dashboardError && (
        <div
          className="card"
          role="alert"
          style={{
            background: '#321a1a',
            border: '1px solid #8a3a3a',
            marginBottom: '16px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '16px'
          }}
        >
          <p style={{ margin: 0, fontSize: '14px', color: '#ffbfbf' }}>{dashboardError}</p>
          <button
            className="btn btn-small"
            onClick={() => setDashboardError('')}
            style={{ padding: '6px 12px', fontSize: '12px', marginBottom: 0, flexShrink: 0 }}
          >
            Dismiss
          </button>
        </div>
      )}

      {dashboardRole === 'viewer' && (
        <div className="card" style={{ background: '#2a2a4a', marginBottom: '16px', border: '2px solid #4a90e2' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '16px' }}>
            <div>
              <p style={{ margin: 0, fontSize: '16px', fontWeight: '600', color: '#4a90e2' }}>
                Viewing Only
              </p>
              <p style={{ margin: '4px 0 0 0', fontSize: '13px', color: '#888' }}>
                User ID: {shortId}
              </p>
            </div>
            <button
              className="btn btn-primary"
              onClick={() => requestAccess(activeLayout?.id)}
              style={{
                background: '#4a90e2',
                color: '#fff',
                padding: '10px 20px',
                whiteSpace: 'nowrap'
              }}
            >
              Request Access
            </button>
          </div>
        </div>
      )}

      {sectionsToRender.map(section => {
        // Get visible items from this section
        const visibleItems = (section.items || [])
          .slice()
          .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
        const isCueSection = section.type === 'static' && section.staticType === 'cues';

        if (!isCueSection && visibleItems.length === 0) return null;

        // Determine if this is a looks-only, fixtures-only, or cues section
        const hasLooks = visibleItems.some(item => item.type === 'look');
        const hasFixtures = visibleItems.some(item => item.type === 'fixture');
        const isLooksOnly = hasLooks && !hasFixtures;
        const isFixturesOnly = hasFixtures && !hasLooks;
        const sectionIcon = isFixturesOnly ? '💡' : (isLooksOnly ? '✦' : null);
        const cueList = activeCueList;

        return (
          <div key={section.id} className={`card ${isCueSection ? 'cue-page-card' : ''}`}>
            <div className={`dashboard-section-header ${isCueSection ? 'cue-header' : 'standard-header'}`} style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'nowrap',
              gap: '0',
              marginBottom: '16px'
            }}>
              <div className="dashboard-section-title-wrap" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                {sectionIcon && (
                  <span
                    className={`dashboard-section-icon ${isFixturesOnly ? 'fixtures' : 'looks'}`}
                    title={isFixturesOnly ? 'Fixtures section' : 'Looks section'}
                    aria-hidden="true"
                  >
                    {sectionIcon}
                  </span>
                )}
                <h2 style={{ margin: 0 }}>{section.name}</h2>
                {canEditSectionLayout && isFixturesOnly && (
                  <button
                    className="fixture-card-action btn btn-small section-edit-btn"
                    onClick={() => openFixtureSectionEditor(section)}
                    style={{
                      padding: '5px 9px',
                      fontSize: '12px',
                      lineHeight: 1,
                      cursor: 'pointer',
                      marginBottom: 0
                    }}
                    title="Edit fixture names and order"
                    aria-label="Edit fixture names and order"
                  >
                    ✎
                  </button>
                )}
                {canEditSectionLayout && isLooksOnly && (
                  <button
                    className="fixture-card-action btn btn-small section-edit-btn"
                    onClick={() => openLookSectionEditor(section)}
                    style={{
                      padding: '5px 9px',
                      fontSize: '12px',
                      lineHeight: 1,
                      cursor: 'pointer',
                      marginBottom: 0
                    }}
                    title="Edit looks"
                    aria-label="Edit looks"
                  >
                    ✎
                  </button>
                )}
              </div>
              {!isCueSection && section.showClearButton && (() => {
                const fixtureItems = visibleItems.filter(item => item.type === 'fixture');
                const lookItems = visibleItems.filter(item => item.type === 'look');

                return (
                  <button
                    className="btn btn-small dashboard-section-clear-btn"
                    onClick={() => {
                      if (isLooksOnly) {
                        handleClearAllLooks(lookItems.map(item => item.id));
                      } else if (isFixturesOnly) {
                        handleClearAllFixtures(fixtureItems.map(item => item.id));
                      }
                    }}
                    style={{ padding: '8px 14px', fontSize: '13px', marginBottom: 0 }}
                  >
                    {isFixturesOnly ? 'Clear All' : 'Clear'}
                  </button>
                );
              })()}
            </div>

            {isCueSection ? (
              <div className="cue-page-content" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                {!cueList && (
                  <div style={{ padding: '12px', border: '1px solid #444', borderRadius: '8px', color: '#aaa', fontSize: '13px' }}>
                    No cue list is assigned to this dashboard.
                  </div>
                )}
                {cueList && (
                  <>
                    <div className="cue-page-toolbar">
                      <div className="cue-page-meta">
                        <div className="cue-page-list-name">{cueList.name}</div>
                        <div className={`cue-page-active-label ${activeCue && cuePlayback.status !== 'stopped' ? 'is-active' : ''}`}>
                          {activeCue && cuePlayback.status !== 'stopped'
                            ? `Active Cue: ${activeCue.number || activeCueIndex + 1} | ${activeCue.name || `Cue ${activeCueIndex + 1}`} • ${formatCueSeconds(activeCueFadeTimeSeconds)}`
                            : 'Active Cue: Cue Out'}
                        </div>
                      </div>
                      <div className="cue-page-primary-actions">
                        <button
                          className="dashboard-cue-action-btn cue-page-action-btn back"
                          onClick={handleCuePauseOrBack}
                          disabled={!canControlCues || cueList.cues.length === 0}
                        >
                          <span className="cue-btn-icon" aria-hidden="true">{isCueTransitioning ? '⏸' : '⏮'}</span>
                          <span className="cue-btn-text">{isCueTransitioning ? 'Pause' : 'Back'}</span>
                        </button>
                        <button
                          className="dashboard-cue-action-btn cue-page-action-btn go"
                          onClick={handleCueGo}
                          disabled={!canControlCues || cueList.cues.length === 0}
                        >
                          <span className="cue-btn-icon" aria-hidden="true">▶</span>
                          <span className="cue-btn-text">{cueGoButtonLabel}</span>
                        </button>
                      </div>
                    </div>
                    <div className="cue-page-secondary-actions">
                        <button
                          className="dashboard-cue-action-btn cue-page-action-btn cue-out"
                          onClick={goCueHome}
                          disabled={!canControlCues}
                        >
                          <span className="cue-btn-icon cue-btn-icon-out" aria-hidden="true">OUT</span>
                          <span className="cue-btn-text">Cue Out</span>
                        </button>
                        <button
                          className="dashboard-cue-action-btn cue-page-action-btn go-to-cue"
                          onClick={openGoToCueModal}
                          disabled={!canControlCues || cueList.cues.length === 0}
                        >
                          <span className="cue-btn-icon" aria-hidden="true">{cueSearchIcon}</span>
                          <span className="cue-btn-text">Go to Cue</span>
                        </button>
                        <button
                          className="dashboard-cue-action-btn cue-page-action-btn update"
                          onClick={updateActiveCue}
                          disabled={!canRecordCues || !activeCue || !hasActiveCueOverrides}
                        >
                          <span className="cue-btn-icon" aria-hidden="true">{cueRefreshIcon}</span>
                          <span className="cue-btn-text">Update Active Cue</span>
                        </button>
                        <button
                          className="dashboard-cue-action-btn cue-page-action-btn add"
                          onClick={openAddCueModal}
                          disabled={!canRecordCues}
                        >
                          <span className="cue-btn-icon" aria-hidden="true">＋</span>
                          <span className="cue-btn-text">Add Cue</span>
                        </button>
                    </div>
                    {cueUiError && (
                      <div
                        style={{
                          padding: '9px 10px',
                          borderRadius: '8px',
                          border: '1px solid #8a3a3a',
                          background: '#321a1a',
                          color: '#ffbfbf',
                          fontSize: '12px'
                        }}
                      >
                        {cueUiError}
                      </div>
                    )}

                    {cueList.cues.length === 0 ? (
                      <div style={{ padding: '12px', border: '1px solid #444', borderRadius: '8px', color: '#aaa', fontSize: '13px' }}>
                        No cues yet. Add a cue and record values.
                      </div>
                    ) : (
                      <div className="cue-page-list-shell">
                        <div
                          ref={cueListScrollContainerRef}
                          className="cue-page-list-scroll"
                          style={{
                            height: isCompactCueLayout
                              ? (isMobileCueLayout ? 'clamp(240px, 42vh, 330px)' : 'clamp(300px, 46vh, 390px)')
                              : '430px'
                          }}
                        >
                          {cueList.cues.map((cue, cueIndex) => {
                          const isActiveCue = activeCueIndex === cueIndex && cuePlayback.status !== 'stopped';
                          const isSelectedCue = selectedCue?.id === cue.id;
                          const isPausedCue = isActiveCue && cuePlayback.status === 'paused';
                          const canEditCue = canRecordCues;
                          const isEditingCue = editingCueId === cue.id;
                          const cueNumberValue = Object.prototype.hasOwnProperty.call(cueNumberDrafts, cue.id)
                            ? cueNumberDrafts[cue.id]
                            : String(cue.number ?? '');
                          const cueNameValue = Object.prototype.hasOwnProperty.call(cueNameDrafts, cue.id)
                            ? cueNameDrafts[cue.id]
                            : String(cue.name ?? '');
                          const cueFadeValue = Object.prototype.hasOwnProperty.call(cueFadeDrafts, cue.id)
                            ? cueFadeDrafts[cue.id]
                            : String(Number.isFinite(Number(cue.fadeTime)) ? cue.fadeTime : 0);
                          // Rows that are not being edited always show the saved value.
                          const cueSavedFadeValue = String(Number.isFinite(Number(cue.fadeTime)) ? cue.fadeTime : 0);
                          const showTransitionFill = isActiveCue
                            && cueTransitionProgress > 0
                            && (isCueTransitioning || isPausedCue);
                          const cueStatusLabel = isActiveCue
                            ? (cuePlayback.status === 'paused' ? 'PAUSED' : (isCueTransitioning ? 'TRANSITIONING' : 'ACTIVE'))
                            : (isSelectedCue ? 'SELECTED' : '');

                          return (
                            <div
                              key={cue.id}
                              ref={(node) => setCueRowRef(cue.id, node)}
                              onClick={() => setSelectedCueId(cue.id)}
                              className={`cue-page-row ${isActiveCue ? 'is-active' : ''} ${isSelectedCue ? 'is-selected' : ''}`}
                              style={{
                                position: 'relative',
                                overflow: 'hidden',
                                padding: isMobileCueLayout ? '8px' : '8px 10px',
                                flexShrink: 0,
                                borderRadius: '10px',
                                border: `1px solid ${isActiveCue ? '#2d7df6' : (isSelectedCue ? 'rgba(130, 150, 180, 0.55)' : 'rgba(83, 107, 149, 0.38)')}`,
                                background: isActiveCue
                                  ? 'linear-gradient(140deg, rgba(27, 67, 143, 0.86) 0%, rgba(20, 45, 95, 0.9) 100%)'
                                  : 'linear-gradient(140deg, rgba(17, 35, 69, 0.9) 0%, rgba(12, 26, 53, 0.92) 100%)',
                                cursor: 'pointer'
                              }}
                            >
                              {showTransitionFill && (
                                <div
                                  style={{
                                    position: 'absolute',
                                    top: 0,
                                    left: 0,
                                    bottom: 0,
                                    width: `${Math.max(0, Math.min(1, cueTransitionProgress)) * 100}%`,
                                    transition: isCueTransitioning ? 'width 0.1s linear' : 'none',
                                    background: 'linear-gradient(90deg, rgba(123,183,255,0.16), rgba(123,183,255,0.35))',
                                    animation: isCueTransitioning ? 'cueTransitionFillPulse 1s ease-in-out infinite' : 'none',
                                    pointerEvents: 'none'
                                  }}
                                />
                              )}

                              <div
                                style={{
                                  position: 'relative',
                                  zIndex: 1,
                                  display: 'grid',
                                  gridTemplateColumns: isCompactCueLayout
                                    ? `${isMobileCueLayout ? '74px' : '84px'} minmax(0, 1fr)`
                                    : '84px minmax(140px, 1fr) minmax(132px, auto) minmax(120px, auto) auto',
                                  gridTemplateAreas: isCompactCueLayout
                                    ? '"number name" "status status" "time time" "actions actions"'
                                    : 'none',
                                  alignItems: 'center',
                                  gap: '8px'
                                }}
                              >
                                {isEditingCue ? (
                                  <input
                                    type="text"
                                    value={cueNumberValue}
                                    onChange={(e) => setCueNumberDrafts(prev => ({ ...prev, [cue.id]: e.target.value }))}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') {
                                        e.preventDefault();
                                        saveCueEdits(cue.id);
                                      }
                                    }}
                                    onClick={(e) => e.stopPropagation()}
                                    disabled={!canEditCue}
                                    style={{
                                      width: isMobileCueLayout ? '74px' : '84px',
                                      gridArea: isCompactCueLayout ? 'number' : undefined,
                                      background: '#111b35',
                                      border: '1px solid #3a4d76',
                                      borderRadius: '4px',
                                      color: '#e7f0ff',
                                      padding: '6px 8px',
                                      fontSize: '13px',
                                      opacity: canEditCue ? 1 : 0.6
                                    }}
                                  />
                                ) : (
                                  <span style={{
                                    display: 'inline-block',
                                    width: isMobileCueLayout ? '74px' : '84px',
                                    gridArea: isCompactCueLayout ? 'number' : undefined,
                                    background: '#111b35',
                                    border: '1px solid #3a4d76',
                                    borderRadius: '4px',
                                    color: '#e7f0ff',
                                    padding: '6px 8px',
                                    fontSize: '13px',
                                    boxSizing: 'border-box'
                                  }}>
                                    {cue.number || cueIndex + 1}
                                  </span>
                                )}

                                {isEditingCue ? (
                                  <input
                                    type="text"
                                    value={cueNameValue}
                                    onChange={(e) => setCueNameDrafts(prev => ({ ...prev, [cue.id]: e.target.value }))}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') {
                                        e.preventDefault();
                                        saveCueEdits(cue.id);
                                      }
                                    }}
                                    onClick={(e) => e.stopPropagation()}
                                    disabled={!canEditCue}
                                    style={{
                                      width: '100%',
                                      gridArea: isCompactCueLayout ? 'name' : undefined,
                                      background: '#111b35',
                                      border: '1px solid #3a4d76',
                                      borderRadius: '4px',
                                      color: '#f0f0f0',
                                      padding: '6px 8px',
                                      fontSize: '14px',
                                      opacity: canEditCue ? 1 : 0.6
                                    }}
                                  />
                                ) : (
                                  <span style={{
                                    gridArea: isCompactCueLayout ? 'name' : undefined,
                                    fontSize: '14px',
                                    color: '#f0f0f0',
                                    minWidth: 0,
                                    whiteSpace: 'nowrap',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis'
                                  }}>
                                    {cue.name || `Cue ${cueIndex + 1}`}
                                  </span>
                                )}

                                <span style={{
                                  gridArea: isCompactCueLayout ? 'status' : undefined,
                                  fontSize: '11px',
                                  color: cueStatusLabel ? '#d2e7ff' : 'transparent',
                                  letterSpacing: '0.5px',
                                  textAlign: isCompactCueLayout ? 'left' : 'center',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  justifyContent: isCompactCueLayout ? 'flex-start' : 'center',
                                  minHeight: '24px'
                                }}>
                                  {cueStatusLabel ? (
                                    <span style={{
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      justifyContent: 'center',
                                      minHeight: '24px',
                                      padding: '0 10px',
                                      borderRadius: '999px',
                                      background: isActiveCue ? 'rgba(52, 112, 215, 0.75)' : 'rgba(120, 140, 170, 0.42)',
                                      border: isActiveCue ? '1px solid rgba(120, 176, 255, 0.72)' : '1px solid rgba(148, 165, 193, 0.46)',
                                      color: '#d9e9ff',
                                      fontWeight: 700,
                                      letterSpacing: '0.4px'
                                    }}>
                                      {cueStatusLabel}
                                    </span>
                                  ) : null}
                                </span>

                                {isEditingCue ? (
                                  <div style={{
                                    gridArea: isCompactCueLayout ? 'time' : undefined,
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: isCompactCueLayout ? 'flex-start' : 'flex-start',
                                    gap: '6px',
                                    minWidth: 0
                                  }}>
                                    <span style={{ fontSize: '12px', color: '#9fb5cf' }}>Time</span>
                                    <input
                                      type="number"
                                      min="0"
                                      step="0.1"
                                      value={cueFadeValue}
                                      onChange={(e) => setCueFadeDrafts(prev => ({ ...prev, [cue.id]: e.target.value }))}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                          e.preventDefault();
                                          saveCueEdits(cue.id);
                                        }
                                      }}
                                      onClick={(e) => e.stopPropagation()}
                                      disabled={!canEditCue}
                                      style={{
                                        width: '70px',
                                        background: '#111b35',
                                        border: '1px solid #3a4d76',
                                        borderRadius: '4px',
                                        color: '#e7f0ff',
                                        padding: '6px 8px',
                                        fontSize: '13px',
                                        opacity: canEditCue ? 1 : 0.6
                                      }}
                                    />
                                    <span style={{ fontSize: '12px', color: '#9fb5cf' }}>s</span>
                                  </div>
                                ) : (
                                  <div style={{
                                    gridArea: isCompactCueLayout ? 'time' : undefined,
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: isCompactCueLayout ? 'flex-start' : 'flex-start',
                                    gap: '6px',
                                    minWidth: 0
                                  }}>
                                    <span style={{ fontSize: '12px', color: '#9fb5cf' }}>Time</span>
                                    <span style={{ fontSize: '13px', color: '#e7f0ff' }}>{cueSavedFadeValue}</span>
                                    <span style={{ fontSize: '12px', color: '#9fb5cf' }}>s</span>
                                  </div>
                                )}

                                <div style={{
                                  gridArea: isCompactCueLayout ? 'actions' : undefined,
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: isCompactCueLayout ? 'flex-start' : 'flex-start',
                                  flexWrap: 'wrap',
                                  gap: '6px',
                                  justifySelf: isCompactCueLayout ? 'stretch' : 'end'
                                }}>
                                  {isEditingCue ? (
                                    <>
                                      <button
                                        className={`btn btn-small record-btn ${recordingCueId === cue.id ? 'recording' : ''}`}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          recordCue(cue.id);
                                        }}
                                        disabled={!canEditCue}
                                        style={{
                                          padding: '6px 10px',
                                          fontSize: '12px',
                                          background: '#444',
                                          border: '1px solid #666',
                                          opacity: canEditCue ? 1 : 0.5,
                                          cursor: canEditCue ? 'pointer' : 'not-allowed'
                                        }}
                                      >
                                        ● Rec
                                      </button>
                                      <button
                                        className="btn btn-small"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          saveCueEdits(cue.id);
                                        }}
                                        disabled={!canEditCue}
                                        style={{
                                          padding: '6px 8px',
                                          fontSize: '11px',
                                          background: '#2f5f8f',
                                          border: '1px solid #5a89bf',
                                          opacity: canEditCue ? 1 : 0.5,
                                          cursor: canEditCue ? 'pointer' : 'not-allowed'
                                        }}
                                      >
                                        Save
                                      </button>
                                      <button
                                        className="btn btn-small"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          const cueLabel = `${cue.number || cueIndex + 1}${cue.name ? ` - ${cue.name}` : ''}`;
                                          if (!window.confirm(`Delete cue ${cueLabel}? This cannot be undone.`)) return;
                                          deleteCue(cue.id);
                                        }}
                                        disabled={!canEditCue}
                                        style={{
                                          padding: '6px 8px',
                                          fontSize: '11px',
                                          background: '#7a2424',
                                          border: '1px solid #bf5555',
                                          color: '#ffe9e9',
                                          opacity: canEditCue ? 1 : 0.5,
                                          cursor: canEditCue ? 'pointer' : 'not-allowed'
                                        }}
                                      >
                                        Del
                                      </button>
                                      <button
                                        className="btn btn-small"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          // Discard the in-progress edits; drafts are reseeded from config.
                                          setEditingCueId(null);
                                          setCueUiError('');
                                        }}
                                        style={{
                                          padding: '6px 8px',
                                          fontSize: '11px',
                                          background: '#2f2f2f',
                                          border: '1px solid #555',
                                          cursor: 'pointer'
                                        }}
                                      >
                                        Cancel
                                      </button>
                                    </>
                                  ) : (
                                    <button
                                      className="btn btn-small"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        if (!canEditCue) return;
                                        setEditingCueId(cue.id);
                                      }}
                                      disabled={!canEditCue}
                                      style={{
                                        padding: '6px 8px',
                                        fontSize: '11px',
                                        background: '#2f2f2f',
                                        border: '1px solid #555',
                                        opacity: canEditCue ? 1 : 0.5,
                                        cursor: canEditCue ? 'pointer' : 'not-allowed'
                                      }}
                                      >
                                        Edit
                                      </button>
                                  )}
                                </div>
                              </div>
                            </div>
                          );
                          })}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            ) : (
              <div className={`dashboard-section-body ${isFixturesOnly ? 'is-fixtures' : ''} ${isLooksOnly ? 'is-looks' : ''}`}>
                {visibleItems.map(item => {
              if (item.type === 'look') {
                const look = (config.looks || []).find(l => l && l.id === item.id);
                if (!look) return null;
                if (look.dashboardId && look.dashboardId !== activeLayout.id) return null;
                const lookLevel = state.looks[look.id] || 0;
                const lookUiMode = item.lookUiMode || 'slider';
                const lookIsActive = lookLevel > 0.001;
                const lookAccent = LOOK_COLOR_MAP[look.color] || '#4a90e2';
                const isViewer = dashboardRole === 'viewer';
                const isSliderMode = lookUiMode === 'slider';
                const canClickLookCard = !isSliderMode && !isViewer;

                const handleLookCardClick = () => {
                  if (!canClickLookCard) return;
                  if (lookUiMode === 'radio') {
                    handleLookRadioButton(look.id, lookLevel);
                  } else {
                    handleLookToggleButton(look.id, lookLevel);
                  }
                };

                return (
                  <div
                    key={item.id}
                    className={`look-list-item ${lookIsActive ? 'is-active' : ''}`}
                    onClick={canClickLookCard ? handleLookCardClick : undefined}
                    role={canClickLookCard ? 'button' : undefined}
                    tabIndex={canClickLookCard ? 0 : undefined}
                    onKeyDown={canClickLookCard ? (e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleLookCardClick();
                      }
                    } : undefined}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '10px',
                      marginBottom: '10px',
                      padding: '14px 14px 12px',
                      borderRadius: '14px',
                      border: `1px solid ${lookIsActive ? `${lookAccent}b8` : 'rgba(70, 95, 142, 0.45)'}`,
                      background: lookIsActive
                        ? `linear-gradient(145deg, ${lookAccent}24 0%, rgba(17, 33, 67, 0.92) 60%, rgba(12, 24, 52, 0.94) 100%)`
                        : 'linear-gradient(145deg, rgba(16, 29, 57, 0.94) 0%, rgba(12, 24, 50, 0.93) 100%)',
                      transition: 'transform 0.16s ease, border-color 0.16s ease, box-shadow 0.2s ease',
                      cursor: canClickLookCard ? 'pointer' : 'default',
                      opacity: isViewer && !isSliderMode ? 0.72 : 1
                    }}
                  >
                    <div style={{ flex: 1 }}>
                      {isSliderMode ? (
                        <Slider
                          label={look.name}
                          value={lookLevel * 100}
                          min={0}
                          max={100}
                          step={1}
                          onChange={(value) => handleLookChange(look.id, value)}
                          unit="%"
                          color={look.color || 'blue'}
                          disabled={isViewer}
                        />
                      ) : (
                        <div
                          style={{
                            width: '100%',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '10px',
                            minHeight: '32px'
                          }}
                        >
                          <span style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '16px', fontWeight: 600 }}>
                            {lookUiMode === 'radio' && (
                              <span
                                style={{
                                  width: '11px',
                                  height: '11px',
                                  borderRadius: '50%',
                                  background: lookIsActive ? lookAccent : 'transparent',
                                  border: `2px solid ${lookAccent}`,
                                  flexShrink: 0
                                }}
                              />
                            )}
                            {look.name}
                          </span>
                          <span style={{ fontSize: '13px', color: '#ddd', whiteSpace: 'nowrap' }}>
                            {lookIsActive ? 'On' : 'Off'}
                          </span>
                        </div>
                      )}
                    </div>
                    {isSliderMode && (
                      <button
                        className="btn btn-small"
                        onClick={() => handleLookToggleButton(look.id, lookLevel)}
                        disabled={isViewer}
                        style={{
                          width: '56px',
                          height: '32px',
                          borderRadius: '16px',
                          border: 'none',
                          position: 'relative',
                          padding: 0,
                          background: lookIsActive ? lookAccent : '#333',
                          opacity: isViewer ? 0.5 : 1,
                          cursor: isViewer ? 'not-allowed' : 'pointer',
                          flexShrink: 0,
                          alignSelf: 'flex-end',
                          marginBottom: '6px',
                          transition: 'background 0.2s'
                        }}
                        title={lookIsActive ? 'Turn look off' : 'Turn look on'}
                        aria-label={lookIsActive ? 'On' : 'Off'}
                      >
                        <div
                          style={{
                            width: '24px',
                            height: '24px',
                            borderRadius: '50%',
                            background: '#fff',
                            position: 'absolute',
                            top: '3px',
                            left: lookIsActive ? '28px' : '4px',
                            transition: 'left 0.2s',
                          boxShadow: '0 2px 4px rgba(0,0,0,0.25)'
                          }}
                        />
                      </button>
                    )}
                    {look.showRecordButton && (
                      <button
                        className={`btn btn-small record-btn ${recordingLook === look.id ? 'recording' : ''}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleRecordLook(look.id);
                        }}
                        disabled={!canRecordLooks}
                        style={{
                          padding: '6px 10px',
                          fontSize: '12px',
                          whiteSpace: 'nowrap',
                          background: '#444',
                          border: '1px solid #666',
                          opacity: canRecordLooks ? 1 : 0.5,
                          cursor: canRecordLooks ? 'pointer' : 'not-allowed'
                        }}
                        title="Record current fixture values to this look"
                      >
                        ● Rec
                      </button>
                    )}
                  </div>
                );
              } else if (item.type === 'fixture') {
                const fixture = (config.fixtures || []).find(f => f && f.id === item.id);
                if (!fixture) return null;

                const profile = config.fixtureProfiles?.find(p => p.id === fixture.profileId);
                if (!profile) return null;

                // What the card shows and does lives in fixtureCard.js, shared with the Gradient dashboard.
                const card = buildFixtureCard(controller, fixture, profile);
                if (!card) return null;
                const {
                  colorPreview, rgbControl, redComp, greenComp, blueComp, toggleComponents, brightnessValue, lookContributors,
                  intensityChannelName, intensityDisplayValue, rgbHsv, htpRgb, handleToggle, handleIntensityChange,
                  handleBrightnessChange, hasActiveCueForFixture, isCueOverridden, isAnyOverrideActive, borderColor, boxShadow,
                  sliderAvailable, showToggle, isProfileLinked
                } = card;

                const handleFixtureCardClick = (e) => {
                  const target = e.target;
                  if (target && target.closest) {
                    if (target.closest('input[type="range"]')) return;
                    if (target.closest('.fixture-card-action')) return;
                  }
                  navigate(`/fixture/${fixture.id}`, { state: { dashboardId: activeLayout?.id } });
                };

                return (
                  <div
                    key={item.id}
                    className={`fixture-list-item dashboard-modern-fixture-card ${brightnessValue > 0 ? 'is-active' : ''}`}
                    onClick={handleFixtureCardClick}
                    role="button"
                    tabIndex={0}
                    aria-label={`Open controls for ${fixture.name || fixture.id}`}
                    onKeyDown={(e) => {
                      // Only when the card itself has focus (not its sliders/buttons).
                      if (e.target !== e.currentTarget) return;
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        // Keep Space on a focused card from also firing the cue GO hotkey.
                        e.stopPropagation();
                        navigate(`/fixture/${fixture.id}`, { state: { dashboardId: activeLayout?.id } });
                      }
                    }}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'stretch',
                      padding: '16px',
                      background: 'linear-gradient(145deg, rgba(16, 29, 57, 0.94) 0%, rgba(12, 24, 50, 0.93) 100%)',
                      borderRadius: '14px',
                      marginBottom: '10px',
                      cursor: 'pointer',
                      transition: 'all 0.2s',
                      border: `1px solid ${borderColor}`,
                      boxShadow: boxShadow !== 'none'
                        ? `${boxShadow}, inset 0 1px 0 rgba(255,255,255,0.06)`
                        : 'inset 0 1px 0 rgba(255,255,255,0.05)',
                      userSelect: 'none'
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flex: 1 }}>
                        {/* Fixture name */}
                        <span style={{ fontSize: '16px', fontWeight: '500', color: '#fff' }}>
                          {fixture.name || fixture.id}
                        </span>
                        {/* Look indicator dots - grey when fixture is overridden */}
                        {lookContributors.length > 0 && (
                          <div style={{ display: 'flex', gap: '4px' }}>
                            {lookContributors.slice(0, 3).map((contributor, idx) => (
                              <div
                                key={idx}
                                style={{
                                  width: '8px',
                                  height: '8px',
                                  borderRadius: '50%',
                                  background: isAnyOverrideActive ? '#666' : (LOOK_COLOR_MAP[contributor.color] || '#4a90e2'),
                                  opacity: isAnyOverrideActive ? 0.7 : (0.5 + ((contributor.value || 0) / 100) * 0.5),
                                  flexShrink: 0
                                }}
                              />
                            ))}
                          </div>
                        )}
                        {hasActiveCueForFixture && (
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              minWidth: '16px',
                              height: '16px',
                              borderRadius: '6px',
                              padding: '0 4px',
                              fontSize: '10px',
                              fontWeight: 700,
                              letterSpacing: '0.4px',
                              color: isCueOverridden ? '#ddd' : '#081a33',
                              background: isCueOverridden ? '#666' : CUE_ACCENT_COLOR,
                              border: `1px solid ${isCueOverridden ? '#777' : '#b6d8ff'}`,
                              flexShrink: 0
                            }}
                            title={isCueOverridden ? 'Cue overridden' : 'Cue active'}
                          >
                            C
                          </span>
                        )}
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            if (dashboardRole === 'viewer') return;
                            toggleFixtureProfileLink(profile?.id);
                          }}
                          disabled={dashboardRole === 'viewer' || !profile?.id}
                          className="fixture-card-action btn btn-small fixture-mini-btn fixture-link-btn"
                          style={{
                            width: '36px',
                            height: '32px',
                            padding: 0,
                            fontSize: '18px',
                            lineHeight: 1,
                            background: isProfileLinked ? '#12a05d' : 'rgba(38, 54, 86, 0.95)',
                            color: isProfileLinked ? '#e8fff2' : '#d7e5ff',
                            border: `1px solid ${isProfileLinked ? '#38d985' : 'rgba(102, 131, 181, 0.58)'}`,
                            opacity: (dashboardRole === 'viewer' || !profile?.id) ? 0.5 : 1,
                            cursor: (dashboardRole === 'viewer' || !profile?.id) ? 'not-allowed' : 'pointer',
                            flexShrink: 0
                          }}
                          title={isProfileLinked
                            ? '↯ Linked to fixtures with this profile'
                            : '↯ Link fixtures with this profile'}
                        >
                          ↯
                        </button>

                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            if (dashboardRole === 'viewer') return;
                            handleClearAllFixtures([fixture.id]);
                          }}
                          disabled={dashboardRole === 'viewer'}
                          className="fixture-card-action btn btn-small fixture-mini-btn fixture-clear-btn"
                          style={{
                            padding: '6px 12px',
                            fontSize: '12px',
                            background: 'rgba(38, 54, 86, 0.95)',
                            border: '1px solid rgba(102, 131, 181, 0.58)',
                            opacity: dashboardRole === 'viewer' ? 0.5 : 1,
                            cursor: dashboardRole === 'viewer' ? 'not-allowed' : 'pointer',
                            flexShrink: 0
                          }}
                          title="Clear this fixture"
                        >
                          Clear
                        </button>

                        {/* Toggle button - RGB color for color fixtures, grey for dimmer-only */}
                        {showToggle && toggleComponents.length > 0 && (
                          <button
                            onClick={handleToggle}
                            disabled={dashboardRole === 'viewer'}
                            className="fixture-card-action fixture-toggle-switch"
                            style={{
                              width: '56px',
                              height: '32px',
                              borderRadius: '16px',
                              background: brightnessValue > 0
                                ? (colorPreview || `rgb(${Math.round(85 + (brightnessValue / 100) * 85)}, ${Math.round(85 + (brightnessValue / 100) * 85)}, ${Math.round(85 + (brightnessValue / 100) * 85)})`)
                                : '#24344f',
                              border: brightnessValue > 0
                                ? `1px solid ${colorPreview || 'rgba(161, 201, 255, 0.9)'}`
                                : '1px solid rgba(117, 142, 186, 0.6)',
                              cursor: dashboardRole === 'viewer' ? 'not-allowed' : 'pointer',
                              position: 'relative',
                              transition: 'background 0.2s, border-color 0.2s',
                              opacity: dashboardRole === 'viewer' ? 0.5 : 1,
                              flexShrink: 0
                            }}
                          >
                            <div
                              style={{
                                width: '24px',
                                height: '24px',
                                borderRadius: '50%',
                                background: '#fff',
                                position: 'absolute',
                                top: '3px',
                                left: brightnessValue > 0 ? '28px' : '4px',
                                transition: 'left 0.2s',
                                boxShadow: '0 2px 4px rgba(0,0,0,0.2)'
                              }}
                            />
                          </button>
                        )}
                      </div>
                    </div>

                    {sliderAvailable && (
                      <div
                        className="fixture-slider-area"
                        style={{ marginTop: '10px' }}
                      >
                        {intensityChannelName && (
                          <Slider
                            label=""
                            ariaLabel={`${fixture.name || fixture.id} intensity`}
                            value={intensityDisplayValue}
                            min={0}
                            max={100}
                            step={1}
                            unit="%"
                            onChange={handleIntensityChange}
                            color="intensity"
                            disabled={dashboardRole === 'viewer'}
                          />
                        )}
                        {!intensityChannelName && rgbControl && redComp && greenComp && blueComp && rgbHsv && (
                          <ColorWheel
                            mode="hsv"
                            hue={rgbHsv.h}
                            sat={rgbHsv.s}
                            brightness={rgbHsv.v}
                            lockHueSat={true}
                            onChange={handleBrightnessChange}
                            disabled={dashboardRole === 'viewer'}
                            showWheel={false}
                            sliderMaxWidth="100%"
                            customTrackGradient={
                              htpRgb
                                ? `linear-gradient(to right, #111 0%, rgb(${Math.round(htpRgb.r * 2.55)}, ${Math.round(htpRgb.g * 2.55)}, ${Math.round(htpRgb.b * 2.55)}) 100%)`
                                : undefined
                            }
                            customThumbColor={
                              htpRgb
                                ? `rgb(${Math.round(htpRgb.r * 2.55)}, ${Math.round(htpRgb.g * 2.55)}, ${Math.round(htpRgb.b * 2.55)})`
                                : undefined
                            }
                          />
                        )}
                      </div>
                    )}
                  </div>
                );
              }
              return null;
            })}
              </div>
            )}
          </div>
        );
      })}

      {hasCueSection && (
        <div className={`dashboard-cue-dock ${showCuePage ? 'cue-page-minimal' : ''}`}>
          {showCuePage ? (
            <div className="dashboard-cue-dock-minimal-row">
              <div className="dashboard-cue-dock-top">
                <div className={`dashboard-cue-state-card ${activeCue && cuePlayback.status !== 'stopped' ? 'active' : ''}`}>
                  {showCueCardTransitionFill && (
                    <span
                      className={`dashboard-cue-state-progress ${isCueTransitioning ? 'is-transitioning' : 'is-paused'}`}
                      style={{
                        width: `${cueTransitionFillWidthPercent}%`,
                        transition: isCueTransitioning ? 'width 0.1s linear' : 'none'
                      }}
                    />
                  )}
                  <div className="dashboard-cue-state-card-inner">
                    <span className="dashboard-cue-state-label">Active Cue</span>
                    <span className="dashboard-cue-state-value">{activeCueLabel}</span>
                  </div>
                </div>
                <div className="dashboard-cue-state-card">
                  <div className="dashboard-cue-state-card-inner">
                    <span className="dashboard-cue-state-label">Next Cue</span>
                    <span className="dashboard-cue-state-value">{selectedCueLabel}</span>
                  </div>
                </div>
              </div>
              <div className="dashboard-cue-dock-side">
                <button
                  className={`dashboard-cue-action-btn cue-list-toggle cue-list-side ${showCuePage ? 'active' : ''}`}
                  onClick={() => setShowCuePage(prev => !prev)}
                  aria-label={showCuePage ? 'Back to dashboard content' : 'Open cue list page'}
                  title={showCuePage ? 'Dashboard' : 'Cue List'}
                >
                  <span className="cue-btn-icon" aria-hidden="true">☰</span>
                  <span className="cue-btn-text">{showCuePage ? 'Dashboard' : 'Cue List'}</span>
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="dashboard-cue-dock-top">
                <div className={`dashboard-cue-state-card ${activeCue && cuePlayback.status !== 'stopped' ? 'active' : ''}`}>
                  {showCueCardTransitionFill && (
                    <span
                      className={`dashboard-cue-state-progress ${isCueTransitioning ? 'is-transitioning' : 'is-paused'}`}
                      style={{
                        width: `${cueTransitionFillWidthPercent}%`,
                        transition: isCueTransitioning ? 'width 0.1s linear' : 'none'
                      }}
                    />
                  )}
                  <div className="dashboard-cue-state-card-inner">
                    <span className="dashboard-cue-state-label">Active Cue</span>
                    <span className="dashboard-cue-state-value">{activeCueLabel}</span>
                  </div>
                </div>
                <div className="dashboard-cue-state-card">
                  <div className="dashboard-cue-state-card-inner">
                    <span className="dashboard-cue-state-label">Next Cue</span>
                    <span className="dashboard-cue-state-value">{selectedCueLabel}</span>
                  </div>
                </div>
              </div>
              <div className="dashboard-cue-dock-bottom">
              <div className="dashboard-cue-dock-actions">
                <button
                  className="dashboard-cue-action-btn back"
                  onClick={handleCuePauseOrBack}
                  disabled={!canControlCues || !hasCueEntries}
                >
                  <span className="cue-btn-icon" aria-hidden="true">{isCueTransitioning ? '⏸' : '⏮'}</span>
                  <span className="cue-btn-text">{isCueTransitioning ? 'Pause' : 'Back'}</span>
                </button>
                <button
                  className="dashboard-cue-action-btn go"
                  onClick={handleCueGo}
                  disabled={!canControlCues || !hasCueEntries}
                >
                  <span className="cue-btn-icon" aria-hidden="true">▶</span>
                  <span className="cue-btn-text">{cueGoButtonLabel}</span>
                </button>
                <button
                  className="dashboard-cue-action-btn update"
                  onClick={updateActiveCue}
                  disabled={!canRecordCues || !activeCue || !hasActiveCueOverrides}
                >
                  <span className="cue-btn-icon" aria-hidden="true">{cueRefreshIcon}</span>
                  <span className="cue-btn-text">Update Cue</span>
                </button>
                <button
                  className="dashboard-cue-action-btn cue-out"
                  onClick={goCueHome}
                  disabled={!canControlCues}
                >
                  <span className="cue-btn-icon cue-btn-icon-out" aria-hidden="true">OUT</span>
                  <span className="cue-btn-text">Cue Out</span>
                </button>
                <button
                  className="dashboard-cue-action-btn go-to-cue"
                  onClick={openGoToCueModal}
                  disabled={!canControlCues || !hasCueEntries}
                >
                  <span className="cue-btn-icon" aria-hidden="true">{cueSearchIcon}</span>
                  <span className="cue-btn-text">Go to Cue</span>
                </button>
                <button
                  className="dashboard-cue-action-btn add"
                  onClick={openAddCueModal}
                  disabled={!canRecordCues}
                >
                  <span className="cue-btn-icon" aria-hidden="true">＋</span>
                  <span className="cue-btn-text">Add Cue</span>
                </button>
              </div>
                <div className="dashboard-cue-dock-side">
                <ConnectedUsers
                  activeClients={activeClients}
                  show={activeLayout?.showConnectedUsers !== false}
                  dashboardId={activeLayout?.id}
                  defaultRole={activeLayout?.accessControl?.defaultRole}
                  inline={true}
                  compact={true}
                  className="dashboard-cue-users-inline"
                />
                  <button
                    className={`dashboard-cue-action-btn cue-list-toggle cue-list-side ${showCuePage ? 'active' : ''}`}
                    onClick={() => setShowCuePage(prev => !prev)}
                    aria-label={showCuePage ? 'Back to dashboard content' : 'Open cue list page'}
                    title={showCuePage ? 'Dashboard' : 'Cue List'}
                  >
                    <span className="cue-btn-icon" aria-hidden="true">☰</span>
                    <span className="cue-btn-text">{showCuePage ? 'Dashboard' : 'Cue List'}</span>
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {showGoToCueModal && (
        <div
          onClick={() => setShowGoToCueModal(false)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.55)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 2300,
            padding: '20px'
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: '420px',
              background: '#222',
              border: '1px solid #444',
              borderRadius: '12px',
              padding: '16px'
            }}
          >
            <h3 style={{ margin: '0 0 10px 0' }}>Go to Cue</h3>
            <p style={{ margin: '0 0 12px 0', color: '#aaa', fontSize: '13px' }}>
              Enter a cue number (point cues like 5.5 are supported).
            </p>
            <input
              type="text"
              value={goToCueInput}
              onChange={(e) => setGoToCueInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  goToCueByNumber();
                }
              }}
              autoFocus
              style={{
                width: '100%',
                background: '#111b35',
                border: '1px solid #3a4d76',
                borderRadius: '6px',
                color: '#e7f0ff',
                padding: '10px',
                fontSize: '14px',
                marginBottom: '14px'
              }}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
              <button
                className="btn btn-small"
                onClick={() => setShowGoToCueModal(false)}
                style={{ padding: '6px 12px', fontSize: '12px', background: '#444', border: '1px solid #666' }}
              >
                Cancel
              </button>
              <button
                className="btn btn-small"
                onClick={() => goToCueByNumber()}
                style={{ padding: '6px 12px', fontSize: '12px', background: '#2f5f8f', border: '1px solid #5a89bf' }}
              >
                Go
              </button>
            </div>
          </div>
        </div>
      )}

      {showAddCueModal && (
        <div
          onClick={() => setShowAddCueModal(false)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.55)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 2300,
            padding: '20px'
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: '460px',
              background: '#222',
              border: '1px solid #444',
              borderRadius: '12px',
              padding: '16px'
            }}
          >
            <h3 style={{ margin: '0 0 10px 0' }}>Add Cue</h3>
            <p style={{ margin: '0 0 12px 0', color: '#aaa', fontSize: '13px' }}>
              New cues record current fixture values at the cue number you enter.
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: '110px 1fr', gap: '8px', alignItems: 'center', marginBottom: '8px' }}>
              <label style={{ color: '#9fb5cf', fontSize: '12px' }}>Cue Number</label>
              <input
                type="text"
                value={addCueNumberInput}
                onChange={(e) => setAddCueNumberInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    addCueToActiveList();
                  }
                }}
                autoFocus
                style={{
                  width: '100%',
                  background: '#111b35',
                  border: '1px solid #3a4d76',
                  borderRadius: '6px',
                  color: '#e7f0ff',
                  padding: '9px 10px',
                  fontSize: '14px'
                }}
              />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '110px 1fr', gap: '8px', alignItems: 'center', marginBottom: '14px' }}>
              <label style={{ color: '#9fb5cf', fontSize: '12px' }}>Cue Name</label>
              <input
                type="text"
                value={addCueNameInput}
                onChange={(e) => setAddCueNameInput(e.target.value)}
                placeholder={`Cue ${addCueNumberInput || ''}`}
                style={{
                  width: '100%',
                  background: '#111b35',
                  border: '1px solid #3a4d76',
                  borderRadius: '6px',
                  color: '#e7f0ff',
                  padding: '9px 10px',
                  fontSize: '14px'
                }}
              />
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
              <button
                className="btn btn-small"
                onClick={() => setShowAddCueModal(false)}
                style={{ padding: '6px 12px', fontSize: '12px', background: '#444', border: '1px solid #666' }}
              >
                Cancel
              </button>
              <button
                className="btn btn-small"
                onClick={addCueToActiveList}
                style={{ padding: '6px 12px', fontSize: '12px', background: '#2f4f2f', border: '1px solid #4a7', color: '#d7ffd7' }}
              >
                Add Cue
              </button>
            </div>
          </div>
        </div>
      )}

      {showFixtureEditor && (
        <div
          onClick={closeFixtureSectionEditor}
          className="dashboard-editor-overlay"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="dashboard-editor-modal dashboard-editor-modal-fixtures"
          >
            <div className="dashboard-editor-header">
              <h3 className="dashboard-editor-title">Edit {fixtureEditorSectionName}</h3>
              <button
                className="dashboard-editor-close-btn"
                onClick={closeFixtureSectionEditor}
                disabled={fixtureEditorSaving}
              >
                Close
              </button>
            </div>

            <p className="dashboard-editor-description">
              Rename fixture cards and change their order for this dashboard section.
            </p>

            <div className="dashboard-editor-link-row">
              <button
                className="dashboard-editor-link-btn"
                onClick={() => goToSettingsTab('patching')}
              >
                Patch
              </button>
              <button
                className="dashboard-editor-link-btn"
                onClick={() => goToSettingsTab('profiles')}
              >
                Fixture Editor
              </button>
              <button
                className="dashboard-editor-link-btn"
                onClick={() => goToSettingsTab('showlayout')}
              >
                Dashboard Settings
              </button>
            </div>

            {fixtureEditorError && (
              <div className="dashboard-editor-alert">
                {fixtureEditorError}
              </div>
            )}

            {fixtureEditorDraft.length === 0 ? (
              <div className="dashboard-editor-empty">
                No fixtures found in this section.
              </div>
            ) : (
              <div className="dashboard-editor-list">
                {fixtureEditorDraft.map((fixtureItem, index) => (
                  <div key={fixtureItem.id} className="dashboard-editor-row">
                    <div className="dashboard-editor-index">{index + 1}</div>
                    <input
                      type="text"
                      value={fixtureItem.name}
                      onChange={(e) => updateFixtureDraftName(fixtureItem.id, e.target.value)}
                      disabled={fixtureEditorSaving}
                      className="dashboard-editor-input"
                    />
                    <div className="dashboard-editor-row-actions">
                      <button
                        className="dashboard-editor-icon-btn"
                        onClick={() => moveFixtureDraftItem(index, -1)}
                        disabled={fixtureEditorSaving || index === 0}
                        title="Move up"
                      >
                        ↑
                      </button>
                      <button
                        className="dashboard-editor-icon-btn"
                        onClick={() => moveFixtureDraftItem(index, 1)}
                        disabled={fixtureEditorSaving || index === fixtureEditorDraft.length - 1}
                        title="Move down"
                      >
                        ↓
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="dashboard-editor-footer">
              <button
                className="dashboard-editor-footer-btn"
                onClick={closeFixtureSectionEditor}
                disabled={fixtureEditorSaving}
              >
                Cancel
              </button>
              <button
                className="dashboard-editor-footer-btn save"
                onClick={saveFixtureSectionEditor}
                disabled={fixtureEditorSaving}
              >
                {fixtureEditorSaving ? 'Saving...' : 'Save'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showLookEditor && (
        <div
          onClick={closeLookSectionEditor}
          className="dashboard-editor-overlay"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="dashboard-editor-modal dashboard-editor-modal-looks"
          >
            <div className="dashboard-editor-header">
              <h3 className="dashboard-editor-title">Edit {lookEditorSectionName}</h3>
              <button
                className="dashboard-editor-close-btn"
                onClick={closeLookSectionEditor}
                disabled={lookEditorSaving}
              >
                Close
              </button>
            </div>

            <p className="dashboard-editor-description">
              Manage looks for this dashboard only. You can rename/reorder looks, choose color, record values, show or hide the dashboard rec button, and edit target values.
            </p>

            {lookEditorError && (
              <div className="dashboard-editor-alert">
                {lookEditorError}
              </div>
            )}

            <div className="dashboard-look-editor-topbar">
              <span className="dashboard-look-editor-count">{lookEditorDraft.length} look{lookEditorDraft.length === 1 ? '' : 's'}</span>
              <button
                className="dashboard-editor-add-btn"
                onClick={addLookToEditor}
                disabled={lookEditorSaving}
              >
                + Add Look
              </button>
            </div>

            {lookEditorDraft.length === 0 ? (
              <div className="dashboard-editor-empty">
                No looks in this dashboard yet.
              </div>
            ) : (
              <div className="dashboard-editor-list">
                {lookEditorDraft.map((lookItem, index) => (
                  <div
                    key={lookItem.id}
                    className={`dashboard-look-editor-card ${lookItem.expanded ? 'is-expanded' : ''}`}
                  >
                    <div className="dashboard-look-editor-head">
                      <div className="dashboard-editor-index">{index + 1}</div>
                      <input
                        type="text"
                        value={lookItem.name}
                        onChange={(e) => updateLookDraftField(lookItem.id, 'name', e.target.value)}
                        disabled={lookEditorSaving}
                        className="dashboard-editor-input"
                      />
                      <button
                        className="dashboard-editor-icon-btn"
                        onClick={() => moveLookDraftItem(index, -1)}
                        disabled={lookEditorSaving || index === 0}
                        title="Move up"
                      >
                        ↑
                      </button>
                      <button
                        className="dashboard-editor-icon-btn"
                        onClick={() => moveLookDraftItem(index, 1)}
                        disabled={lookEditorSaving || index === lookEditorDraft.length - 1}
                        title="Move down"
                      >
                        ↓
                      </button>
                      <button
                        className="dashboard-editor-icon-btn danger"
                        onClick={() => {
                          const lookLabel = (lookItem.name || '').trim() || 'this look';
                          if (!window.confirm(`Delete "${lookLabel}"? It is removed for good when you press Save.`)) return;
                          removeLookFromEditor(lookItem.id);
                        }}
                        disabled={lookEditorSaving}
                        title="Delete look"
                      >
                        ×
                      </button>
                    </div>

                    <div className="dashboard-look-editor-meta-row">
                      <span className="dashboard-look-editor-label">Color:</span>
                      <div className="dashboard-look-editor-color-list">
                        {LOOK_COLORS.map(color => (
                          <button
                            key={`${lookItem.id}-${color.id}`}
                            onClick={() => updateLookDraftField(lookItem.id, 'color', color.id)}
                            disabled={lookEditorSaving}
                            className={`dashboard-look-color-chip ${lookItem.color === color.id ? 'is-selected' : ''}`}
                            style={{ '--chip-color': color.hex }}
                            title={color.name}
                          />
                        ))}
                      </div>
                    </div>

                    <div className="dashboard-look-editor-meta-row">
                      <label className="dashboard-look-editor-label" htmlFor={`look-ui-mode-${lookItem.id}`}>UI Type:</label>
                      <select
                        id={`look-ui-mode-${lookItem.id}`}
                        value={lookItem.lookUiMode || 'slider'}
                        onChange={(e) => updateLookDraftField(lookItem.id, 'lookUiMode', e.target.value)}
                        disabled={lookEditorSaving}
                        className="dashboard-look-editor-select"
                      >
                        <option value="slider">Slider</option>
                        <option value="toggle">Toggle</option>
                        <option value="radio">Radio</option>
                      </select>
                    </div>

                    <div className="dashboard-look-editor-controls">
                      <label className="dashboard-look-editor-checkbox">
                        <input
                          type="checkbox"
                          checked={lookItem.showRecordButton === true}
                          onChange={(e) => updateLookDraftField(lookItem.id, 'showRecordButton', e.target.checked)}
                          disabled={lookEditorSaving}
                        />
                        Show Rec Button in Dashboard
                      </label>
                      <label className="dashboard-look-editor-checkbox">
                        <input
                          type="checkbox"
                          checked={lookItem.excludeFromCues === true}
                          onChange={(e) => updateLookDraftField(lookItem.id, 'excludeFromCues', e.target.checked)}
                          disabled={lookEditorSaving}
                        />
                        Exclude from Cue Recording
                      </label>
                      <div className="dashboard-look-editor-control-btns">
                        <button
                          className="dashboard-editor-action-btn record"
                          onClick={() => captureLookFromEditor(lookItem.id)}
                          disabled={lookEditorSaving || !(config?.looks || []).some(look => look.id === lookItem.id)}
                          title={(config?.looks || []).some(look => look.id === lookItem.id) ? 'Record current values into this look' : 'Save first, then record'}
                        >
                          ● Record Look
                        </button>
                        <button
                          className="dashboard-editor-action-btn"
                          onClick={() => toggleLookDraftExpanded(lookItem.id)}
                          disabled={lookEditorSaving}
                        >
                          {lookItem.expanded ? 'Hide Values' : 'Edit Values'}
                        </button>
                      </div>
                      {!(config?.looks || []).some(look => look.id === lookItem.id) && (
                        <span className="dashboard-look-editor-warning">Save first to enable record</span>
                      )}
                    </div>

                    {lookItem.expanded && (
                      <div className="dashboard-look-editor-targets">
                        <div className="dashboard-look-editor-targets-title">Target Values (0-100)</div>
                        {lookEditorFixtureDefinitions.length === 0 ? (
                          <div className="dashboard-look-editor-targets-empty">
                            No fixtures in this dashboard yet.
                          </div>
                        ) : (
                          lookEditorFixtureDefinitions.map(definition => (
                            <div
                              key={`${lookItem.id}-${definition.fixtureId}`}
                              className="dashboard-look-editor-target-card"
                            >
                              <div className="dashboard-look-editor-target-name">
                                {definition.fixtureName}
                              </div>
                              <div className="dashboard-look-editor-target-grid">
                                {definition.channels.map(channel => {
                                  const rawValue = lookItem.targets?.[definition.fixtureId]?.[channel.name];
                                  const channelValue = Number.isFinite(Number(rawValue)) ? Number(rawValue) : 0;
                                  return (
                                    <label
                                      key={`${lookItem.id}-${definition.fixtureId}-${channel.name}`}
                                      className="dashboard-look-editor-target-input-wrap"
                                    >
                                      <span>{channel.label}</span>
                                      <input
                                        type="number"
                                        min={0}
                                        max={100}
                                        step={1}
                                        value={channelValue}
                                        onChange={(e) => updateLookDraftTarget(lookItem.id, definition.fixtureId, channel.name, e.target.value)}
                                        disabled={lookEditorSaving}
                                        className="dashboard-look-editor-target-input"
                                      />
                                    </label>
                                  );
                                })}
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            <div className="dashboard-editor-footer">
              <button
                className="dashboard-editor-footer-btn"
                onClick={closeLookSectionEditor}
                disabled={lookEditorSaving}
              >
                Cancel
              </button>
              <button
                className="dashboard-editor-footer-btn save"
                onClick={saveLookSectionEditor}
                disabled={lookEditorSaving}
              >
                {lookEditorSaving ? 'Saving...' : 'Save'}
              </button>
            </div>
          </div>
        </div>
      )}

      {activeLayout.showReturnToMenuButton !== false && (
        <button className="menu-btn" onClick={() => navigate('/dashboard')} title="Return to Menu">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" style={{ display: 'block' }}>
            <rect x="3" y="3" width="5" height="5" rx="1"/>
            <rect x="10" y="3" width="5" height="5" rx="1"/>
            <rect x="17" y="3" width="5" height="5" rx="1"/>
            <rect x="3" y="10" width="5" height="5" rx="1"/>
            <rect x="10" y="10" width="5" height="5" rx="1"/>
            <rect x="17" y="10" width="5" height="5" rx="1"/>
            <rect x="3" y="17" width="5" height="5" rx="1"/>
            <rect x="10" y="17" width="5" height="5" rx="1"/>
            <rect x="17" y="17" width="5" height="5" rx="1"/>
          </svg>
        </button>
      )}

      {!hasCueSection && (
        <ConnectedUsers
          activeClients={activeClients}
          show={activeLayout?.showConnectedUsers !== false}
          dashboardId={activeLayout?.id}
          defaultRole={activeLayout?.accessControl?.defaultRole}
          bottomOffset={16}
        />
      )}
    </div>
  );
};

export default ClassicDashboard;
