import React, { useCallback, useEffect, useRef, useState } from 'react';

const Slider = ({
  label,
  ariaLabel,              // Optional accessible name (use when label is empty)
  value: propValue,
  min = 0,
  max = 100,
  step = 1,
  onChange,
  unit = '%',
  color,
  lookContributors = [], // Array of { color: string, value: number } for weighted mixing
  isOverridden = false,  // Boolean: is this channel overridden?
  isFrozen = false,      // Boolean: is this channel frozen after recording?
  lookIntensity = 1,     // Float 0-1: highest look intensity controlling this channel
  hasManualValue = false, // Boolean: has channel been manually adjusted?
  disabled = false,      // Boolean: disable slider for viewers
  customThumbColor = null, // Optional: custom RGB string for thumb color (e.g., 'rgb(255, 128, 0)')
  customTrackGradient = null // Optional: custom gradient string for track (e.g., 'linear-gradient(to right, #000, rgb(255,0,0))')
}) => {
  // While the user is dragging the thumb we render a local value and ignore
  // incoming prop values (server echoes), so the thumb never rubber-bands.
  const [dragValue, setDragValue] = useState(null);
  const isDraggingRef = useRef(false);
  const pendingValueRef = useRef(null);
  const changeFrameRef = useRef(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const value = dragValue !== null ? dragValue : propValue;
  const displayValue = Math.round(value);
  const [isEditingValue, setIsEditingValue] = useState(false);
  const [inputValue, setInputValue] = useState(String(displayValue));

  useEffect(() => {
    if (!isEditingValue) {
      setInputValue(String(displayValue));
    }
  }, [displayValue, isEditingValue]);

  // Send the most recent dragged value (at most one onChange per animation frame).
  const flushPendingChange = useCallback(() => {
    if (changeFrameRef.current !== null) {
      cancelAnimationFrame(changeFrameRef.current);
      changeFrameRef.current = null;
    }
    if (pendingValueRef.current === null) return;
    const next = pendingValueRef.current;
    pendingValueRef.current = null;
    if (typeof onChangeRef.current === 'function') {
      onChangeRef.current(next);
    }
  }, []);

  const endDrag = useCallback(() => {
    if (!isDraggingRef.current) return;
    isDraggingRef.current = false;
    window.removeEventListener('pointerup', endDrag);
    window.removeEventListener('pointercancel', endDrag);
    // Always deliver the final value, then resync to props.
    flushPendingChange();
    setDragValue(null);
  }, [flushPendingChange]);

  const beginDrag = useCallback(() => {
    if (disabled || isDraggingRef.current) return;
    isDraggingRef.current = true;
    // The pointer may be released outside the input, so listen on window.
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
  }, [disabled, endDrag]);

  const handleRangeChange = (e) => {
    const next = parseFloat(e.target.value);
    if (!Number.isFinite(next)) return;
    if (!isDraggingRef.current) {
      // Keyboard / programmatic change: no drag in progress, send immediately.
      onChange(next);
      return;
    }
    setDragValue(next);
    pendingValueRef.current = next;
    if (changeFrameRef.current === null) {
      changeFrameRef.current = requestAnimationFrame(() => {
        changeFrameRef.current = null;
        flushPendingChange();
      });
    }
  };

  useEffect(() => () => {
    window.removeEventListener('pointerup', endDrag);
    window.removeEventListener('pointercancel', endDrag);
    if (changeFrameRef.current !== null) {
      cancelAnimationFrame(changeFrameRef.current);
      changeFrameRef.current = null;
    }
  }, [endDrag]);

  const getStepPrecision = (stepValue) => {
    if (!Number.isFinite(stepValue) || stepValue <= 0) return 0;
    const stepText = stepValue.toString();
    if (stepText.includes('e-')) {
      const parts = stepText.split('e-');
      return parseInt(parts[1], 10) || 0;
    }
    const dotIndex = stepText.indexOf('.');
    return dotIndex >= 0 ? (stepText.length - dotIndex - 1) : 0;
  };

  const clampAndSnap = (rawValue) => {
    if (!Number.isFinite(rawValue)) return null;
    let nextValue = Math.max(min, Math.min(max, rawValue));
    const validStep = Number.isFinite(step) && step > 0 ? step : 0;
    if (validStep > 0) {
      const precision = getStepPrecision(validStep);
      nextValue = min + (Math.round((nextValue - min) / validStep) * validStep);
      nextValue = Number(nextValue.toFixed(precision));
      nextValue = Math.max(min, Math.min(max, nextValue));
    }
    return nextValue;
  };

  const startEditingValue = () => {
    if (disabled) return;
    setInputValue(String(displayValue));
    setIsEditingValue(true);
  };

  const cancelEditingValue = () => {
    setIsEditingValue(false);
    setInputValue(String(displayValue));
  };

  const commitEditingValue = () => {
    const parsed = parseFloat(inputValue);
    const snappedValue = clampAndSnap(parsed);
    if (snappedValue !== null && snappedValue !== value) {
      onChange(snappedValue);
    }
    setIsEditingValue(false);
  };

  // Color mapping for look colors and channel colors
  const colorMap = {
    purple: { r: 155, g: 74, b: 226 },
    orange: { r: 226, g: 144, b: 74 },
    cyan: { r: 74, g: 226, b: 226 },
    pink: { r: 226, g: 74, b: 144 },
    yellow: { r: 226, g: 226, b: 74 },
    blue: { r: 74, g: 144, b: 226 },
    red: { r: 226, g: 74, b: 74 },
    green: { r: 74, g: 226, b: 74 },
    intensity: { r: 255, g: 255, b: 170 },
    white: { r: 255, g: 255, b: 255 }
  };

  // Colors that get the outline-to-fill thumb effect
  const outlineFillColors = ['purple', 'orange', 'cyan', 'pink', 'yellow', 'blue', 'red', 'green', 'intensity', 'white'];
  const hasOutlineFillThumb = outlineFillColors.includes(color);

  // Get slider track gradient style
  const getSliderStyle = () => {
    // Use custom track gradient if provided
    if (customTrackGradient) {
      return {
        background: customTrackGradient
      };
    }
    if (color === 'white' || color === 'intensity') {
      return {
        background: `linear-gradient(to right, #222 0%, #fff 100%)`
      };
    }
    // Sliders with outline-fill effect get gradient from black to their color
    if (hasOutlineFillThumb && colorMap[color]) {
      const rgb = colorMap[color];
      return {
        background: `linear-gradient(to right, #111 0%, rgb(${rgb.r}, ${rgb.g}, ${rgb.b}) 100%)`
      };
    }
    return {};
  };

  // Get thumb style for sliders with outline-fill effect (outline at 0%, solid at 100%)
  const getLookThumbStyle = () => {
    // If custom thumb color is provided, use it
    if (customThumbColor) {
      return {
        '--thumb-bg': customThumbColor,
        '--thumb-border': customThumbColor
      };
    }

    if (!hasOutlineFillThumb || !colorMap[color]) return {};

    const rgb = colorMap[color];
    const intensity = value / max; // 0 to 1

    // At 0%: outline color, black center
    // At 100%: solid color
    return {
      '--thumb-bg': `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${intensity})`,
      '--thumb-border': `rgb(${rgb.r}, ${rgb.g}, ${rgb.b})`
    };
  };

  // Map color names to CSS classes
  const getThumbClass = () => {
    let className = 'slider';

    if (color === 'intensity' || color === 'white') {
      className += ' intensity-slider';
    } else if (color) {
      className += ` ${color}-slider`;
    }

    // Add manual-value class for white thumb outline
    if (hasManualValue) {
      className += ' manual-value';
    }

    // Add look-slider class for CSS variable thumb styling
    if (hasOutlineFillThumb) {
      className += ' look-slider';
    }

    return className;
  };

  // Generate outline style for slider track based on look control
  const getTrackOutlineStyle = (opacity = 1) => {
    if (isOverridden) {
      // Overridden: light grey outline
      return {
        outline: `2px solid rgba(102, 102, 102, ${opacity})`,
        outlineOffset: '2px',
        borderRadius: '8px',
        position: 'relative',
        zIndex: 0
      };
    }

    if (isFrozen) {
      // Frozen after recording: grey outline (darker than override)
      return {
        outline: `3px solid rgba(128, 128, 128, 0.7)`,
        outlineOffset: '2px',
        borderRadius: '8px',
        position: 'relative',
        zIndex: 0
      };
    }

    if (lookContributors.length === 0) {
      // No look control: no outline
      return {};
    }

    // Weighted color mixing based on each look's contribution value
    let r = 0, g = 0, b = 0;
    let totalWeight = 0;
    lookContributors.forEach(contrib => {
      const rgb = colorMap[contrib.color] || { r: 74, g: 144, b: 226 };
      const weight = contrib.value || 1;
      r += rgb.r * weight;
      g += rgb.g * weight;
      b += rgb.b * weight;
      totalWeight += weight;
    });
    if (totalWeight > 0) {
      r = Math.round(r / totalWeight);
      g = Math.round(g / totalWeight);
      b = Math.round(b / totalWeight);
    }

    return {
      outline: `3px solid rgba(${r}, ${g}, ${b}, ${opacity})`,
      outlineOffset: '2px',
      borderRadius: '8px',
      position: 'relative',
      zIndex: 0
    };
  };

  // Calculate opacity based on look intensity (0-1 scale)
  const outlineOpacity = isOverridden ? 0.6 : Math.max(0.3, lookIntensity);
  const trackOutlineStyle = getTrackOutlineStyle(outlineOpacity);

  const accessibleName = ariaLabel
    || (typeof label === 'string' && label.trim() ? label : undefined);

  return (
    <div className="slider-group">
      <div className="slider-label">
        <span>{label}</span>
        {isEditingValue ? (
          <input
            type="number"
            className="slider-value-input"
            min={min}
            max={max}
            step={step}
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            onBlur={commitEditingValue}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commitEditingValue();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                cancelEditingValue();
              }
            }}
            autoFocus
          />
        ) : (
          <button
            type="button"
            className="slider-value-button"
            onClick={startEditingValue}
            disabled={disabled}
            title={disabled ? '' : 'Click to type a value'}
          >
            {displayValue}{unit}
          </button>
        )}
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={handleRangeChange}
        onPointerDown={beginDrag}
        onBlur={endDrag}
        disabled={disabled}
        aria-label={accessibleName}
        className={getThumbClass()}
        style={{
          ...getSliderStyle(),
          ...trackOutlineStyle,
          ...getLookThumbStyle(),
          position: 'relative',
          zIndex: 1,
          opacity: disabled ? 0.5 : 1,
          cursor: disabled ? 'not-allowed' : 'pointer'
        }}
      />
    </div>
  );
};

export default Slider;
