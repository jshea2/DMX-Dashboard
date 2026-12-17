import { rgbToHsv, hsvToRgb } from '../../utils/color';

// Works out everything one fixture's dashboard card needs: what it is showing (brightness, colour,
// which looks feed it) and what happens when it is toggled or dragged. Both the Classic and the
// Gradient dashboards call this, so a light behaves the same in either. It is called while
// rendering and returns null for a fixture the dashboard cannot show.
export function buildFixtureCard(controller, fixture, profile) {
  const {
    state, htpMetadata, hsvCache, dashboardRole, profileLinkMap,
    pendingClearRef, pendingHsvSeedsRef, lastRgbByFixtureRef, lastHsvByFixtureRef, lastToggleOnBrightnessRef,
    getDisplayedChannelValue, getActiveLooksForFixture, getActiveCueForFixture, getFixtureChannelNames,
    buildOverrideFixtureSnapshot, setChannelOverrides, setFrozenChannels, setFixtureHsv, sendDashboardUpdate
  } = controller;

  // Get color preview for RGB fixtures (using HTP-computed values)
  let colorPreview = null;
  let rgbControl = null;
  let rgbComponents = null;
  let redComp = null;
  let greenComp = null;
  let blueComp = null;
  if (profile.controls && Array.isArray(profile.controls)) {
    // Find RGB control block
    rgbControl = profile.controls.find(c => c.controlType === 'RGB' || c.controlType === 'RGBW');
    if (rgbControl) {
      rgbComponents = rgbControl.components || [];
      redComp = rgbComponents.find(c => c.type === 'red');
      greenComp = rgbComponents.find(c => c.type === 'green');
      blueComp = rgbComponents.find(c => c.type === 'blue');

      if (redComp && greenComp && blueComp) {
        // Use HTP metadata for actual displayed color
        const r = Math.round(getDisplayedChannelValue(fixture.id, redComp.name) * 2.55);
        const g = Math.round(getDisplayedChannelValue(fixture.id, greenComp.name) * 2.55);
        const b = Math.round(getDisplayedChannelValue(fixture.id, blueComp.name) * 2.55);
        colorPreview = `rgb(${r}, ${g}, ${b})`;
      }
    }
  }

  // Get intensity or brightness for toggle behavior (using HTP-computed values)
  let toggleComponents = [];
  let brightnessValue = 0;
  let lookContributors = []; // Track which looks are contributing
  let intensityChannelName = null;
  let intensityDisplayValue = 0;
  let directRgb = null;
  let rgbChannelMap = null;
  let rgbHsv = null;
  let htpRgb = null;

  if (profile.controls && Array.isArray(profile.controls)) {
    // Check for dedicated Intensity control first
    const intensityControl = profile.controls.find(c => c.controlType === 'Intensity');
    if (intensityControl && intensityControl.components && intensityControl.components.length > 0) {
      toggleComponents = intensityControl.components;
      intensityChannelName = intensityControl.components[0].name;
      const meta = htpMetadata[`${fixture.id}.${intensityChannelName}`];
      const displayedIntensity = getDisplayedChannelValue(fixture.id, intensityChannelName);
      brightnessValue = displayedIntensity;
      intensityDisplayValue = displayedIntensity;
      lookContributors = meta?.contributors || [];
    } else {
      // No intensity control - check for RGB/RGBW and use those for brightness toggle
      if (rgbControl && rgbComponents) {
        if (!redComp || !greenComp || !blueComp) {
          return null;
        }

        rgbChannelMap = {
          red: redComp.name,
          green: greenComp.name,
          blue: blueComp.name
        };
        toggleComponents = rgbControl.components;
        // Calculate brightness as max of RGB HTP values
  
        const redMeta = htpMetadata[`${fixture.id}.${rgbChannelMap.red}`] || { displayValue: 0, contributors: [] };
        const greenMeta = htpMetadata[`${fixture.id}.${rgbChannelMap.green}`] || { displayValue: 0, contributors: [] };
        const blueMeta = htpMetadata[`${fixture.id}.${rgbChannelMap.blue}`] || { displayValue: 0, contributors: [] };
        const rgbMetas = [redMeta, greenMeta, blueMeta];

        // Combine contributors from all RGB channels
        const allContributors = rgbMetas.flatMap(m => m.contributors || []);
        const contributorMap = {};
        allContributors.forEach(c => {
          if (!contributorMap[c.color]) {
            contributorMap[c.color] = { color: c.color, value: c.value };
          } else {
            contributorMap[c.color].value = Math.max(contributorMap[c.color].value, c.value);
          }
        });
        lookContributors = Object.values(contributorMap);

        const fixtureState = state.fixtures?.[fixture.id] || {};
        directRgb = {
          r: fixtureState[rgbChannelMap.red] ?? 0,
          g: fixtureState[rgbChannelMap.green] ?? 0,
          b: fixtureState[rgbChannelMap.blue] ?? 0
        };
        const directMax = Math.max(directRgb.r, directRgb.g, directRgb.b, 0);

        htpRgb = {
          r: getDisplayedChannelValue(fixture.id, rgbChannelMap.red),
          g: getDisplayedChannelValue(fixture.id, rgbChannelMap.green),
          b: getDisplayedChannelValue(fixture.id, rgbChannelMap.blue)
        };
        const displayBrightness = Math.max(htpRgb.r, htpRgb.g, htpRgb.b);
        brightnessValue = displayBrightness;
        if (pendingClearRef.current.has(fixture.id)) {
          brightnessValue = 0;
        }
        intensityDisplayValue = brightnessValue;

        if (pendingClearRef.current.has(fixture.id)) {
          if (directMax === 0) {
            pendingClearRef.current.delete(fixture.id);
          }
        } else if (directMax > 0) {
          lastRgbByFixtureRef.current[fixture.id] = directRgb;
          lastHsvByFixtureRef.current[fixture.id] = rgbToHsv(directRgb.r, directRgb.g, directRgb.b);
        }

        const cachedHsv = hsvCache?.[fixture.id];
        const htpHsv = rgbToHsv(htpRgb.r, htpRgb.g, htpRgb.b);
        const useHtpHsv = lookContributors.length > 0 && displayBrightness > 0;
        const seedHsv = useHtpHsv ? htpHsv : rgbToHsv(directRgb.r, directRgb.g, directRgb.b);
        const displayHsv = useHtpHsv ? htpHsv : (cachedHsv || seedHsv);
        rgbHsv = { ...displayHsv, v: brightnessValue };
        // Avoid render-loop writes: only seed cache when missing.
        // When looks are active we still use live HTP HSV (rgbHsv) for display/override behavior.
        if (!cachedHsv) {
          // Written to the shared cache after render (see the seeding effect).
          pendingHsvSeedsRef.current[fixture.id] = { ...displayHsv, v: brightnessValue };
        }
      }
    }
  }

  if (brightnessValue > 0.01) {
    lastToggleOnBrightnessRef.current[fixture.id] = brightnessValue;
  }

  // Toggle handler
  const handleToggle = (e) => {
    if (e && e.stopPropagation) e.stopPropagation(); // Prevent navigation to detail page
    if (toggleComponents.length === 0 || dashboardRole === 'viewer') return;

    const activeLooksForFixture = getActiveLooksForFixture(fixture.id);
    const hasActiveLooks = activeLooksForFixture.length > 0;
    const isFixtureAlreadyOverridden = Boolean(state.overriddenFixtures?.[fixture.id]?.active);
    const hasActiveCue = Boolean(activeCueForFixture);
    const isCueAlreadyOverridden = Boolean(state.cueOverrides?.[fixture.id]?.active);
    const turningOff = brightnessValue > 0;

    // If looks/cues are active, toggle-on should return this fixture to automation control.
    if (!turningOff && (hasActiveLooks || hasActiveCue)) {
      const releaseValues = {};
      const fixtureChannelKeys = [];
      getFixtureChannelNames(profile).forEach(channelName => {
        releaseValues[channelName] = 0;
        fixtureChannelKeys.push(`${fixture.id}.${channelName}`);
      });

      setChannelOverrides(prev => {
        const updated = { ...prev };
        fixtureChannelKeys.forEach(key => delete updated[key]);
        return updated;
      });
      setFrozenChannels(prev => {
        const updated = { ...prev };
        fixtureChannelKeys.forEach(key => delete updated[key]);
        return updated;
      });

      sendDashboardUpdate({
        fixtures: {
          [fixture.id]: releaseValues
        },
        overriddenFixtures: {
          [fixture.id]: null
        },
        cueOverrides: {
          [fixture.id]: null
        }
      });
      return;
    }

    if (turningOff && brightnessValue > 0.01) {
      lastToggleOnBrightnessRef.current[fixture.id] = brightnessValue;
    }
    const restoreBrightness = Math.max(
      1,
      Math.min(100, Number(lastToggleOnBrightnessRef.current[fixture.id]) || 100)
    );
    const updates = {};
    let fixtureHsvPayload;

    if (intensityChannelName) {
      const newValue = turningOff ? 0 : restoreBrightness;
      toggleComponents.forEach(comp => {
        updates[comp.name] = newValue;
      });

      // Strict Dimmer+RGB: turning on with no active looks should seed RGB defaults
      const rgbControlCount = (profile.controls || []).filter(c => c.controlType === 'RGB' || c.controlType === 'RGBW').length;
      const intensityControlCount = (profile.controls || []).filter(c => c.controlType === 'Intensity').length;
      const isLegacyDimmerRgbProfile = intensityControlCount === 1 && rgbControlCount === 1 && (profile.controls || []).length === 2;
      const isStrictDimmerColor = Boolean(rgbControl?.brightnessDrivenByIntensity) || isLegacyDimmerRgbProfile;
      if (!turningOff && !hasActiveLooks && !hasActiveCue && isStrictDimmerColor && redComp && greenComp && blueComp) {
        const fixtureState = state.fixtures?.[fixture.id] || {};
        const currentRed = fixtureState[redComp.name] ?? 0;
        const currentGreen = fixtureState[greenComp.name] ?? 0;
        const currentBlue = fixtureState[blueComp.name] ?? 0;
        const displayedRed = getDisplayedChannelValue(fixture.id, redComp.name);
        const displayedGreen = getDisplayedChannelValue(fixture.id, greenComp.name);
        const displayedBlue = getDisplayedChannelValue(fixture.id, blueComp.name);
        const isCurrentlyBlack =
          Math.max(currentRed, currentGreen, currentBlue, displayedRed, displayedGreen, displayedBlue) <= 0.01;
        if (isCurrentlyBlack) {
          const dv = rgbControl?.defaultValue;
          const hasRgbDefault = dv?.type === 'rgb' || dv?.type === 'rgbw';
          const isRgbDefaultBlack = hasRgbDefault && Number(dv.r ?? 0) === 0 && Number(dv.g ?? 0) === 0 && Number(dv.b ?? 0) === 0;
          const defaultRgb = (hasRgbDefault && !isRgbDefaultBlack)
            ? {
                r: (dv.r ?? 1) * 100,
                g: (dv.g ?? 1) * 100,
                b: (dv.b ?? 1) * 100
              }
            : { r: 100, g: 100, b: 100 };
          updates[redComp.name] = defaultRgb.r;
          updates[greenComp.name] = defaultRgb.g;
          updates[blueComp.name] = defaultRgb.b;
        }
      }
    } else if (rgbControl && redComp && greenComp && blueComp) {
      if (turningOff) {
        toggleComponents.forEach(comp => {
          updates[comp.name] = 0;
        });
      } else {
        const cached = hsvCache?.[fixture.id] || rgbHsv || lastHsvByFixtureRef.current[fixture.id];
        const hsv = cached || { h: 0, s: 0, v: 100 };
        const restoredV = hsv.v > 0 ? hsv.v : restoreBrightness;
        const rgb = hsvToRgb(hsv.h, hsv.s, restoredV);
        updates[redComp.name] = rgb.r || 0;
        updates[greenComp.name] = rgb.g || 0;
        updates[blueComp.name] = rgb.b || 0;
        toggleComponents.forEach(comp => {
          if (comp.type === 'white') {
            updates[comp.name] = 0;
          }
        });
        setFixtureHsv(fixture.id, { h: hsv.h, s: hsv.s, v: restoredV });
        fixtureHsvPayload = { [fixture.id]: { h: hsv.h, s: hsv.s, v: restoredV } };
      }
    }

    const shouldSnapshotForLook = hasActiveLooks && !isFixtureAlreadyOverridden;
    const shouldSnapshotForCue = hasActiveCue && !isCueAlreadyOverridden;
    const fixtureValues = (shouldSnapshotForLook || shouldSnapshotForCue)
      ? buildOverrideFixtureSnapshot(fixture.id, profile, updates)
      : updates;

    sendDashboardUpdate({
      fixtures: {
        [fixture.id]: fixtureValues
      },
      fixtureHsv: fixtureHsvPayload,
      overriddenFixtures: hasActiveLooks ? {
        [fixture.id]: {
          active: true,
          looks: activeLooksForFixture.map(look => ({ id: look.id, color: look.color }))
        }
      } : undefined,
      cueOverrides: hasActiveCue ? {
        [fixture.id]: {
          active: true,
          dashboardId: activeCueForFixture.dashboardId,
          cueListId: activeCueForFixture.cueListId,
          cueId: activeCueForFixture.cueId
        }
      } : undefined
    });
  };

  // Check if fixture is in override mode (from server state)
  const isFixtureOverridden = state.overriddenFixtures?.[fixture.id]?.active;
  const activeCueForFixture = getActiveCueForFixture(fixture.id);
  const hasActiveCueForFixture = Boolean(activeCueForFixture);
  const isCueOverridden = state.cueOverrides?.[fixture.id]?.active;
  const isAnyOverrideActive = Boolean(isFixtureOverridden || isCueOverridden);

  // Border/glow based on intensity
  let borderColor = '#3a3a3a'; // Default border
  let boxShadow = 'none';

  if (brightnessValue > 0) {
    const intensity = brightnessValue / 100; // 0-1
    // Use white glow that scales with intensity
    const glowColor = colorPreview || `rgba(255, 255, 255, ${intensity})`;
    borderColor = colorPreview || `rgba(255, 255, 255, ${0.5 + intensity * 0.5})`;
    boxShadow = `0 0 ${12 * intensity}px ${glowColor}`;
  }

  const sliderAvailable = Boolean(intensityChannelName) || Boolean(rgbControl);
  const showToggle = toggleComponents.length > 0;
  const isProfileLinked = Boolean(profile?.id && profileLinkMap[profile.id]);

  const handleIntensityChange = (value) => {
    const activeLooksForFixture = getActiveLooksForFixture(fixture.id);
    const hasActiveLooks = activeLooksForFixture.length > 0;
    const isFixtureAlreadyOverridden = Boolean(state.overriddenFixtures?.[fixture.id]?.active);
    const hasActiveCue = Boolean(activeCueForFixture);
    const isCueAlreadyOverridden = Boolean(state.cueOverrides?.[fixture.id]?.active);

    if (pendingClearRef.current.has(fixture.id)) {
      pendingClearRef.current.delete(fixture.id);
    }
    if (value > 0.01) {
      lastToggleOnBrightnessRef.current[fixture.id] = value;
    }

    // Same composite key as everywhere else: `${fixtureId}.${channelName}`
    const intensityKey = `${fixture.id}.${intensityChannelName}`;
    setFrozenChannels(prev => {
      if (prev[intensityKey] !== undefined) {
        const updated = { ...prev };
        delete updated[intensityKey];
        return updated;
      }
      return prev;
    });

    if (hasActiveLooks || hasActiveCue) {
      setChannelOverrides(prev => (
        prev[intensityKey] ? prev : { ...prev, [intensityKey]: true }
      ));
    }

    const rgbControlCount = (profile.controls || []).filter(c => c.controlType === 'RGB' || c.controlType === 'RGBW').length;
    const intensityControlCount = (profile.controls || []).filter(c => c.controlType === 'Intensity').length;
    const isLegacyDimmerRgbProfile = intensityControlCount === 1 && rgbControlCount === 1 && (profile.controls || []).length === 2;
    const isStrictDimmerColor = Boolean(rgbControl?.brightnessDrivenByIntensity) || isLegacyDimmerRgbProfile;
    const seededRgbChannels = {};
    if (!hasActiveLooks && !hasActiveCue && isStrictDimmerColor && value > 0 && redComp && greenComp && blueComp) {
      const fixtureState = state.fixtures?.[fixture.id] || {};
      const currentRed = fixtureState[redComp.name] ?? 0;
      const currentGreen = fixtureState[greenComp.name] ?? 0;
      const currentBlue = fixtureState[blueComp.name] ?? 0;
      const displayedRed = getDisplayedChannelValue(fixture.id, redComp.name);
      const displayedGreen = getDisplayedChannelValue(fixture.id, greenComp.name);
      const displayedBlue = getDisplayedChannelValue(fixture.id, blueComp.name);
      const isCurrentlyBlack =
        Math.max(currentRed, currentGreen, currentBlue, displayedRed, displayedGreen, displayedBlue) <= 0.01;
      if (isCurrentlyBlack) {
        const dv = rgbControl?.defaultValue;
        const hasRgbDefault = dv?.type === 'rgb' || dv?.type === 'rgbw';
        const isRgbDefaultBlack = hasRgbDefault && Number(dv.r ?? 0) === 0 && Number(dv.g ?? 0) === 0 && Number(dv.b ?? 0) === 0;
        const defaultRgb = (hasRgbDefault && !isRgbDefaultBlack)
          ? {
              r: (dv.r ?? 1) * 100,
              g: (dv.g ?? 1) * 100,
              b: (dv.b ?? 1) * 100
            }
          : { r: 100, g: 100, b: 100 };
        seededRgbChannels[redComp.name] = defaultRgb.r;
        seededRgbChannels[greenComp.name] = defaultRgb.g;
        seededRgbChannels[blueComp.name] = defaultRgb.b;
      }
    }

    const shouldSnapshotForLook = hasActiveLooks && !isFixtureAlreadyOverridden;
    const shouldSnapshotForCue = hasActiveCue && !isCueAlreadyOverridden;
    const fixtureValues = (shouldSnapshotForLook || shouldSnapshotForCue)
      ? buildOverrideFixtureSnapshot(fixture.id, profile, { [intensityChannelName]: value, ...seededRgbChannels })
      : { [intensityChannelName]: value, ...seededRgbChannels };

    sendDashboardUpdate({
      fixtures: {
        [fixture.id]: fixtureValues
      },
      overriddenFixtures: hasActiveLooks ? {
        [fixture.id]: {
          active: true,
          looks: activeLooksForFixture.map(look => ({ id: look.id, color: look.color }))
        }
      } : undefined,
      cueOverrides: hasActiveCue ? {
        [fixture.id]: {
          active: true,
          dashboardId: activeCueForFixture.dashboardId,
          cueListId: activeCueForFixture.cueListId,
          cueId: activeCueForFixture.cueId
        }
      } : undefined
    });
  };

  const handleBrightnessChange = (h, s, v) => {
    const activeLooksForFixture = getActiveLooksForFixture(fixture.id);
    const hasActiveLooks = activeLooksForFixture.length > 0;
    const isFixtureAlreadyOverridden = Boolean(state.overriddenFixtures?.[fixture.id]?.active);
    const hasActiveCue = Boolean(activeCueForFixture);
    const isCueAlreadyOverridden = Boolean(state.cueOverrides?.[fixture.id]?.active);

    // Always preserve hue/saturation from the live displayed color on the card.
    // Dashboard brightness override should only change V.
    const hsvSource = rgbHsv || hsvCache?.[fixture.id];
    const nextH = hsvSource?.h ?? h;
    const nextS = hsvSource?.s ?? s;
    setFixtureHsv(fixture.id, { h: nextH, s: nextS, v });
    if (v > 0.01) {
      lastToggleOnBrightnessRef.current[fixture.id] = v;
    }
    const nextRgb = hsvToRgb(nextH, nextS, v);

    if (pendingClearRef.current.has(fixture.id)) {
      pendingClearRef.current.delete(fixture.id);
    }

    // Same composite key as everywhere else: `${fixtureId}.${channelName}`
    const rgbKeys = [redComp.name, greenComp.name, blueComp.name]
      .map(channelName => `${fixture.id}.${channelName}`);
    setFrozenChannels(prev => {
      if (!rgbKeys.some(key => prev[key] !== undefined)) return prev;
      const updated = { ...prev };
      rgbKeys.forEach(key => delete updated[key]);
      return updated;
    });

    if (hasActiveLooks || hasActiveCue) {
      setChannelOverrides(prev => {
        if (rgbKeys.every(key => prev[key])) return prev;
        const updated = { ...prev };
        rgbKeys.forEach(key => { updated[key] = true; });
        return updated;
      });
    }

    const rgbChannelUpdates = {
      [redComp.name]: nextRgb.r || 0,
      [greenComp.name]: nextRgb.g || 0,
      [blueComp.name]: nextRgb.b || 0
    };
    const shouldSnapshotForLook = hasActiveLooks && !isFixtureAlreadyOverridden;
    const shouldSnapshotForCue = hasActiveCue && !isCueAlreadyOverridden;
    const fixtureValues = (shouldSnapshotForLook || shouldSnapshotForCue)
      ? buildOverrideFixtureSnapshot(fixture.id, profile, rgbChannelUpdates)
      : rgbChannelUpdates;

    sendDashboardUpdate({
      fixtures: {
        [fixture.id]: fixtureValues
      },
      fixtureHsv: {
        [fixture.id]: { h: nextH, s: nextS, v }
      },
      overriddenFixtures: hasActiveLooks ? {
        [fixture.id]: {
          active: true,
          looks: activeLooksForFixture.map(look => ({ id: look.id, color: look.color }))
        }
      } : undefined,
      cueOverrides: hasActiveCue ? {
        [fixture.id]: {
          active: true,
          dashboardId: activeCueForFixture.dashboardId,
          cueListId: activeCueForFixture.cueListId,
          cueId: activeCueForFixture.cueId
        }
      } : undefined
    });
  };

  return {
    colorPreview, rgbControl, redComp, greenComp, blueComp, toggleComponents, brightnessValue, lookContributors,
    intensityChannelName, intensityDisplayValue, rgbHsv, htpRgb, directRgb, handleToggle, handleIntensityChange,
    handleBrightnessChange, isFixtureOverridden, activeCueForFixture, hasActiveCueForFixture, isCueOverridden,
    isAnyOverrideActive, borderColor, boxShadow, sliderAvailable, showToggle, isProfileLinked
  };
}
