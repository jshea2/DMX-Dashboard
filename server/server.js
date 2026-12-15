const express = require('express');
const http = require('http');
const os = require('os');
const fs = require('fs');
const WebSocket = require('ws');
const path = require('path');

const config = require('./config');
const state = require('./state');
const outputEngine = require('./outputEngine');
const dmxEngine = require('./dmxEngine');
const clientManager = require('./clientManager');
const { runMigrations } = require('./migration');
const { publicClientId, shortIdFromSecret, isLoopbackAddress } = require('./clientIds');

const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const DEFAULT_PORT = 5120;
const VALID_ROLES = ['viewer', 'controller', 'moderator', 'editor'];
const ROLE_RANK = { viewer: 0, controller: 1, moderator: 2, editor: 3 };
// Keys of the config that make up the show itself. Operators who are not
// editors may change these (recording cues and looks) but nothing else.
const OPERATOR_CONFIG_KEYS = ['looks', 'cueLists', 'showLayouts'];
// Dashboard logos are stored inline, so configs are far larger than the 100 KB default.
const MAX_BODY_SIZE = '25mb';
const STALE_CLIENT_MS = 60 * 24 * 60 * 60 * 1000; // forget anonymous viewers after 60 days

const app = express();
const server = http.createServer(app);

// A browser page from another site must not be able to drive this server just
// because the user's browser can reach it. Browsers always say which page a
// request came from, so anything that is not our own page is refused.
// In development the React dev server proxies from a different port, so the
// check only applies to the packaged/production server.
const isAllowedOrigin = (req) => {
  if (!IS_PRODUCTION) return true;
  const origin = req.headers.origin;
  if (!origin) return true; // Not a cross-site browser request (same-page GET, the desktop app, curl)
  try {
    return new URL(origin).host === req.headers.host;
  } catch (error) {
    return false;
  }
};

const wss = new WebSocket.Server({
  server,
  maxPayload: 1024 * 1024,
  verifyClient: ({ req }) => isAllowedOrigin(req)
});

// Middleware
app.use((req, res, next) => {
  if (!isAllowedOrigin(req)) {
    return res.status(403).json({ success: false, error: 'Cross-site requests are not allowed' });
  }
  next();
});
app.use(express.json({ limit: MAX_BODY_SIZE }));
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ success: false, error: 'That is too large to save. Try a smaller logo image.' });
  }
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ success: false, error: 'Request was not valid JSON' });
  }
  next(err);
});

// Serve static React build files in production
if (IS_PRODUCTION) {
  app.use(express.static(path.join(__dirname, '../client/build')));
}

// ===== WHO IS ASKING =====

// Every request says which device it is with the X-Client-Id header (the
// device's secret). The computer running the server is always an editor.
app.use('/api', (req, res, next) => {
  const secret = req.get('x-client-id');
  const clientId = secret ? publicClientId(secret) : null;
  const isLocal = isLoopbackAddress(req.socket.remoteAddress);
  const client = clientId ? (config.get().clients || []).find(c => c.id === clientId) : null;
  req.caller = { clientId, isLocal, known: Boolean(client) };
  // Lets the desktop app confirm that whatever answers on this port is really
  // DMX Dashboard and not another program that got the port first.
  res.set('X-DMX-Dashboard', '1');
  next();
});

const roleRank = (role) => ROLE_RANK[role] ?? 0;

// The caller's role, on one dashboard if given, otherwise the best they hold anywhere.
const callerRole = (req, dashboardId = null) => {
  if (req.caller.isLocal) return 'editor';
  if (!req.caller.known) return 'viewer';
  if (dashboardId) return clientManager.getDashboardRole(req.caller.clientId, dashboardId);
  return clientManager.getHighestRole(req.caller.clientId);
};

const isEditor = (req) => req.caller.isLocal ||
  (req.caller.known && clientManager.isEditorAnywhere(req.caller.clientId));

const deny = (res, message = 'You do not have permission to do that') =>
  res.status(403).json({ success: false, error: message });

const requireEditor = (req, res, next) => (isEditor(req) ? next() : deny(res));

