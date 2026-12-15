// Client authentication and authorization manager
const config = require('./config');
const { isLoopbackAddress } = require('./clientIds');

const VALID_ROLES = ['viewer', 'controller', 'moderator', 'editor'];
const MAX_NICKNAME_LENGTH = 40;

// Client ids used throughout this file are the PUBLIC ids (see clientIds.js),
// never the secret a device authenticates with.
class ClientManager {
  constructor() {
    // clientId -> { sockets: Set<ws>, lastSeen, ip, userAgent }
    // One device can have several tabs open, so each client has a set of sockets.
    this.activeConnections = new Map();
  }

  // Check if connection is from this computer
  isLocalhost(req) {
    return isLoopbackAddress(req?.socket?.remoteAddress);
  }

  // Get or create client entry
  getOrCreateClient(clientId, req, shortId) {
    const currentConfig = config.get();

    if (!currentConfig.clients) {
      currentConfig.clients = [];
    }

    let client = currentConfig.clients.find(c => c.id === clientId);

    const ip = req.socket.remoteAddress;
    const userAgent = req.headers['user-agent'] || 'Unknown';
    const now = Date.now();
    const isLocalhost = this.isLocalhost(req);

    if (!client) {
      // New client - create entry with default role from config
      const configuredRole = currentConfig.webServer?.defaultClientRole;
      const defaultRole = VALID_ROLES.includes(configuredRole) ? configuredRole : 'viewer';
      client = {
        id: clientId,
        shortId: shortId || clientId.substring(0, 6).toUpperCase(),
        role: defaultRole,
        nickname: isLocalhost ? 'Server' : '', // Default nickname for this computer
        pendingRequest: false,
        firstSeen: now,
        lastSeen: now,
        lastIp: ip,
        userAgent: userAgent,
        dashboardAccess: {}
      };

      currentConfig.clients.push(client);
      console.log(`New client registered: ${client.shortId} from ${ip} with role ${defaultRole}`);
    } else {
      client.lastSeen = now;
      client.lastIp = ip;
      client.userAgent = userAgent;
      if (!client.dashboardAccess) {
        client.dashboardAccess = {};
      }
    }

    // The computer running the server is always an editor everywhere. This is
    // decided only by the connection's address, never by anything the client says.
    if (isLocalhost) {
      client.role = 'editor';
      (currentConfig.showLayouts || []).forEach((layout) => {
        client.dashboardAccess[layout.id] = 'editor';
      });
    }

    config.update(currentConfig);
    return client;
  }

  // Register one open socket for a client
  setActive(clientId, ws, ip, userAgent) {
    const existing = this.activeConnections.get(clientId);
    const sockets = existing ? existing.sockets : new Set();
    sockets.add(ws);
    this.activeConnections.set(clientId, {
      sockets,
      lastSeen: Date.now(),
      ip,
      userAgent
    });
  }

  // Remove one socket; the client stays active while any other tab is open.
  // Without a socket argument every connection for the client is forgotten.
  setInactive(clientId, ws = null) {
    const existing = this.activeConnections.get(clientId);
    if (!existing) return;
    if (ws) {
      existing.sockets.delete(ws);
      if (existing.sockets.size > 0) return;
    }
    this.activeConnections.delete(clientId);
  }

  // Get active connection
  getActive(clientId) {
    return this.activeConnections.get(clientId);
  }

  // Send a message to every open tab of a client
  sendTo(clientId, message) {
    const connection = this.activeConnections.get(clientId);
    if (!connection) return;
    const payload = JSON.stringify(message);
    connection.sockets.forEach((socket) => {
      try {
        if (socket.readyState === 1) socket.send(payload);
      } catch (error) {
        // The socket is closing; its close handler cleans up.
      }
    });
  }

  // Tell a client its current roles (sent after any change to them)
  sendIdentity(clientId) {
    const client = (config.get().clients || []).find(c => c.id === clientId);
    if (!client) return;
    this.sendTo(clientId, {
      type: 'authResult',
      role: client.role,
      clientId: client.id,
      shortId: client.shortId,
      dashboardAccess: client.dashboardAccess || {},
      isEditorAnywhere: this.isEditorAnywhere(clientId),
      serverTime: Date.now()
    });
  }

