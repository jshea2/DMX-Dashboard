import React, { useMemo, useState } from 'react';
import { Blobs, Icon } from '../../../theme/Smear';
import { fixtureColor, paletteStyle, fillGradient, targetsPalette } from '../../../theme/palette';
import { useDragLevel } from './useDragLevel';
import { Sheet } from './Sheet';

const NO_COLOUR = '#8a8a93';
const clamp = (n) => Math.max(0, Math.min(100, n));

// Options for one look: rename it, re-record it from the stage, edit its lights, copy or delete it.
export function LookSheet({ look, palette, actions, canEdit, canRecord, recording, recordFailed, onRecord, onEditLights, onClose }) {
  const [name, setName] = useState(look.name || '');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [updated, setUpdated] = useState(false);

  const commitName = () => {
    const wanted = name.trim();
    if (!wanted) { setName(look.name || ''); return; }
    if (wanted !== look.name) actions.renameLook(look.id, wanted);
  };
  // Closing with Escape or the scrim does not blur the field first, so save the name here too.
  const close = () => { commitName(); onClose(); };

  return (
    <Sheet title={look.name || 'Look'} subtitle="Its colours come from the lights it holds." onClose={close}>
      <div className="g-lksw g-grain" style={paletteStyle(palette)}><Blobs seed={look.id} /></div>

      {canEdit && (
        <>
          <label className="g-lab" htmlFor="g-look-name">Name</label>
          <input
            id="g-look-name"
            className="g-inp"
            value={name}
            maxLength={60}
            onChange={(e) => setName(e.target.value)}
            onBlur={commitName}
            onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
          />
        </>
      )}

      <div className="g-menu">
        {canRecord && (
          <button
            type="button"
            className="g-k"
            disabled={recording || actions.busy}
            onClick={async () => { setUpdated(false); await onRecord(); setUpdated(true); }}
          >
            {updated && !recordFailed ? 'Updated from stage' : 'Update from stage'}
            <small>Replace what this look holds with what the lights are doing now.</small>
          </button>
        )}
        {canEdit && (
          <button type="button" className="g-k" onClick={onEditLights}>
            Edit lights
            <small>Set the level and colour of each light in this look.</small>
          </button>
        )}
        {canEdit && (
          <button
            type="button"
            className="g-k"
            disabled={actions.busy}
            onClick={async () => { if (await actions.duplicateLook(look.id)) onClose(); }}
          >
            Duplicate
            <small>Make a copy to change without losing this one.</small>
          </button>
        )}
      </div>

      {canEdit && (
        <div className="g-li" style={{ marginTop: 14 }}>
          <div className="g-l">
            <b id="g-look-nocue">Leave out of cues</b>
            <small>When you record a cue while this look is up, its light is not captured.</small>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={look.excludeFromCues === true}
            aria-labelledby="g-look-nocue"
            className={`g-sw ${look.excludeFromCues === true ? 'g-on' : ''}`}
            disabled={actions.busy}
            onClick={() => actions.setExcludeFromCues(look.id, look.excludeFromCues !== true)}
          />
        </div>
      )}

      {canEdit && (
        <div className="g-menu">
          {confirmDelete ? (
            <div className="g-acts" style={{ marginTop: 0 }}>
              <button type="button" className="g-k g-ghost" onClick={() => setConfirmDelete(false)}>Keep it</button>
              <button
                type="button"
                className="g-k g-danger"
                disabled={actions.busy}
                onClick={async () => { if (await actions.deleteLook(look.id)) onClose(); }}
              >
                Delete look
              </button>
            </div>
          ) : (
            <button type="button" className="g-k g-danger" onClick={() => setConfirmDelete(true)}>
              Delete look
              <small>Removes it from this dashboard. This cannot be undone.</small>
            </button>
          )}
        </div>
      )}
    </Sheet>
  );
}