// Controller or above (on the given dashboard, or anywhere if none is named)
const requireOperator = (getDashboardId = () => null) => (req, res, next) =>
  (roleRank(callerRole(req, getDashboardId(req))) >= ROLE_RANK.controller ? next() : deny(res));

// Moderator or above (on the given dashboard, or anywhere if none is named)
const requireManager = (getDashboardId = () => null) => (req, res, next) =>
  (isEditor(req) || roleRank(callerRole(req, getDashboardId(req))) >= ROLE_RANK.moderator ? next() : deny(res));

const dashboardParam = (req) => req.params.dashboardId;

// Only an editor may hand out the editor role or change an existing editor.
const canAssignRole = (req, targetClientId, newRole, dashboardId = null) => {
  if (isEditor(req)) return true;
  if (newRole === 'editor') return false;
  const target = (config.get().clients || []).find(c => c.id === targetClientId);
  if (!target) return true; // The handler reports "not found".
  const targetCurrentRole = dashboardId
    ? clientManager.getDashboardRole(targetClientId, dashboardId)
    : target.role;
  return targetCurrentRole !== 'editor';
};

// ===== APPLYING CONFIG CHANGES =====

// Everything that has to follow a config change. The output engine is only
// restarted when the network settings actually changed, so saving a cue or a
// look never interrupts the DMX stream.
const networkFingerprint = () => JSON.stringify(config.get().network || {});

const applyConfigChange = (previousNetwork) => {
  state.reinitialize();
  dmxEngine.initializeUniverses();
  if (previousNetwork !== networkFingerprint()) {
    outputEngine.restart();
  }
  broadcastConfigUpdated();
};

const configError = (res, fallback) => {
  const message = config.lastError || fallback;
  const isInvalid = Boolean(config.lastError) && !/write the config file/i.test(config.lastError);
  return res.status(isInvalid ? 400 : 500).json({ success: false, error: message });
};

// REST API Routes

// Get available network interfaces
app.get('/api/network-interfaces', (req, res) => {
  const interfaces = os.networkInterfaces();
  const activeInterfaces = [];

  Object.keys(interfaces).forEach((ifname) => {
    interfaces[ifname].forEach((iface) => {
      // Only include IPv4 non-internal interfaces (active ethernet/wifi)
      if (iface.family === 'IPv4' && !iface.internal) {
        activeInterfaces.push({
          name: ifname,
          address: iface.address,
          label: `${ifname} (${iface.address})`
        });
      }
    });
  });

  res.json(activeInterfaces);
});

// Get DMX output
app.get('/api/dmx-output', (req, res) => {
  const universes = dmxEngine.computeOutput();
  res.json(universes);
});

// Get current state
app.get('/api/state', (req, res) => {
  res.json(state.get());
});

// Update state
app.post('/api/state', requireOperator((req) => req.body?.dashboardId || null), (req, res) => {
  state.update(req.body);
  res.json({ success: true, state: state.get() });
});

// The config as the caller may see it. The list of known devices is only
// included for people who manage users.
const configFor = (req) => {
  const cfg = config.get();
  if (isEditor(req) || roleRank(callerRole(req)) >= ROLE_RANK.moderator) return cfg;
  return { ...cfg, clients: [] };
};

app.get('/api/config', (req, res) => {
  res.json(configFor(req));
});

// Update config
app.post('/api/config', requireOperator(), (req, res) => {
  const current = config.get();
  const previousNetwork = networkFingerprint();
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ success: false, error: 'Config must be an object' });
  }

  let nextConfig;
  if (isEditor(req)) {
    nextConfig = { ...body };
  } else {
    // Operators can record cues and looks, but cannot change the patch,
    // network, server or access settings.
    nextConfig = { ...current };
    OPERATOR_CONFIG_KEYS.forEach((key) => {
      if (body[key] !== undefined) nextConfig[key] = body[key];
    });
    if (Array.isArray(nextConfig.showLayouts)) {
      nextConfig.showLayouts = nextConfig.showLayouts.map((layout) => {
        const existing = (current.showLayouts || []).find(l => l.id === layout?.id);
        return existing && layout ? { ...layout, accessControl: existing.accessControl } : layout;
      });
    }
  }

  // Devices and their roles are managed through the client endpoints only, so
  // a page saving an old copy of the config can never undo a role change.
  nextConfig.clients = current.clients || [];
  nextConfig.clientIdScheme = current.clientIdScheme;
  if (nextConfig.migrationVersion === undefined) nextConfig.migrationVersion = current.migrationVersion;

  if (!config.update(nextConfig)) {
    return configError(res, 'Failed to save config');
  }
  applyConfigChange(previousNetwork);
  res.json({ success: true, config: configFor(req) });
});

