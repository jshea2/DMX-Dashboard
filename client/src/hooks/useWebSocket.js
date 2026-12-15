import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { getClientId } from '../utils/clientIdentity';

const useWebSocket = () => {
  const [state, setState] = useState({
    blackout: false,
    looks: {},
    fixtures: {},
    overriddenFixtures: {},
    fixtureHsv: {},
    cuePlayback: {},
    cueOverrides: {}
  });

  const [connected, setConnected] = useState(false);
  const [role, setRole] = useState('viewer'); // viewer or editor
  const [shortId, setShortId] = useState('');
  const [activeClients, setActiveClients] = useState([]);
  const [showConnectedUsers, setShowConnectedUsers] = useState(true);
  const [dashboardAccess, setDashboardAccess] = useState({}); // Per-dashboard role assignments
  const [isEditorAnywhere, setIsEditorAnywhere] = useState(false); // True if editor on any dashboard
  const [hsvCache, setHsvCache] = useState({});
  const [configVersion, setConfigVersion] = useState(0);

  const [notice, setNotice] = useState(null); // { message, id } shown as a toast by the app shell

  const ws = useRef(null);
  const reconnectTimeout = useRef(null);
  const reconnectAttempts = useRef(0);
  const unmounted = useRef(false);
  const authenticated = useRef(false);
  const lastNoticeAt = useRef(0);
  // Difference between the server's clock and this device's. Cue fades are
  // timed by the server, so timestamps must be on the server's clock.
  const clockOffsetMs = useRef(null);

  const serverNow = useCallback(() => Date.now() + (clockOffsetMs.current || 0), []);

  const noteServerTime = (serverTime) => {
    if (!Number.isFinite(serverTime)) return;
    // Each sample is low by the message's travel time, so the largest one seen
    // on this connection is the closest to the truth.
    const sample = serverTime - Date.now();
    if (clockOffsetMs.current === null || sample > clockOffsetMs.current) {
      clockOffsetMs.current = sample;
    }
  };

  // One short notice at a time, however many rejected messages come back.
  const showNotice = useCallback((message) => {
    const now = Date.now();
    if (now - lastNoticeAt.current < 3000) return;
    lastNoticeAt.current = now;
    setNotice({ message, id: now });
  }, []);

  const clearNotice = useCallback(() => setNotice(null), []);

  const connect = useCallback(() => {
    if (unmounted.current) return;

    // Exactly one pending retry and one live socket at any time. The old
    // socket's handlers are detached first so closing it cannot schedule
    // another reconnect behind our back.
    if (reconnectTimeout.current) {
      clearTimeout(reconnectTimeout.current);
      reconnectTimeout.current = null;
    }
    if (ws.current) {
      const old = ws.current;
      old.onopen = null;
      old.onmessage = null;
      old.onclose = null;
      old.onerror = null;
      try {
        old.close();
      } catch (e) {
        // Already closed.
      }
      ws.current = null;
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    // In dev mode, React runs on 3001 but backend/WebSocket is on 2996.
    // In production, always use current origin host (includes port when non-default).
    const wsUrl = process.env.NODE_ENV === 'development'
      ? `${protocol}//${window.location.hostname}:2996`
      : `${protocol}//${window.location.host}`;

    const scheduleReconnect = () => {
      if (unmounted.current || reconnectTimeout.current) return;
      // Back off from 1s to 10s so a restarting server is not hammered.
      const delay = Math.min(10000, 1000 * Math.pow(1.6, reconnectAttempts.current));
      reconnectAttempts.current += 1;
      reconnectTimeout.current = setTimeout(() => {
        reconnectTimeout.current = null;
        connect();
      }, delay);
    };

    let socket;
    try {
      socket = new WebSocket(wsUrl);
    } catch (error) {
      console.error('WebSocket could not be created:', error);
      scheduleReconnect();
      return;
    }
    ws.current = socket;

    socket.onopen = () => {
      if (ws.current !== socket) return;
      reconnectAttempts.current = 0;
      clockOffsetMs.current = null;
      authenticated.current = false;
      setConnected(true);
      socket.send(JSON.stringify({ type: 'auth', clientId: getClientId() }));
    };

    socket.onmessage = (event) => {
      if (ws.current !== socket) return;
      try {
        const message = JSON.parse(event.data);

        if (message.type === 'state') {
          noteServerTime(message.serverTime);
          setState(message.data);
          if (message.data?.fixtureHsv) {
            setHsvCache(prev => {
              // Keep the same object when nothing changed, so consumers do not re-render.
              const incoming = message.data.fixtureHsv;
              const changed = Object.keys(incoming).some((id) => {
                const a = prev[id];
                const b = incoming[id];
                return !a || !b || a.h !== b.h || a.s !== b.s || a.v !== b.v;
              });
              return changed ? { ...prev, ...incoming } : prev;
            });
          }
        } else if (message.type === 'authResult') {
          // Sent after connecting and again whenever this device's roles change.
          noteServerTime(message.serverTime);
          authenticated.current = true;
          setRole(message.role);
          setShortId(message.shortId);
          setDashboardAccess(message.dashboardAccess || {});
          setIsEditorAnywhere(message.isEditorAnywhere || false);
        } else if (message.type === 'dashboardRoleUpdate') {
          setDashboardAccess(prev => ({
            ...prev,
            [message.dashboardId]: message.role
          }));
        } else if (message.type === 'roleUpdate') {
          // The page updates in place; reloading here used to throw away unsaved work.
          setRole(message.role);
        } else if (message.type === 'activeClients') {
          setActiveClients(message.clients || []);
          setShowConnectedUsers(message.showConnectedUsers !== false);
        } else if (message.type === 'configUpdated') {
          setConfigVersion(message.version || Date.now());
        } else if (
          message.type === 'permissionDenied' ||
          message.type === 'accessDenied' ||
          message.type === 'dashboardAccessDenied'
        ) {
          showNotice(message.message || 'You do not have permission to do that.');
        }
      } catch (error) {
        console.error('WebSocket message error:', error);
      }
    };

    socket.onclose = () => {
      if (ws.current !== socket) return;
      ws.current = null;
      authenticated.current = false;
      setConnected(false);
      scheduleReconnect();
    };

    socket.onerror = () => {
      // onclose follows and handles the retry.
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    unmounted.current = false;
    connect();

    // Reconnect promptly when the device wakes or comes back online, instead
    // of waiting out the retry delay.
    const reconnectIfNeeded = () => {
      if (document.visibilityState !== 'visible') return;
      const socket = ws.current;
      if (!socket || (socket.readyState !== WebSocket.OPEN && socket.readyState !== WebSocket.CONNECTING)) {
        reconnectAttempts.current = 0;
        connect();
      }
    };

    document.addEventListener('visibilitychange', reconnectIfNeeded);
    window.addEventListener('online', reconnectIfNeeded);

    return () => {
      unmounted.current = true;
      document.removeEventListener('visibilitychange', reconnectIfNeeded);
      window.removeEventListener('online', reconnectIfNeeded);
      if (reconnectTimeout.current) {
        clearTimeout(reconnectTimeout.current);
        reconnectTimeout.current = null;
      }
      if (ws.current) {
        const socket = ws.current;
        socket.onopen = null;
        socket.onmessage = null;
        socket.onclose = null;
        socket.onerror = null;
        socket.close();
        ws.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // Only run once on mount

  const sendUpdate = useCallback((updates, dashboardId = null) => {
    if (ws.current && ws.current.readyState === WebSocket.OPEN) {
      try {
        ws.current.send(JSON.stringify({
          type: 'update',
          data: updates,
          dashboardId: dashboardId || undefined
        }));
        return true;
      } catch (error) {
        console.warn('Failed to send update:', error);
      }
    }
    // Not connected: the reconnect loop is already running, and the server
    // resends the full state once it is back.
    return false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // connect is accessed via closure, no need to include it as dependency

  const requestAccess = useCallback((dashboardId) => {
    if (ws.current && ws.current.readyState === WebSocket.OPEN) {
      try {
        ws.current.send(JSON.stringify({
          type: 'requestAccess',
          dashboardId: dashboardId
        }));
        return true;
      } catch (error) {
        console.warn('Failed to send access request:', error);
      }
    }
    showNotice('Not connected to the server yet. Try again in a moment.');
    return false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // connect is accessed via closure, no need to include it as dependency

  const getDashboardRole = useCallback((dashboardId) => {
    // Return dashboard-specific role if available, otherwise fall back to global role
    return dashboardAccess[dashboardId] || role || 'viewer';
  }, [dashboardAccess, role]);

  const setFixtureHsv = useCallback((fixtureId, hsv) => {
    setHsvCache(prev => ({
      ...prev,
      [fixtureId]: hsv
    }));
  }, []);

  const resetFixtureHsv = useCallback((fixtureIds) => {
    setHsvCache(prev => {
      const next = { ...prev };
      fixtureIds.forEach(id => {
        next[id] = { h: 0, s: 0, v: 0 };
      });
      return next;
    });
  }, []);

  // One stable object, so context consumers only re-render when something changed.
  return useMemo(() => ({
    state,
    sendUpdate,
    connected,
    role,
    shortId,
    requestAccess,
    activeClients,
    showConnectedUsers,
    dashboardAccess,
    isEditorAnywhere,
    getDashboardRole,
    configVersion,
    hsvCache,
    setFixtureHsv,
    resetFixtureHsv,
    serverNow,
    notice,
    clearNotice
  }), [
    state, sendUpdate, connected, role, shortId, requestAccess, activeClients,
    showConnectedUsers, dashboardAccess, isEditorAnywhere, getDashboardRole,
    configVersion, hsvCache, setFixtureHsv, resetFixtureHsv, serverNow, notice, clearNotice
  ]);
};

export default useWebSocket;