  // Check if client is currently connected
  isActive(clientId) {
    return this.activeConnections.has(clientId);
  }

  // Get all active clients
  getActiveClients() {
    return Array.from(this.activeConnections.keys());
  }

  // Request editor access (legacy - kept for compatibility)
  requestAccess(clientId) {
    const currentConfig = config.get();
    const client = currentConfig.clients.find(c => c.id === clientId);

    if (client && client.role === 'viewer') {
      client.pendingRequest = true;
      config.update(currentConfig);
      console.log(`Access requested by: ${clientId.substring(0, 6)}`);
      return true;
    }

    return false;
  }

  // Request access for specific dashboard
  requestDashboardAccess(clientId, dashboardId) {
    const currentConfig = config.get();
    const client = currentConfig.clients.find(c => c.id === clientId);

    if (client) {
      // Initialize dashboardPendingRequests if missing
      if (!client.dashboardPendingRequests) {
        client.dashboardPendingRequests = {};
      }

      client.dashboardPendingRequests[dashboardId] = true;
      config.update(currentConfig);
      console.log(`Dashboard access requested by: ${clientId.substring(0, 6)} for dashboard ${dashboardId}`);
      return true;
    }

    return false;
  }

  // Approve client (promote to controller) - can be global or per-dashboard
  approveClient(clientId, dashboardId = null) {
    const currentConfig = config.get();
    const client = currentConfig.clients.find(c => c.id === clientId);

    if (client) {
      if (dashboardId) {
        // Per-dashboard approval
        if (!client.dashboardAccess) {
          client.dashboardAccess = {};
        }
        client.dashboardAccess[dashboardId] = 'controller';

        // Clear pending request for this dashboard
        if (client.dashboardPendingRequests) {
          delete client.dashboardPendingRequests[dashboardId];
        }

        console.log(`Client approved: ${clientId.substring(0, 6)} promoted to controller on dashboard ${dashboardId}`);

        // Notify the client if they're connected
        this.sendTo(clientId, {
            type: 'dashboardRoleUpdate',
            dashboardId: dashboardId,
            role: 'controller'
          });
        this.sendIdentity(clientId);
      } else {
        // Global approval (legacy)
        client.role = 'controller';
        client.pendingRequest = false;
        console.log(`Client approved: ${clientId.substring(0, 6)} promoted to controller globally`);

        // Notify the client if they're connected
        this.sendTo(clientId, {
            type: 'roleUpdate',
            role: 'controller'
          });
        this.sendIdentity(clientId);
      }

      config.update(currentConfig);
      return true;
    }

    return false;
  }

  // Deny client access request
  denyClient(clientId) {
    const currentConfig = config.get();
    const client = currentConfig.clients.find(c => c.id === clientId);

    if (client) {
      client.pendingRequest = false;
      config.update(currentConfig);
      console.log(`Client denied: ${clientId.substring(0, 6)} access request rejected`);

      // Notify the client if they're connected
      this.sendTo(clientId, {
          type: 'accessDenied',
          message: 'Your access request was denied'
        });
      this.sendIdentity(clientId);

      return true;
    }

    return false;
  }

  // Deny dashboard-specific access request
  denyDashboardRequest(clientId, dashboardId) {
    const currentConfig = config.get();
    const client = currentConfig.clients.find(c => c.id === clientId);

    if (client && client.dashboardPendingRequests) {
      delete client.dashboardPendingRequests[dashboardId];
      config.update(currentConfig);
      console.log(`Client denied: ${clientId.substring(0, 6)} access request rejected for dashboard ${dashboardId}`);

      // Notify the client if they're connected
      this.sendTo(clientId, {
          type: 'dashboardAccessDenied',
          dashboardId: dashboardId,
          message: 'Your access request was denied for this dashboard'
        });
      this.sendIdentity(clientId);

      return true;
    }

    return false;
  }

  // Update client role
  updateRole(clientId, role) {
    const currentConfig = config.get();
    const client = currentConfig.clients.find(c => c.id === clientId);

    if (client) {
      client.role = role;
      if (role === 'controller' || role === 'moderator' || role === 'editor') {
        client.pendingRequest = false;
      }
      config.update(currentConfig);

      // Notify the client if they're connected
      this.sendTo(clientId, {
          type: 'roleUpdate',
          role: role
        });
      this.sendIdentity(clientId);

      return true;
    }

    return false;
  }