// Reset config to defaults
app.post('/api/config/reset', requireEditor, (req, res) => {
  const previousNetwork = networkFingerprint();
  if (!config.reset()) {
    return configError(res, 'Failed to reset config');
  }
  applyConfigChange(previousNetwork);
  res.json({ success: true, config: config.get() });
});

// Set active layout
app.post('/api/config/active-layout', requireEditor, (req, res) => {
  const { activeLayoutId } = req.body || {};
  const currentConfig = config.get();
  if (!(currentConfig.showLayouts || []).some(layout => layout.id === activeLayoutId)) {
    return res.status(404).json({ success: false, error: 'Dashboard not found' });
  }
  currentConfig.activeLayoutId = activeLayoutId;
  if (!config.update(currentConfig)) {
    return configError(res, 'Failed to update active layout');
  }
  broadcastConfigUpdated();
  res.json({ success: true, activeLayoutId });
});

// Export config
app.get('/api/config/export', requireEditor, (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', 'attachment; filename="DMX-Dashboard-Project.dmxd"');
  res.send(config.exportConfig());
});

// Import config
app.post('/api/config/import', requireEditor, (req, res) => {
  const previousNetwork = networkFingerprint();
  if (!config.importConfig(JSON.stringify(req.body ?? null))) {
    return configError(res, 'Failed to import config');
  }
  applyConfigChange(previousNetwork);
  res.json({ success: true, config: config.get() });
});

// Client management endpoints
app.get('/api/clients', requireManager(), (req, res) => {
  res.json(clientManager.getAllClientsWithStatus());
});

app.post('/api/clients/:clientId/approve', requireManager(), (req, res) => {
  const { clientId } = req.params;
  const success = clientManager.approveClient(clientId);
  if (success) {
    broadcastActiveClients();
    res.json({ success: true });
  } else {
    res.status(404).json({ success: false, error: 'Client not found' });
  }
});

app.post('/api/clients/:clientId/deny', requireManager(), (req, res) => {
  const { clientId } = req.params;
  const success = clientManager.denyClient(clientId);
  if (success) {
    broadcastActiveClients();
    res.json({ success: true });
  } else {
    res.status(404).json({ success: false, error: 'Client not found' });
  }
});

app.post('/api/clients/:clientId/role', requireManager(), (req, res) => {
  const { clientId } = req.params;
  const { role } = req.body || {};

  if (!VALID_ROLES.includes(role)) {
    return res.status(400).json({ success: false, error: 'Invalid role' });
  }
  if (!canAssignRole(req, clientId, role)) {
    return deny(res, 'Only an editor can grant or change the editor role');
  }

  const success = clientManager.updateRole(clientId, role);
  if (success) {
    broadcastActiveClients();
    res.json({ success: true });
  } else {
    res.status(404).json({ success: false, error: 'Client not found' });
  }
});

// People can name their own device; managers can name anyone's.
app.post('/api/clients/:clientId/nickname', (req, res) => {
  const { clientId } = req.params;
  const { nickname } = req.body || {};

  const isSelf = req.caller.clientId === clientId;
  if (!isSelf && !isEditor(req) && roleRank(callerRole(req)) < ROLE_RANK.moderator) {
    return deny(res);
  }

  const success = clientManager.updateNickname(clientId, nickname);
  if (success) {
    broadcastActiveClients();
    res.json({ success: true });
  } else {
    res.status(404).json({ success: false, error: 'Client not found' });
  }
});

app.delete('/api/clients/:clientId', requireManager(), (req, res) => {
  const { clientId } = req.params;
  if (!canAssignRole(req, clientId, 'viewer')) {
    return deny(res, 'Only an editor can remove an editor');
  }
  const success = clientManager.removeClient(clientId);
  if (success) {
    broadcastActiveClients();
    res.json({ success: true });
  } else {
    res.status(404).json({ success: false, error: 'Client not found' });
  }
});

