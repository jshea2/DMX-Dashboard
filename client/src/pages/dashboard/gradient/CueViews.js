import React, { useEffect, useMemo, useState } from 'react';
import { Blobs, Icon } from '../../../theme/Smear';
import { paletteStyle, targetsPalette } from '../../../theme/palette';
import { Sheet } from './Sheet';

const seconds = (value) => {
  const n = Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0;
  const rounded = Math.round(n * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}s`;
};
const cueTitle = (cue, index) => `${cue.number ?? index + 1}  ${cue.name || `Cue ${index + 1}`}`;

// The cue bar: what is on stage, what is next, and the buttons that move through the list.
export function CueDock({ controller, cueOnStage }) {
  const {
    activeCueList, activeCue, activeCueIndex, selectedCue, selectedCueIndex, canControlCues, canRecordCues,
    isCueTransitioning, cuePlayback, cueGoButtonLabel, cueTransitionProgress, hasActiveCueOverrides,
    handleCueGo, handleCuePauseOrBack, goCueHome, openGoToCueModal, openAddCueModal, updateActiveCue
  } = controller;
  const hasCues = Boolean(activeCueList && activeCueList.cues.length > 0);
  const progress = Math.max(0, Math.min(1, Number(cueTransitionProgress) || 0));
  const showProgress = progress > 0 && (isCueTransitioning || cuePlayback?.status === 'paused');

  let nextLine;
  if (!hasCues) nextLine = canRecordCues ? 'No cues yet. Add one from what is on stage.' : 'No cues yet';
  else if (selectedCue) nextLine = `Next: ${cueTitle(selectedCue, selectedCueIndex)}, ${seconds(selectedCue.fadeTime)} fade`;
  else nextLine = 'Nothing lined up next';

  return (
    <div className="g-dock" role="group" aria-label="Cues">
      {showProgress && <i className="g-dock-prog" style={{ width: `${progress * 100}%` }} />}
      <div className={`g-info ${canRecordCues ? '' : 'g-full'}`} aria-live="polite">
        <b>{cueOnStage ? cueTitle(activeCue, activeCueIndex) : 'No cue on stage'}{cuePlayback?.status === 'paused' ? ' (paused)' : ''}</b>
        <span>{nextLine}</span>
      </div>
      {canRecordCues && <button type="button" className="g-k g-ghost" onClick={openAddCueModal}>Add cue</button>}
      {canRecordCues && activeCue && hasActiveCueOverrides && (
        <button type="button" className="g-k g-full" onClick={updateActiveCue}>Update cue {activeCue.number} with these changes</button>
      )}
      <button type="button" className="g-k" onClick={goCueHome} disabled={!canControlCues}>Out</button>
      <button type="button" className="g-k" onClick={handleCuePauseOrBack} disabled={!canControlCues || !hasCues}>
        {isCueTransitioning ? 'Pause' : 'Back'}
      </button>
      <button type="button" className="g-k" onClick={openGoToCueModal} disabled={!canControlCues || !hasCues}>Go to</button>
      <button type="button" className="g-k g-go" onClick={() => handleCueGo()} disabled={!canControlCues || !hasCues}>
        {cueGoButtonLabel === 'Resume' ? 'Resume' : 'Go'}
      </button>
    </div>
  );
}

// Cue list mode: the whole list, tap a cue to line it up as next.
export function CueListView({ controller, fixtures, profilesById, onMore }) {
  const {
    activeCueList, activeCue, selectedCue, cuePlayback, canControlCues, canRecordCues, setSelectedCueId,
    openAddCueModal, cueUiError, setCueUiError
  } = controller;
  const cues = activeCueList?.cues;
  const palettes = useMemo(() => {
    const map = {};
    (cues || []).forEach((cue) => { map[cue.id] = targetsPalette(cue.targets, fixtures, profilesById); });
    return map;
  }, [cues, fixtures, profilesById]);
  const list = cues || [];
  const liveId = activeCue && cuePlayback?.status !== 'stopped' ? activeCue.id : null;

  return (
    <section aria-label="Cue list">
      <p className="g-hint">
        {list.length === 0
          ? 'A cue stores what every light is doing. Set the stage, then add it as a cue.'
          : 'Tap a cue to line it up as next. Go runs it.'}
      </p>
      {cueUiError && (
        <div className="g-note g-err" role="alert" style={{ marginBottom: 10 }}>
          <div><b>{cueUiError}</b></div>
          <button type="button" className="g-link" onClick={() => setCueUiError('')}>Dismiss</button>
        </div>
      )}
      <div className="g-cues">
        {list.map((cue, index) => {
          const live = cue.id === liveId;
          const next = cue.id === selectedCue?.id;
          const pick = () => { if (canControlCues) setSelectedCueId(cue.id); };
          return (
            <div
              key={cue.id}
              className={`g-cue ${live ? 'g-live' : ''} ${next ? 'g-next' : ''}`}
              role="button"
              tabIndex={0}
              aria-label={`Cue ${cueTitle(cue, index)}${live ? ', on stage' : ''}${next ? ', next' : ''}. Line up as next.`}
              onClick={pick}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); pick(); }
              }}
            >
              <span className="g-no g-x">{cue.number ?? index + 1}</span>
              <span className="g-swt g-grain" style={paletteStyle(palettes[cue.id])}><Blobs seed={cue.id} /></span>
              <span className="g-cx">
                <b>{cue.name || `Cue ${index + 1}`}</b>
                <span>{seconds(cue.fadeTime)} fade</span>
              </span>
              {live ? <span className="g-tag g-live">On stage</span> : (next ? <span className="g-tag">Next</span> : <span />)}
              {canRecordCues ? (
                <button type="button" className="g-more" aria-label={`Options for cue ${cue.number ?? index + 1}`} onClick={(e) => { e.stopPropagation(); onMore(cue.id); }}>
                  <Icon.more />
                </button>
              ) : <span />}
            </div>
          );
        })}
      </div>
      {canRecordCues && <button type="button" className="g-dash" onClick={openAddCueModal}>Add cue</button>}
    </section>
  );
}

export function GoToCueSheet({ controller }) {
  const { activeCueList, goToCueInput, setGoToCueInput, goToCueByNumber, setShowGoToCueModal, cueUiError } = controller;
  const close = () => setShowGoToCueModal(false);
  const cues = activeCueList?.cues || [];
  return (
    <Sheet title="Go to cue" subtitle="Runs the cue you choose, with its own fade." onClose={close}>
      <label className="g-lab" htmlFor="g-goto" style={{ marginTop: 0 }}>Cue number</label>
      <input
        id="g-goto"
        className="g-inp"
        inputMode="decimal"
        autoFocus
        value={goToCueInput}
        placeholder="For example, 3 or 3.5"
        onChange={(e) => setGoToCueInput(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); goToCueByNumber(); } }}
      />
      {cueUiError && <p className="g-formerr" role="alert">{cueUiError}</p>}
      <div className="g-acts">
        <button type="button" className="g-k g-ghost" onClick={close}>Cancel</button>
        <button type="button" className="g-k g-primary" onClick={() => goToCueByNumber()}>Go to cue</button>
      </div>
      {cues.length > 0 && (
        <>
          <span className="g-lab">Or pick one</span>
          <div className="g-menu" style={{ marginTop: 0 }}>
            {cues.map((cue, index) => (
              <button type="button" className="g-k" key={cue.id} onClick={() => goToCueByNumber(cue.number)}>
                {cueTitle(cue, index)}
                <small>{seconds(cue.fadeTime)} fade</small>
              </button>
            ))}
          </div>
        </>
      )}
    </Sheet>
  );
}

export function AddCueSheet({ controller }) {
  const {
    activeCueList, addCueNumberInput, setAddCueNumberInput, addCueNameInput, setAddCueNameInput, addCueToActiveList,
    setShowAddCueModal, cueUiError
  } = controller;
  const [saving, setSaving] = useState(false);
  const close = () => setShowAddCueModal(false);
  const add = async () => {
    if (saving) return;
    setSaving(true);
    try { await addCueToActiveList(); } finally { setSaving(false); }
  };
  const onEnter = (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } };
  const fade = seconds(activeCueList?.defaultNewCueTransitionTime ?? 0);
  return (
    <Sheet title="Add cue" subtitle={`Records what every light is doing now. It will fade in over ${fade}.`} onClose={close}>
      <div className="g-two">
        <div>
          <label className="g-lab" htmlFor="g-addcue-no">Number</label>
          <input id="g-addcue-no" className="g-inp" inputMode="decimal" value={addCueNumberInput} onChange={(e) => setAddCueNumberInput(e.target.value)} onKeyDown={onEnter} />
        </div>
        <div>
          <label className="g-lab" htmlFor="g-addcue-name">Name</label>
          <input id="g-addcue-name" className="g-inp" autoFocus maxLength={60} value={addCueNameInput} placeholder="Optional" onChange={(e) => setAddCueNameInput(e.target.value)} onKeyDown={onEnter} />
        </div>
      </div>
      {cueUiError && <p className="g-formerr" role="alert">{cueUiError}</p>}
      <div className="g-acts">
        <button type="button" className="g-k g-ghost" onClick={close}>Cancel</button>
        <button type="button" className="g-k g-primary" disabled={saving} onClick={add}>Add cue</button>
      </div>
    </Sheet>
  );
}

// Options for one cue: its number, name and fade, re-record it from the stage, or delete it.
export function CueSheet({ controller, cueId, onClose }) {
  const {
    activeCueList, cueNumberDrafts, setCueNumberDrafts, cueNameDrafts, setCueNameDrafts, cueFadeDrafts, setCueFadeDrafts,
    editingCueId, setEditingCueId, saveCueEdits, recordCue, deleteCue, recordingCueId, cueUiError, setCueUiError
  } = controller;
  const cue = (activeCueList?.cues || []).find((item) => item.id === cueId);
  const [saving, setSaving] = useState(false);
  const [recorded, setRecorded] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // While a cue is marked as being edited the controller keeps what is typed here.
  useEffect(() => {
    setCueUiError('');
    setEditingCueId(cueId);
    return () => setEditingCueId((current) => (current === cueId ? null : current));
  }, [cueId, setEditingCueId, setCueUiError]);

  // A successful save clears the editing mark: that is the signal to close.
  useEffect(() => {
    if (saving && editingCueId !== cueId) onClose();
  }, [saving, editingCueId, cueId, onClose]);

  useEffect(() => {
    if (!cue) onClose();
  }, [cue, onClose]);

  if (!cue) return null;

  const save = async () => {
    setSaving(true);
    await saveCueEdits(cue.id);
    // Still marked as editing means it was refused; the reason is shown below.
    setSaving((current) => current && false);
  };
  const onEnter = (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } };

  return (
    <Sheet title={`Cue ${cue.number ?? ''}`.trim()} subtitle={cue.name || undefined} onClose={onClose}>
      <div className="g-two">
        <div>
          <label className="g-lab" htmlFor="g-cue-no">Number</label>
          <input id="g-cue-no" className="g-inp" inputMode="decimal" value={cueNumberDrafts[cue.id] ?? ''} onChange={(e) => setCueNumberDrafts((prev) => ({ ...prev, [cue.id]: e.target.value }))} onKeyDown={onEnter} />
        </div>
        <div>
          <label className="g-lab" htmlFor="g-cue-name">Name</label>
          <input id="g-cue-name" className="g-inp" maxLength={60} value={cueNameDrafts[cue.id] ?? ''} onChange={(e) => setCueNameDrafts((prev) => ({ ...prev, [cue.id]: e.target.value }))} onKeyDown={onEnter} />
        </div>
      </div>
      <label className="g-lab" htmlFor="g-cue-fade">Fade, in seconds</label>
      <input id="g-cue-fade" className="g-inp" inputMode="decimal" value={cueFadeDrafts[cue.id] ?? ''} onChange={(e) => setCueFadeDrafts((prev) => ({ ...prev, [cue.id]: e.target.value }))} onKeyDown={onEnter} />
      {cueUiError && <p className="g-formerr" role="alert">{cueUiError}</p>}
      <div className="g-acts">
        <button type="button" className="g-k g-ghost" onClick={onClose}>Cancel</button>
        <button type="button" className="g-k g-primary" disabled={saving} onClick={save}>Save</button>
      </div>

      <div className="g-menu">
        <button
          type="button"
          className="g-k"
          disabled={recordingCueId === cue.id}
          onClick={async () => { setRecorded(false); const result = await recordCue(cue.id); setRecorded(Boolean(result?.success)); }}
        >
          {recorded ? 'Updated from stage' : 'Update from stage'}
          <small>Replace what this cue holds with what the lights are doing now.</small>
        </button>
        {confirmDelete ? (
          <div className="g-acts" style={{ marginTop: 0 }}>
            <button type="button" className="g-k g-ghost" onClick={() => setConfirmDelete(false)}>Keep it</button>
            <button type="button" className="g-k g-danger" onClick={() => deleteCue(cue.id)}>Delete cue</button>
          </div>
        ) : (
          <button type="button" className="g-k g-danger" onClick={() => setConfirmDelete(true)}>
            Delete cue
            <small>This cannot be undone.</small>
          </button>
        )}
      </div>
    </Sheet>
  );
}
