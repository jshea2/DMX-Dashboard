import React, { useState, useEffect } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import Dashboard from './pages/Dashboard';
import DashboardMenu from './pages/DashboardMenu';
import SettingsPage from './pages/SettingsPage';
import DmxOutputPage from './pages/DmxOutputPage';
import FixtureDetail from './pages/FixtureDetail';
import AccessRequestNotification from './components/AccessRequestNotification';
import { WebSocketProvider, useWebSocketContext } from './contexts/WebSocketContext';
import { apiFetch } from './utils/api';
import { ThemeProvider } from './theme/ThemeContext';
import './App.css';
import '@fontsource-variable/archivo/wdth.css';
import './theme/gradient.css';

function RootRedirect() {
  const [targetPath, setTargetPath] = useState(null);

  useEffect(() => {
    let cancelled = false;

    apiFetch('/api/config')
      .then(res => res.json())
      .then(data => {
        if (cancelled) return;
        const layouts = data?.showLayouts || [];
        const activeLayout = layouts.find(l => l.id === data?.activeLayoutId) || layouts[0];
        if (activeLayout?.urlSlug) {
          setTargetPath(`/dashboard/${activeLayout.urlSlug}`);
        } else {
          setTargetPath('/dashboard');
        }
      })
      .catch(() => {
        if (!cancelled) setTargetPath('/dashboard');
      });

    return () => {
      cancelled = true;
    };
  }, []);

  if (!targetPath) return null;
  return <Navigate to={targetPath} replace />;
}

function AppContent() {
  const { role, isEditorAnywhere, dashboardAccess, configVersion, notice, clearNotice } = useWebSocketContext();
  const [pendingRequests, setPendingRequests] = useState([]);
  const [dashboardNames, setDashboardNames] = useState({});

  const managesUsers = role === 'editor' || role === 'moderator' || isEditorAnywhere ||
    Object.values(dashboardAccess || {}).some(r => r === 'moderator' || r === 'editor');

  // Dashboard names only change when the config does, so fetch them then
  // rather than pulling the whole config every few seconds.
  useEffect(() => {
    if (!managesUsers) return undefined;
    let cancelled = false;
    apiFetch('/api/config')
      .then(res => (res.ok ? res.json() : Promise.reject(new Error(`status ${res.status}`))))
      .then(config => {
        if (cancelled) return;
        const names = {};
        (config.showLayouts || []).forEach(layout => { names[layout.id] = layout.name; });
        setDashboardNames(names);
      })
      .catch(err => console.error('Failed to fetch dashboards:', err));
    return () => { cancelled = true; };
  }, [managesUsers, configVersion]);

  // Poll for pending requests if user manages access
  useEffect(() => {
    if (!managesUsers) {
      setPendingRequests([]);
      return undefined;
    }
    let cancelled = false;

    const fetchPendingRequests = () => {
      if (document.visibilityState !== 'visible') return;
      apiFetch('/api/clients')
        .then(res => (res.ok ? res.json() : Promise.reject(new Error(`status ${res.status}`))))
        .then(clients => {
          if (cancelled) return;
          // Flatten dashboard pending requests into individual notification items
          const pending = [];
          clients.forEach(client => {
            const shortId = client.shortId || client.id.substring(0, 6).toUpperCase();
            // Global pending request
            if (client.pendingRequest === true) {
              pending.push({
                clientId: client.id,
                clientNickname: client.nickname,
                shortId,
                type: 'global'
              });
            }
            // Per-dashboard pending requests
            Object.keys(client.dashboardPendingRequests || {}).forEach(dashboardId => {
              if (dashboardNames[dashboardId] === undefined) return;
              pending.push({
                clientId: client.id,
                clientNickname: client.nickname,
                shortId,
                type: 'dashboard',
                dashboardId,
                dashboardName: dashboardNames[dashboardId]
              });
            });
          });
          setPendingRequests(pending);
        })
        .catch(err => console.error('Failed to fetch pending requests:', err));
    };

    fetchPendingRequests();
    const interval = setInterval(fetchPendingRequests, 3000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [managesUsers, dashboardNames]);

  // Notices from the server (such as "you do not have permission") fade out by themselves
  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(clearNotice, 4000);
    return () => clearTimeout(timer);
  }, [notice, clearNotice]);

  const respondToRequest = (action, clientId, dashboardId = null) => {
    const url = dashboardId
      ? `/api/dashboards/${dashboardId}/clients/${clientId}/${action}`
      : `/api/clients/${clientId}/${action}`;

    apiFetch(url, { method: 'POST' })
      .then(res => {
        if (!res.ok) throw new Error(`status ${res.status}`);
        // Only clear the request once the server has actually accepted the decision
        setPendingRequests(prev => prev.filter(req =>
          !(req.clientId === clientId && req.dashboardId === dashboardId && req.type === (dashboardId ? 'dashboard' : 'global'))
        ));
      })
      .catch(err => console.error(`Failed to ${action} client:`, err));
  };

  const handleApprove = (clientId, dashboardId = null) => respondToRequest('approve', clientId, dashboardId);
  const handleDeny = (clientId, dashboardId = null) => respondToRequest('deny', clientId, dashboardId);

  return (
    <>
      <AccessRequestNotification
        pendingRequests={pendingRequests}
        onApprove={handleApprove}
        onDeny={handleDeny}
      />
      {notice && (
        <div
          className="app-notice"
          role="status"
          aria-live="polite"
          onClick={clearNotice}
          style={{
            position: 'fixed',
            left: '50%',
            bottom: '24px',
            transform: 'translateX(-50%)',
            zIndex: 10000,
            maxWidth: 'min(90vw, 420px)',
            padding: '12px 18px',
            borderRadius: '8px',
            background: '#3a2a2a',
            border: '1px solid #e2904a',
            color: '#fff',
            fontSize: '14px',
            boxShadow: '0 4px 16px rgba(0,0,0,0.4)',
            cursor: 'pointer'
          }}
        >
          {notice.message}
        </div>
      )}
      <Routes>
        <Route path="/" element={<RootRedirect />} />
        <Route path="/dashboard" element={<DashboardMenu />} />
        <Route path="/dashboard/:urlSlug" element={<Dashboard />} />
        <Route path="/fixture/:fixtureId" element={<FixtureDetail />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/dmx-output" element={<DmxOutputPage />} />
      </Routes>
    </>
  );
}

function App() {
  return (
    <Router>
      <WebSocketProvider>
        <ThemeProvider>
          <AppContent />
        </ThemeProvider>
      </WebSocketProvider>
    </Router>
  );
}

export default App;