// ===== DASHBOARD ACCESS API ENDPOINTS =====

// Get all clients with access to specific dashboard
app.get('/api/dashboards/:dashboardId/clients', requireManager(dashboardParam), (req, res) => {
  const { dashboardId } = req.params;
  const clients = clientManager.getClientsForDashboard(dashboardId);
  res.json(clients);
});

// Set user's role for specific dashboard
app.post('/api/dashboards/:dashboardId/clients/:clientId/role', requireManager(dashboardParam), (req, res) => {
  const { dashboardId, clientId } = req.params;
  const { role } = req.body || {};

  // Validate role
  if (!VALID_ROLES.includes(role)) {
    return res.status(400).json({ success: false, error: 'Invalid role' });
  }
  if (!canAssignRole(req, clientId, role, dashboardId)) {
    return deny(res, 'Only an editor can grant or change the editor role');
  }

  const success = clientManager.setDashboardRole(clientId, dashboardId, role);
  if (success) {
    broadcastActiveClients();
    res.json({ success: true });
  } else {
    res.status(404).json({ success: false, error: 'Client not found' });
  }
});

// Remove user from dashboard
app.delete('/api/dashboards/:dashboardId/clients/:clientId', requireManager(dashboardParam), (req, res) => {
  const { dashboardId, clientId } = req.params;
  if (!canAssignRole(req, clientId, 'viewer', dashboardId)) {
    return deny(res, 'Only an editor can remove an editor');
  }

  const success = clientManager.removeDashboardAccess(clientId, dashboardId);
  if (success) {
    broadcastActiveClients();
    res.json({ success: true });
  } else {
    res.status(404).json({ success: false, error: 'Client not found or no access to remove' });
  }
});

// Approve client for specific dashboard (promote to controller)
app.post('/api/dashboards/:dashboardId/clients/:clientId/approve', requireManager(dashboardParam), (req, res) => {
  const { dashboardId, clientId } = req.params;
  const success = clientManager.approveClient(clientId, dashboardId);
  if (success) {
    broadcastActiveClients();
    res.json({ success: true });
  } else {
    res.status(404).json({ success: false, error: 'Client not found' });
  }
});

// Deny client access request for specific dashboard
app.post('/api/dashboards/:dashboardId/clients/:clientId/deny', requireManager(dashboardParam), (req, res) => {
  const { dashboardId, clientId } = req.params;
  const success = clientManager.denyDashboardRequest(clientId, dashboardId);
  if (success) {
    broadcastActiveClients();
    res.json({ success: true });
  } else {
    res.status(404).json({ success: false, error: 'Client not found' });
  }
});

// Get the dashboards the calling device can open, with its role on each
app.get('/api/dashboards/accessible', (req, res) => {
  const { clientId, isLocal } = req.caller;

  if (!clientId && !isLocal) {
    return res.status(400).json({ error: 'Device identity is required' });
  }

  const cfg = config.get();
  const dashboards = (cfg.showLayouts || []).map(layout => {
    const userRole = isLocal ? 'editor' : clientManager.getDashboardRole(clientId, layout.id);
    const hasAccess = isLocal || clientManager.canAccessDashboard(clientId, layout.id);

    return {
      id: layout.id,
      name: layout.name,
      urlSlug: layout.urlSlug,
      backgroundColor: layout.backgroundColor,
      logo: layout.logo,
      role: userRole,  // User's actual role for this dashboard
      hasAccess: hasAccess,
      accessControl: layout.accessControl || { defaultRole: 'viewer', requireExplicitAccess: false }
    };
  }).filter(dashboard => dashboard.hasAccess);  // Only return dashboards user can access

  res.json(dashboards);
});

// Get global access matrix (all users x all dashboards)
app.get('/api/access-matrix', requireManager(), (req, res) => {
  const cfg = config.get();
  const clients = clientManager.getAllClientsWithStatus();
  const dashboards = (cfg.showLayouts || []).map(layout => ({
    id: layout.id,
    name: layout.name,
    urlSlug: layout.urlSlug
  }));

  // Build matrix: { clientId: { dashboardId: role } }
  const matrix = {};
  clients.forEach(client => {
    matrix[client.id] = {};
    dashboards.forEach(dashboard => {
      const role = clientManager.getDashboardRole(client.id, dashboard.id);
      const hasAccess = clientManager.canAccessDashboard(client.id, dashboard.id);
      matrix[client.id][dashboard.id] = hasAccess ? role : null;
    });
  });

  res.json({ clients, dashboards, matrix });
});