  // Update client nickname
  updateNickname(clientId, nickname) {
    const currentConfig = config.get();
    const client = currentConfig.clients.find(c => c.id === clientId);

    if (client) {
      client.nickname = String(nickname ?? '').trim().slice(0, MAX_NICKNAME_LENGTH);
      config.update(currentConfig);
      return true;
    }

    return false;
  }

  // Check if client has permission for an action
  hasPermission(clientId, action = 'edit', dashboardId = null) {
    const currentConfig = config.get();
    const client = currentConfig.clients.find(c => c.id === clientId);

    if (!client) {
      return false; // Unknown client
    }

    // Determine which role to check (dashboard-specific or global)
    let roleToCheck = client.role;

    if (dashboardId && client.dashboardAccess && client.dashboardAccess[dashboardId]) {
      // Use dashboard-specific role if available
      roleToCheck = client.dashboardAccess[dashboardId];
    }

    if (action === 'edit') {
      // Controller, moderator, and editor can edit lights/looks
      return roleToCheck === 'controller' || roleToCheck === 'moderator' || roleToCheck === 'editor';
    }

    if (action === 'settings') {
      // Only editor can access full settings (check if editor anywhere)
      return this.isEditorAnywhere(clientId);
    }

    if (action === 'manageUsers') {
      if (dashboardId) {
        // Check per-dashboard moderator/editor status
        return roleToCheck === 'moderator' || roleToCheck === 'editor';
      }
      // For global user management, must be editor
      return client.role === 'editor';
    }

    // Viewers can view
    return true;
  }

  // Highest role a client holds anywhere (global or on any dashboard)
  getHighestRole(clientId) {
    const client = (config.get().clients || []).find(c => c.id === clientId);
    if (!client) return 'viewer';
    const roles = [client.role, ...Object.values(client.dashboardAccess || {})];
    return roles.reduce(
      (best, role) => (VALID_ROLES.indexOf(role) > VALID_ROLES.indexOf(best) ? role : best),
      'viewer'
    );
  }

  // Get all clients with connection status
  getAllClientsWithStatus() {
    const currentConfig = config.get();
    const clients = currentConfig.clients || [];

    return clients.map(client => ({
      ...client,
      isActive: this.isActive(client.id),
      shortId: client.shortId || client.id.substring(0, 6).toUpperCase()
    }));
  }

  // Remove a client
  removeClient(clientId) {
    const currentConfig = config.get();
    currentConfig.clients = currentConfig.clients.filter(c => c.id !== clientId);
    config.update(currentConfig);

    // Disconnect if active
    const connection = this.getActive(clientId);
    if (connection) {
      connection.sockets.forEach((socket) => {
        try {
          socket.close();
        } catch (error) {
          // Already closed.
        }
      });
    }
    this.setInactive(clientId);

    return true;
  }

  // ===== PER-DASHBOARD PERMISSION METHODS =====

  // Get user's role for specific dashboard
  getDashboardRole(clientId, dashboardId, req = null) {
    // Localhost is always editor
    if (req && this.isLocalhost(req)) {
      console.log(`[getDashboardRole] ${clientId.substring(0, 6)} detected as localhost -> editor`);
      return 'editor';
    }

    const currentConfig = config.get();
    const client = currentConfig.clients.find(c => c.id === clientId);

    if (!client) return 'viewer';

    // Check per-dashboard role first
    if (client.dashboardAccess && client.dashboardAccess[dashboardId]) {
      return client.dashboardAccess[dashboardId];
    }

    // Fallback to global role
    return client.role || 'viewer';
  }

