import { useCallback, useEffect, useRef, useState } from 'react';

const clamp = (n) => Math.max(0, Math.min(100, n));
const EDGE = 14; // px at each end that already count as 0 and 100, so both are easy to reach
const SLOP = 8;  // px a finger may wander before a press becomes a drag

// A bar you drag across to set a level from 0 to 100, and tap for something else.
// Sideways movement drags; up-and-down movement is left to the page so lists still scroll.
export function useDragLevel({ value, onChange, onTap, disabled = false }) {
  const [live, setLive] = useState(null);
  const press = useRef(null);
  const frame = useRef(null);
  const pending = useRef(null);
  const settle = useRef(null);
  const latest = useRef({ onChange, onTap });
  latest.current = { onChange, onTap };

  const flush = useCallback(() => {
    frame.current = null;
    if (pending.current === null) return;
    const v = pending.current;
    pending.current = null;
    latest.current.onChange?.(v);
  }, []);

  // At most one change per frame goes to the server, however fast the pointer moves.
  const send = useCallback((v) => {
    pending.current = v;
    if (frame.current === null) frame.current = requestAnimationFrame(flush);
  }, [flush]);

  useEffect(() => () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    if (settle.current) clearTimeout(settle.current);
  }, []);

  const levelAt = (clientX, rect) => clamp(Math.round(((clientX - rect.left - EDGE) / Math.max(1, rect.width - EDGE * 2)) * 100));

  const end = (commit) => {
    const p = press.current;
    press.current = null;
    if (!p) return;
    if (p.dragging) {
      if (commit && frame.current !== null) {
        cancelAnimationFrame(frame.current);
        flush();
      }
      // Hold the dragged value briefly so the bar does not flick back before the server echoes it.
      if (settle.current) clearTimeout(settle.current);
      settle.current = setTimeout(() => setLive(null), 350);
    }
  };

  const onPointerDown = (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    if (e.target.closest && e.target.closest('[data-nodrag]')) return;
    press.current = { id: e.pointerId, x: e.clientX, y: e.clientY, rect: e.currentTarget.getBoundingClientRect(), dragging: false, moved: false };
  };

  const onPointerMove = (e) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    if (!p.dragging) {
      if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return;
      p.moved = true;
      if (disabled || Math.abs(dy) > Math.abs(dx)) return;
      p.dragging = true;
      if (settle.current) clearTimeout(settle.current);
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch (err) { /* pointer already gone */ }
    }
    const v = levelAt(e.clientX, p.rect);
    setLive(v);
    send(v);
  };

  const onPointerUp = (e) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    const tapped = !p.dragging && !p.moved;
    end(true);
    if (tapped) latest.current.onTap?.();
  };

  const onPointerCancel = () => end(true);

  const onKeyDown = (e) => {
    if (e.target !== e.currentTarget) return;
    const current = live ?? value ?? 0;
    let next = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = current + (e.shiftKey ? 1 : 5);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = current - (e.shiftKey ? 1 : 5);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = 100;
    else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      // Space on a focused tile must not also fire the cue GO shortcut.
      e.stopPropagation();
      latest.current.onTap?.();
      return;
    }
    if (next === null || disabled) return;
    e.preventDefault();
    latest.current.onChange?.(clamp(Math.round(next)));
  };

  return {
    shown: live ?? value ?? 0,
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onKeyDown }
  };
}