// ===== DASHBOARD MANAGEMENT API ENDPOINTS =====

// Update dashboard access control settings
app.post('/api/dashboards/:dashboardId/access-settings', requireEditor, (req, res) => {
  const { dashboardId } = req.params;
  const { defaultRole, requireExplicitAccess } = req.body || {};

  const cfg = config.get();
  const layout = cfg.showLayouts?.find(l => l.id === dashboardId);

  if (!layout) {
    return res.status(404).json({ success: false, error: 'Dashboard not found' });
  }

  // Validate defaultRole if provided
  if (defaultRole !== undefined && !VALID_ROLES.includes(defaultRole)) {
    return res.status(400).json({ success: false, error: 'Invalid defaultRole' });
  }

  // Update access control settings
  if (!layout.accessControl) {
    layout.accessControl = {};
  }

  if (defaultRole !== undefined) {
    layout.accessControl.defaultRole = defaultRole;
  }

  if (requireExplicitAccess !== undefined) {
    layout.accessControl.requireExplicitAccess = Boolean(requireExplicitAccess);
  }

  if (!config.update(cfg)) {
    return configError(res, 'Failed to update access settings');
  }
  broadcastConfigUpdated();
  res.json({ success: true, accessControl: layout.accessControl });
});

// Update dashboard visibility/UI settings
app.post('/api/dashboards/:dashboardId/settings', requireEditor, (req, res) => {
  const { dashboardId } = req.params;
  const { showReturnToMenuButton, showSettingsButton, showConnectedUsers, showBlackoutButton } = req.body || {};

  const cfg = config.get();
  const layout = cfg.showLayouts?.find(l => l.id === dashboardId);

  if (!layout) {
    return res.status(404).json({ success: false, error: 'Dashboard not found' });
  }

  // Update visibility settings
  if (showReturnToMenuButton !== undefined) {
    layout.showReturnToMenuButton = showReturnToMenuButton;
  }

  if (showSettingsButton !== undefined) {
    layout.showSettingsButton = showSettingsButton;
  }

  if (showConnectedUsers !== undefined) {
    layout.showConnectedUsers = showConnectedUsers;
  }

  if (showBlackoutButton !== undefined) {
    layout.showBlackoutButton = showBlackoutButton;
  }

  if (!config.update(cfg)) {
    return configError(res, 'Failed to update dashboard settings');
  }
  broadcastConfigUpdated();
  res.json({ success: true, layout });
});

// Capture current state into a look
const lookDashboardId = (req) =>
  (config.get().looks || []).find(l => l.id === req.params.lookId)?.dashboardId || null;

app.post('/api/looks/:lookId/capture', requireOperator(lookDashboardId), (req, res) => {
  const { lookId } = req.params;
  const { targets } = req.body || {};
  const cfg = config.get();

  const look = (cfg.looks || []).find(l => l.id === lookId);
  if (!look) {
    return res.status(404).json({ success: false, error: 'Look not found' });
  }

  // Use targets sent from client (current HTP-computed values)
  // This captures exactly what's displayed on the sliders
  look.targets = targets && typeof targets === 'object' && !Array.isArray(targets) ? targets : {};

  if (!config.update(cfg)) {
    return configError(res, 'Failed to save look');
  }
  broadcastConfigUpdated();
  res.json({ success: true, look });
});

// Unknown API routes get a JSON 404 rather than the app's HTML page
app.use('/api', (req, res) => {
  res.status(404).json({ success: false, error: 'Not found' });
});

// Serve React app for all other routes (in production)
if (IS_PRODUCTION) {
  app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, '../client/build', 'index.html'));
  });
}

// Any handler error becomes a JSON 500 instead of an HTML stack trace
app.use((err, req, res, next) => {
  console.error('Request failed:', err);
  if (res.headersSent) return next(err);
  res.status(500).json({ success: false, error: 'Server error' });
});