// Save what is on stage as a new look. Lights that are lit are ticked; untick any to leave them out.
export function NewLookSheet({ lights, actions, onClose }) {
  const lit = lights.filter((l) => l.level > 0);
  const [name, setName] = useState('');
  const [left, setLeft] = useState(() => new Set());
  const included = lit.filter((l) => !left.has(l.fixture.id));

  const toggle = (fixtureId) => setLeft((prev) => {
    const next = new Set(prev);
    if (next.has(fixtureId)) next.delete(fixtureId); else next.add(fixtureId);
    return next;
  });

  const save = async () => {
    if (included.length === 0) return;
    const id = await actions.createLookFromStage(name, included.map((l) => l.fixture.id));
    if (id) onClose();
  };

  return (
    <Sheet title="New look" subtitle="Saves what the lights are doing now." onClose={onClose}>
      <label className="g-lab" htmlFor="g-newlook-name" style={{ marginTop: 0 }}>Name</label>
      <input
        id="g-newlook-name"
        className="g-inp"
        value={name}
        maxLength={60}
        placeholder="For example, Bows"
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') save(); }}
      />

      <span className="g-lab">Lights in this look</span>
      {lit.length === 0 ? (
        <p className="g-empty" style={{ paddingTop: 0 }}>
          Nothing is lit. Bring some lights up on the dashboard first, then come back to save them as a look.
        </p>
      ) : (
        <div className="g-pick">
          {lit.map((l) => {
            const on = !left.has(l.fixture.id);
            return (
              <button
                type="button"
                key={l.fixture.id}
                className={`g-row g-grain ${on ? 'g-on' : ''}`}
                style={{ '--v': `${l.level}%`, width: '100%', textAlign: 'left' }}
                role="checkbox"
                aria-checked={on}
                onClick={() => toggle(l.fixture.id)}
              >
                <div className="g-fill" style={{ background: fillGradient(l.colour || NO_COLOUR) }} />
                <div className="g-tx">
                  <b>{l.fixture.name || l.fixture.id}</b>
                  <span>{on ? `At ${l.level}` : 'Left out'}</span>
                </div>
                <span className={`g-pw ${on ? 'g-on' : ''}`} aria-hidden="true">{on ? <Icon.check /> : null}</span>
              </button>
            );
          })}
        </div>
      )}

      <div className="g-acts">
        <button type="button" className="g-k g-ghost" onClick={onClose}>Cancel</button>
        <button type="button" className="g-k g-primary" disabled={included.length === 0 || actions.busy} onClick={save}>Save look</button>
      </div>
    </Sheet>
  );
}

const typesByChannel = (profile) => {
  const map = {};
  if (Array.isArray(profile?.controls)) {
    profile.controls.forEach((control) => (control.components || []).forEach((comp) => { if (comp?.name) map[comp.name] = comp.type; }));
  } else {
    (profile?.channels || []).forEach((ch) => { if (ch?.name) map[ch.name] = String(ch.name).toLowerCase(); });
  }
  return map;
};

