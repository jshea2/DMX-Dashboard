import React, { useEffect, useRef } from 'react';
import { Icon } from '../../../theme/Smear';

// A panel that slides over the dashboard: up from the bottom on a phone, in from the right on a
// wide screen. Escape or a tap outside closes it.
export function Sheet({ title, subtitle, onClose, wide = false, children, className = '' }) {
  const ref = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const previous = document.activeElement;
    ref.current?.focus({ preventScroll: true });
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeRef.current?.();
      }
    };
    document.addEventListener('keydown', onKey, true);
    const { overflow } = document.body.style;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.body.style.overflow = overflow;
      if (previous && typeof previous.focus === 'function') previous.focus({ preventScroll: true });
    };
  }, []);

  return (
    <>
      <div className="g-scrim" onClick={onClose} />
      <div
        ref={ref}
        className={`g-sheet ${wide ? 'g-wide' : ''} ${className}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onKeyDown={(e) => {
          // Keys typed in a sheet belong to the sheet: Space here must not fire the cue GO shortcut.
          if (e.key === ' ' || e.code === 'Space') e.stopPropagation();
        }}
      >
        <div className="g-shd">
          <div className="g-tt">
            <h2 className="g-x">{title}</h2>
            {subtitle ? <p>{subtitle}</p> : null}
          </div>
          <button type="button" className="g-pill g-ic" onClick={onClose} aria-label="Close">
            <Icon.close />
          </button>
        </div>
        {children}
      </div>
    </>
  );
}