// ===== WEBSOCKET =====

const sendJson = (ws, message) => {
  if (ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(typeof message === 'string' ? message : JSON.stringify(message));
  } catch (error) {
    // The socket is closing; its close handler cleans up.
  }
};

const broadcast = (message) => {
  const payload = JSON.stringify(message);
  wss.clients.forEach((client) => sendJson(client, payload));
};

// ws repeats the HTTP server's errors on itself; without a listener a busy port
// would crash with a stack trace before the readable message below is printed.
wss.on('error', () => {});

wss.on('connection', (ws, req) => {
  let clientId = null; // public id, set once the device has identified itself
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('error', (error) => console.warn('WebSocket error:', error.message));

  // Send current state immediately
  sendJson(ws, { type: 'state', data: state.get(), serverTime: Date.now() });

  // Handle messages from client
  ws.on('message', (message) => {
    try {
      const msg = JSON.parse(message);
      if (!msg || typeof msg !== 'object') return;

      // Authentication handshake
      if (msg.type === 'auth') {
        if (typeof msg.clientId !== 'string' || msg.clientId.length < 8 || msg.clientId.length > 200) {
          sendJson(ws, { type: 'authError', message: 'Invalid clientId' });
          return;
        }

        if (clientId) clientManager.setInactive(clientId, ws);
        clientId = publicClientId(msg.clientId);

        // Get or create client entry
        const client = clientManager.getOrCreateClient(clientId, req, shortIdFromSecret(msg.clientId));

        // Mark as active
        const ip = req.socket.remoteAddress;
        const userAgent = req.headers['user-agent'] || 'Unknown';
        clientManager.setActive(clientId, ws, ip, userAgent);

        clientManager.sendIdentity(clientId);
        console.log(`Client authenticated: ${client.shortId} as ${client.role}`);

        // Broadcast active clients update to all
        broadcastActiveClients();
        return;
      }

      // Request access (viewer requesting controller for specific dashboard)
      if (msg.type === 'requestAccess') {
        const dashboardId = msg.dashboardId;
        const dashboardExists = (config.get().showLayouts || []).some(layout => layout.id === dashboardId);
        if (clientId && dashboardExists && clientManager.getDashboardRole(clientId, dashboardId) === 'viewer') {
          clientManager.requestDashboardAccess(clientId, dashboardId);
          // Broadcast to notify settings page
          broadcastActiveClients();
        }
        return;
      }

      // State update - check permissions
      if (msg.type === 'update') {
        const dashboardId = typeof msg.dashboardId === 'string' ? msg.dashboardId : null;
        // Check if client has permission to edit
        if (!clientId || !clientManager.hasPermission(clientId, 'edit', dashboardId)) {
          sendJson(ws, {
            type: 'permissionDenied',
            message: 'You do not have permission to edit. Request access from the host.'
          });
          return;
        }

        // The state store notifies its listeners, which broadcasts to everyone.
        state.update(msg.data);
      }
    } catch (error) {
      console.error('WebSocket message error:', error.message);
    }
  });

  ws.on('close', () => {
    if (clientId) {
      clientManager.setInactive(clientId, ws);
      broadcastActiveClients();
    }
  });
});

// Drop connections that have silently gone away (a phone leaving Wi-Fi never
// sends a close), so the connected-users list stays truthful.
const heartbeat = setInterval(() => {
  wss.clients.forEach((ws) => {
    if (ws.isAlive === false) {
      ws.terminate();
      return;
    }
    ws.isAlive = false;
    try {
      ws.ping();
    } catch (error) {
      ws.terminate();
    }
  });
}, 15000);

// Helper to broadcast active clients list
function broadcastActiveClients() {
  const currentConfig = config.get();
  const clients = clientManager.getActiveClients().map(id => {
    const clientData = (currentConfig.clients || []).find(c => c.id === id);
    return {
      id,
      shortId: clientData?.shortId || id.substring(0, 6).toUpperCase(),
      role: clientData?.role || 'viewer',
      nickname: clientData?.nickname || '',
      dashboardAccess: clientData?.dashboardAccess || {}
    };
  });

  broadcast({
    type: 'activeClients',
    clients,
    showConnectedUsers: currentConfig.webServer?.showConnectedUsers !== false
  });
}

