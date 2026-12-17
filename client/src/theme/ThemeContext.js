import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { useWebSocketContext } from '../contexts/WebSocketContext';
import { apiFetch } from '../utils/api';
import { mix } from './palette';

// Which interface the app draws. It is one setting for the whole installation (saved with the
// server's settings), so every device shows the same one. Classic is the original interface and
// stays available as the fallback.
export const UI_THEMES = ['classic', 'gradient'];
export const DEFAULT_ACCENT = '#b3a6ff';

const LAST_KEY = 'dmx-ui:last';
const OVERRIDE_KEY = 'dmx-ui:override';

const readJson = (storage, key) => {
  try {
    const parsed = JSON.parse(storage.getItem(key));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (err) {
    return null;
  }
};

const normalize = (webServer) => ({
  theme: UI_THEMES.includes(webServer?.uiTheme) ? webServer.uiTheme : 'classic',
  motion: webServer?.uiMotion !== false,
  accent: /^#[0-9a-f]{6}$/i.test(String(webServer?.uiAccent || '')) ? webServer.uiAccent : DEFAULT_ACCENT
});

// "?ui=classic" or "?ui=gradient" on any address shows that interface in this browser tab only,
// without changing the setting. It is the way back if the setting cannot be reached.
const readOverride = () => {
  try {
    const fromUrl = new URLSearchParams(window.location.search).get('ui');
    if (UI_THEMES.includes(fromUrl)) {
      window.sessionStorage.setItem(OVERRIDE_KEY, fromUrl);
      return fromUrl;
    }
    if (fromUrl === 'auto') {
      window.sessionStorage.removeItem(OVERRIDE_KEY);
      return null;
    }
    const stored = window.sessionStorage.getItem(OVERRIDE_KEY);
    return UI_THEMES.includes(stored) ? stored : null;
  } catch (err) {
    return null;
  }
};

// Phones and tablets with little memory get the still version: same colours and grain, but no
// live warp filter and no drifting, which are the expensive parts.
const detectLite = () => {
  try {
    return typeof navigator !== 'undefined' && Number(navigator.deviceMemory) > 0 && Number(navigator.deviceMemory) <= 4;
  } catch (err) {
    return false;
  }
};

const ThemeContext = createContext({ theme: 'classic', motion: true, accent: DEFAULT_ACCENT, lite: false, ready: false });

export const useTheme = () => useContext(ThemeContext);

export function ThemeProvider({ children }) {
  const { configVersion } = useWebSocketContext();
  // Start from what this browser showed last time so the first paint is already right.
  const [saved, setSaved] = useState(() => readJson(window.localStorage, LAST_KEY));
  const [failed, setFailed] = useState(false);
  const [override] = useState(readOverride);
  const [lite] = useState(detectLite);

  useEffect(() => {
    let cancelled = false;
    apiFetch('/api/config')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`status ${res.status}`))))
      .then((config) => {
        if (cancelled) return;
        const next = normalize(config?.webServer);
        setSaved(next);
        try {
          window.localStorage.setItem(LAST_KEY, JSON.stringify(next));
        } catch (err) {
          // Private browsing: nothing to remember, the next load just asks the server again.
        }
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [configVersion]);

  const value = useMemo(() => {
    const base = saved ? normalize({ uiTheme: saved.theme, uiMotion: saved.motion, uiAccent: saved.accent }) : normalize(null);
    return {
      ...base,
      theme: override || base.theme,
      lite,
      ready: Boolean(saved) || failed || Boolean(override)
    };
  }, [saved, failed, override, lite]);

  useEffect(() => {
    const root = document.documentElement;
    const gradient = value.theme === 'gradient';
    root.classList.toggle('ui-gradient', gradient);
    root.classList.toggle('ui-still', gradient && !value.motion);
    root.classList.toggle('ui-lite', gradient && value.lite);
    if (gradient) {
      root.style.setProperty('--g-accent', value.accent);
      root.style.setProperty('--g-accent-ink', mix(value.accent, '#0a0816', 0.86));
      root.style.setProperty('--g-accent-soft', mix(value.accent, '#17171a', 0.78));
    }
    return () => {
      root.classList.remove('ui-gradient', 'ui-still', 'ui-lite');
    };
  }, [value.theme, value.motion, value.lite, value.accent]);

  // Until we know which interface to draw, draw nothing rather than flash the wrong one.
  if (!value.ready) return null;
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