function EditorLight({ definition, profile, values, expanded, onToggle, onChannel, onLevel }) {
  const shown = fixtureColor(profile, values);
  const types = useMemo(() => typesByChannel(profile), [profile]);
  const hasLevel = Object.values(types).some((t) => t === 'intensity' || t === 'red');
  const { shown: level, handlers } = useDragLevel({
    value: shown.level,
    disabled: !hasLevel,
    onChange: onLevel,
    onTap: onToggle
  });
  const on = level > 0;
  return (
    <div className="g-ed">
      <div
        className={`g-row g-grain ${on ? 'g-on' : ''}`}
        style={{ '--v': `${level}%` }}
        role="slider"
        tabIndex={0}
        aria-label={`${definition.fixtureName} level in this look. Press Enter for every channel.`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={level}
        aria-expanded={expanded}
        {...handlers}
      >
        <div className="g-fill" style={{ background: fillGradient(shown.color || NO_COLOUR) }} />
        <div className="g-tx">
          <b>{definition.fixtureName}</b>
          <span>{on ? 'In this look' : 'Not in this look'}</span>
        </div>
        <span className="g-pc g-x">{level}</span>
      </div>
      {expanded && (
        <div className="g-chs">
          {definition.channels.map((channel) => {
            const value = Math.round(Number(values?.[channel.name]) || 0);
            const id = `g-ch-${definition.fixtureId}-${channel.name}`;
            return (
              <div className="g-ch" key={channel.name}>
                <label htmlFor={id}>{channel.label}</label>
                <input
                  id={id}
                  type="range"
                  className="g-range"
                  min={0}
                  max={100}
                  step={1}
                  value={value}
                  onChange={(e) => onChannel(channel.name, Number(e.target.value))}
                />
                <output htmlFor={id}>{value}</output>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// Edit what a look holds, light by light. Nothing is sent or saved until Save.
export function LookEditor({ look, controller, profilesById, actions, onClose }) {
  const { activeLayout, config, getLayoutFixtureDefinitions } = controller;
  const definitions = useMemo(
    () => getLayoutFixtureDefinitions(activeLayout, config),
    [getLayoutFixtureDefinitions, activeLayout, config]
  );
  const fixturesById = useMemo(() => {
    const map = {};
    (config?.fixtures || []).forEach((f) => { if (f?.id) map[f.id] = f; });
    return map;
  }, [config?.fixtures]);

  const [draft, setDraft] = useState(() => {
    const start = {};
    definitions.forEach((definition) => {
      start[definition.fixtureId] = {};
      definition.channels.forEach((channel) => {
        const n = Number(look.targets?.[definition.fixtureId]?.[channel.name]);
        start[definition.fixtureId][channel.name] = Number.isFinite(n) ? clamp(n) : 0;
      });
    });
    return start;
  });
  const [open, setOpen] = useState(null);

  const setChannel = (fixtureId, channel, value) => setDraft((prev) => ({
    ...prev,
    [fixtureId]: { ...prev[fixtureId], [channel]: clamp(value) }
  }));

  // Dragging a light's bar sets its dimmer if it has one; otherwise it scales the colour, keeping the hue.
  const setLevel = (fixtureId, profile, level) => setDraft((prev) => {
    const current = { ...prev[fixtureId] };
    const types = typesByChannel(profile);
    const names = Object.keys(types);
    const dimmer = names.find((n) => types[n] === 'intensity');
    const rgb = ['red', 'green', 'blue'].map((t) => names.find((n) => types[n] === t));
    const hasRgb = rgb.every(Boolean);
    if (dimmer) {
      current[dimmer] = level;
      // A dimmer with colour at black would stay dark: give it white to dim.
      if (hasRgb && level > 0 && Math.max(...rgb.map((n) => current[n] || 0)) <= 0) rgb.forEach((n) => { current[n] = 100; });
    } else if (hasRgb) {
      const peak = Math.max(...rgb.map((n) => current[n] || 0));
      rgb.forEach((n) => { current[n] = peak > 0 ? clamp(((current[n] || 0) / peak) * level) : level; });
    }
    return { ...prev, [fixtureId]: current };
  });

  const palette = targetsPalette(draft, config?.fixtures, profilesById);
  const save = async () => { if (await actions.saveLookTargets(look.id, draft)) onClose(); };

  return (
    <Sheet title={`Edit ${look.name || 'look'}`} subtitle="Nothing changes on stage until you save." onClose={onClose} wide>
      <div className="g-lksw g-grain" style={{ ...paletteStyle(palette), marginBottom: 16 }}><Blobs seed={look.id} /></div>
      {definitions.length === 0 && <p className="g-empty">This dashboard has no lights to put in a look.</p>}
      {definitions.map((definition) => {
        const profile = profilesById[fixturesById[definition.fixtureId]?.profileId];
        return (
          <EditorLight
            key={definition.fixtureId}
            definition={definition}
            profile={profile}
            values={draft[definition.fixtureId]}
            expanded={open === definition.fixtureId}
            onToggle={() => setOpen((prev) => (prev === definition.fixtureId ? null : definition.fixtureId))}
            onChannel={(channel, value) => setChannel(definition.fixtureId, channel, value)}
            onLevel={(level) => setLevel(definition.fixtureId, profile, level)}
          />
        );
      })}
      <div className="g-acts">
        <button type="button" className="g-k g-ghost" onClick={onClose}>Cancel</button>
        <button type="button" className="g-k g-primary" disabled={actions.busy} onClick={save}>Save look</button>
      </div>
    </Sheet>
  );
}