function broadcastConfigUpdated() {
  broadcast({ type: 'configUpdated', version: Date.now() });
}

const broadcastState = (currentState) => {
  broadcast({ type: 'state', data: currentState, serverTime: Date.now() });
};

// Listen for state changes and broadcast to all WebSocket clients
state.addListener((newState) => {
  broadcastState(newState);
});

// Periodic state sync to prevent missed updates on slower clients
const stateSync = setInterval(() => {
  if (wss.clients.size === 0) return;
  broadcastState(state.get());
}, 1000);

// Periodic active clients sync to prevent stale role/status in UI
const clientSync = setInterval(() => {
  if (wss.clients.size === 0) return;
  broadcastActiveClients();
}, 3000);

// ===== STARTUP =====

// Bring an older config up to the current schema (a backup is kept first)
const cfg = config.get();
if (!cfg.migrationVersion || cfg.migrationVersion < 1) {
  console.log('[Server] Migrating config...');
  const configPath = process.env.DMX_CONFIG_PATH || path.join(__dirname, 'config.json');
  try {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(`${configPath}.backup`, JSON.stringify(cfg, null, 2));
  } catch (error) {
    console.warn('[Server] Could not write pre-migration backup:', error.message);
  }
  // runMigrations changes the live config object in place
  runMigrations(cfg);
  if (!config.update(cfg)) {
    console.error('[Server] Could not save migrated config:', config.lastError);
  }
  state.reinitialize();
}

// Forget anonymous viewers that have not been seen for a long time, so the
// device list does not grow forever.
{
  const current = config.get();
  const cutoff = Date.now() - STALE_CLIENT_MS;
  const kept = (current.clients || []).filter(client =>
    client.role !== 'viewer' ||
    client.nickname ||
    Object.keys(client.dashboardAccess || {}).length > 0 ||
    Object.keys(client.dashboardPendingRequests || {}).length > 0 ||
    client.pendingRequest ||
    !(client.lastSeen < cutoff)
  );
  if (kept.length !== (current.clients || []).length) {
    console.log(`[Server] Forgot ${current.clients.length - kept.length} old anonymous device(s)`);
    current.clients = kept;
    config.update(current);
  }
}

// Start output engine
outputEngine.start();

// Get server configuration
const serverCfg = config.get();
const serverPort = Number(process.env.DMX_SERVER_PORT || process.env.PORT || serverCfg.server?.port) || DEFAULT_PORT;
const serverBindAddress = serverCfg.server?.bindAddress || '0.0.0.0';

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${serverPort} is already in use by another program (or another copy of DMX Dashboard).`);
  } else if (error.code === 'EADDRNOTAVAIL') {
    console.error(`Cannot listen on ${serverBindAddress}: that address is not on this computer.`);
  } else {
    console.error('Server error:', error);
  }
  outputEngine.stop();
  process.exit(1);
});

// Start server
server.listen(serverPort, serverBindAddress, () => {
  console.log(`Server running on port ${serverPort}`);
  console.log(`Bind address: ${serverBindAddress}`);
  console.log(`Local access: http://localhost:${serverPort}`);

  const interfaces = os.networkInterfaces();
  Object.keys(interfaces).forEach((ifname) => {
    interfaces[ifname].forEach((iface) => {
      if (iface.family === 'IPv4' && !iface.internal) {
        console.log(`Network access: http://${iface.address}:${serverPort}`);
      }
    });
  });
});

// Graceful shutdown handler
let shuttingDown = false;
const shutdown = (signal) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n${signal} received. Shutting down gracefully...`);
  clearInterval(heartbeat);
  clearInterval(stateSync);
  clearInterval(clientSync);
  outputEngine.stop();
  // Open WebSockets would otherwise keep the HTTP server from closing
  wss.clients.forEach((client) => client.terminate());
  server.close(() => {
    console.log('Server closed');
    process.exit(0);
  });
  // Force exit after 3 seconds if graceful shutdown fails
  setTimeout(() => {
    console.error('Forced exit after timeout');
    process.exit(1);
  }, 3000).unref();
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGHUP', () => shutdown('SIGHUP'));