  // Set user's role for specific dashboard
  setDashboardRole(clientId, dashboardId, role) {
    const currentConfig = config.get();
    const client = currentConfig.clients.find(c => c.id === clientId);

    if (!client) return false;

    // Initialize dashboardAccess if missing
    if (!client.dashboardAccess) {
      client.dashboardAccess = {};
    }

    client.dashboardAccess[dashboardId] = role;
    config.update(currentConfig);

    // Notify the client if they're connected
    this.sendTo(clientId, {
        type: 'dashboardRoleUpdate',
        dashboardId: dashboardId,
        role: role
      });
    this.sendIdentity(clientId);

    console.log(`Dashboard access updated: ${clientId.substring(0, 6)} → ${role} for dashboard ${dashboardId.substring(0, 8)}`);
    return true;
  }

  // Remove user's access from specific dashboard
  removeDashboardAccess(clientId, dashboardId) {
    const currentConfig = config.get();
    const client = currentConfig.clients.find(c => c.id === clientId);

    if (!client || !client.dashboardAccess) return false;

    delete client.dashboardAccess[dashboardId];
    config.update(currentConfig);
    this.sendIdentity(clientId);

    console.log(`Dashboard access removed: ${clientId.substring(0, 6)} from dashboard ${dashboardId.substring(0, 8)}`);
    return true;
  }

  // Check if user can access a dashboard
  canAccessDashboard(clientId, dashboardId, req = null) {
    // Localhost can access everything
    if (req && this.isLocalhost(req)) return true;

    const currentConfig = config.get();
    const client = currentConfig.clients.find(c => c.id === clientId);

    if (!client) return false;

    // Check if user has explicit dashboard access
    if (client.dashboardAccess && client.dashboardAccess[dashboardId]) {
      return true;
    }

    // Check if dashboard allows fallback to global role
    const layout = currentConfig.showLayouts?.find(l => l.id === dashboardId);
    if (layout && layout.accessControl && !layout.accessControl.requireExplicitAccess) {
      // Dashboard allows global role access
      return true;
    }

    return false;
  }

  // Check if user is editor on ANY dashboard
  isEditorAnywhere(clientId, req = null) {
    // Localhost is always editor
    if (req && this.isLocalhost(req)) return true;

    const currentConfig = config.get();
    const client = currentConfig.clients.find(c => c.id === clientId);

    if (!client) return false;

    // Check global role
    if (client.role === 'editor') return true;

    // Check any dashboard role
    if (client.dashboardAccess) {
      return Object.values(client.dashboardAccess).includes('editor');
    }

    return false;
  }

  // Get all dashboards user has access to
  getDashboardsForClient(clientId) {
    const currentConfig = config.get();
    const client = currentConfig.clients.find(c => c.id === clientId);

    if (!client) return [];

    const dashboards = [];

    // Add dashboards with explicit access
    if (client.dashboardAccess) {
      Object.keys(client.dashboardAccess).forEach(dashboardId => {
        const layout = currentConfig.showLayouts?.find(l => l.id === dashboardId);
        if (layout) {
          dashboards.push({
            id: layout.id,
            name: layout.name,
            urlSlug: layout.urlSlug,
            role: client.dashboardAccess[dashboardId]
          });
        }
      });
    }

    // Add dashboards that allow global role access
    currentConfig.showLayouts?.forEach(layout => {
      if (layout.accessControl && !layout.accessControl.requireExplicitAccess) {
        // Check if not already added
        if (!dashboards.find(d => d.id === layout.id)) {
          dashboards.push({
            id: layout.id,
            name: layout.name,
            urlSlug: layout.urlSlug,
            role: client.role || 'viewer'
          });
        }
      }
    });

    return dashboards;
  }

  // Get all clients with access to specific dashboard
  getClientsForDashboard(dashboardId) {
    const currentConfig = config.get();
    const clients = currentConfig.clients || [];

    return clients
      .filter(client => {
        // Check explicit dashboard access
        if (client.dashboardAccess && client.dashboardAccess[dashboardId]) {
          return true;
        }

        // Check if dashboard allows global role access
        const layout = currentConfig.showLayouts?.find(l => l.id === dashboardId);
        if (layout && layout.accessControl && !layout.accessControl.requireExplicitAccess) {
          return true;
        }

        return false;
      })
      .map(client => ({
        ...client,
        isActive: this.isActive(client.id),
        shortId: client.shortId || client.id.substring(0, 6).toUpperCase(),
        dashboardRole: this.getDashboardRole(client.id, dashboardId)
      }));
  }
}

module.exports = new ClientManager();
