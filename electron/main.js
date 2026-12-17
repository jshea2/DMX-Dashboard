const { app, BrowserWindow, Menu, shell, dialog } = require('electron');
const { autoUpdater } = require('electron-updater');
const path = require('path');
const fs = require('fs');
const http = require('http');
const net = require('net');
const dns = require('dns').promises;
const { fork } = require('child_process');
const { createBlankConfig, createDemoConfig } = require('../server/projectTemplates');
const {
  PROJECT_FILE_EXTENSION,
  mergeProjectIntoConfig,
  parseProjectFileContent,
  serializeProjectFile
} = require('../server/projectFile');

const DEFAULT_PORT = 5120;
const MAX_SERVER_LOG_BYTES = 5 * 1024 * 1024;
const isDev = !app.isPackaged;
const RELEASES_URL = 'https://github.com/jshea2/DMX-Dashboard/releases';

let serverProcess = null;
let serverLogPath = null;
let serverLogStream = null;
let updaterLogPath = null;
let mainWindow = null;
let serverPort = DEFAULT_PORT;
let currentProjectPath = null;
let isQuitting = false;
let serverRestartTimes = [];

// Must run before anything asks Electron for a path (the single-instance lock
// below does): the name decides the data folder, and it is fixed on first use.
app.setName('DMX Dashboard');

// Only one copy of the app may run: a second copy would fail to start its own
// server and quietly attach to the first one's.
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
}

const logUpdater = (message) => {
  try {
    if (!updaterLogPath) {
      updaterLogPath = path.join(app.getPath('userData'), 'updater.log');
    }
    fs.appendFileSync(updaterLogPath, `[${new Date().toISOString()}] ${message}\n`);
  } catch (err) {
    // Ignore logging failures.
  }
};

const getProjectMetaPath = () => path.join(app.getPath('userData'), 'project-meta.json');

const loadProjectMeta = () => {
  try {
    const raw = fs.readFileSync(getProjectMetaPath(), 'utf8');
    const meta = JSON.parse(raw);
    currentProjectPath = typeof meta?.currentProjectPath === 'string' && meta.currentProjectPath
      ? meta.currentProjectPath
      : null;
  } catch (err) {
    currentProjectPath = null;
  }
};

const saveProjectMeta = () => {
  try {
    fs.writeFileSync(
      getProjectMetaPath(),
      JSON.stringify({ currentProjectPath }, null, 2)
    );
  } catch (err) {
    console.warn('[Electron] Failed to save project metadata:', err.message);
  }
};

const setCurrentProjectPath = (nextPath) => {
  currentProjectPath = nextPath || null;
  saveProjectMeta();
};

const getApiBaseUrl = () => `http://127.0.0.1:${serverPort}`;

const fetchCurrentConfig = async () => {
  const response = await fetch(`${getApiBaseUrl()}/api/config`);
  if (!response.ok) {
    throw new Error(`Failed to fetch current config (${response.status})`);
  }
  return response.json();
};

const pushConfigToServer = async (nextConfig) => {
  const response = await fetch(`${getApiBaseUrl()}/api/config`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(nextConfig)
  });

  if (!response.ok) {
    let reason = `status ${response.status}`;
    try {
      const body = await response.json();
      if (body?.error) reason = body.error;
    } catch (err) {
      // Keep the status code as the reason.
    }
    throw new Error(`The project could not be loaded: ${reason}`);
  }

  return response.json();
};

const navigateWindowHome = () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.executeJavaScript(
    'window.location.assign("/")',
    true
  ).catch(() => {});
};

const confirmProjectReplace = async (message, detail) => {
  const result = await dialog.showMessageBox({
    type: 'warning',
    title: 'Replace current project?',
    message,
    detail,
    buttons: ['Replace Project', 'Cancel'],
    defaultId: 0,
    cancelId: 1
  });

  return result.response === 0;
};

const normalizeSavePath = (filePath) => {
  if (!filePath) return null;
  if (path.extname(filePath).toLowerCase() === `.${PROJECT_FILE_EXTENSION}`) {
    return filePath;
  }
  return `${filePath}.${PROJECT_FILE_EXTENSION}`;
};

const saveProjectToPath = async (targetPath) => {
  const currentConfig = await fetchCurrentConfig();
  fs.writeFileSync(targetPath, serializeProjectFile(currentConfig));
  setCurrentProjectPath(targetPath);
};

const getConfigPath = () => {
  if (process.env.DMX_CONFIG_PATH) {
    return process.env.DMX_CONFIG_PATH;
  }
  if (!app.isPackaged) {
    return path.join(app.getAppPath(), 'server', 'config.json');
  }
  return path.join(app.getPath('userData'), 'config.json');
};

// Versions 1.1.2 and 1.1.3 kept their data in "dmx-dashboard" instead of
// "DMX Dashboard". If a show was set up there, bring it over once, keeping a
// copy of the config it replaces.
const adoptStrayConfig = () => {
  if (!app.isPackaged || process.env.DMX_CONFIG_PATH) return;
  try {
    const strayDir = path.join(app.getPath('appData'), 'dmx-dashboard');
    const strayPath = path.join(strayDir, 'config.json');
    const configPath = getConfigPath();
    if (path.dirname(configPath) === strayDir || !fs.existsSync(strayPath)) return;

    const raw = fs.readFileSync(strayPath, 'utf8');
    const stray = JSON.parse(raw);
    const hasShow = (Array.isArray(stray.fixtures) && stray.fixtures.length > 0)
      || (Array.isArray(stray.looks) && stray.looks.length > 0);

    if (hasShow) {
      fs.mkdirSync(path.dirname(configPath), { recursive: true });
      if (fs.existsSync(configPath)) {
        fs.copyFileSync(configPath, `${configPath}.before-1.1.4`);
      }
      const tempPath = `${configPath}.tmp`;
      fs.writeFileSync(tempPath, raw);
      fs.renameSync(tempPath, configPath);
      logUpdater('Adopted config saved by 1.1.2/1.1.3 from the "dmx-dashboard" folder.');
    }
    // Either way, never look at it again.
    fs.renameSync(strayPath, `${strayPath}.migrated`);
  } catch (err) {
    console.warn('[Electron] Could not carry over the 1.1.3 config:', err.message);
  }
};

const readServerPort = () => {
  // The server gives these the same precedence over the config file.
  const envPort = Number(process.env.DMX_SERVER_PORT || process.env.PORT);
  if (Number.isInteger(envPort) && envPort > 0) {
    return envPort;
  }
  try {
    const raw = fs.readFileSync(getConfigPath(), 'utf8');
    const cfg = JSON.parse(raw);
    if (Number.isInteger(cfg?.server?.port)) {
      return cfg.server.port;
    }
  } catch (err) {
    // Ignore missing/invalid config - fall back to default port.
  }
  return DEFAULT_PORT;
};

const getAutoUpdateEnabled = () => {
  try {
    const raw = fs.readFileSync(getConfigPath(), 'utf8');
    const cfg = JSON.parse(raw);
    if (typeof cfg?.webServer?.autoUpdateCheck === 'boolean') {
      return cfg.webServer.autoUpdateCheck;
    }
  } catch (err) {
    // Ignore missing/invalid config - fall back to enabled.
  }
  return true;
};

const hasInternet = async (timeoutMs = 2000) => {
  const timeout = new Promise((resolve) => setTimeout(() => resolve(false), timeoutMs));
  const lookup = dns.lookup('github.com').then(() => true).catch(() => false);
  return Promise.race([lookup, timeout]);
};

const waitForServer = (port, retries = 60, delayMs = 250) => {
  return new Promise((resolve, reject) => {
    let attempts = 0;
    const tryOnce = () => {
      attempts += 1;
      const req = http.get(`http://127.0.0.1:${port}/api/state`, (res) => {
        res.resume();
        // Only our own server sends this header. Another program answering on
        // the same port must never be mistaken for it and shown in the window.
        const isOurs = res.headers['x-dmx-dashboard'] === '1';
        if (isOurs && res.statusCode && res.statusCode >= 200 && res.statusCode < 500) {
          resolve();
          return;
        }
        if (attempts >= retries) {
          reject(new Error(`Server not ready on port ${port}`));
          return;
        }
        setTimeout(tryOnce, delayMs);
      });
      req.on('error', () => {
        if (attempts >= retries) {
          reject(new Error(`Server not ready on port ${port}`));
          return;
        }
        setTimeout(tryOnce, delayMs);
      });
    };
    tryOnce();
  });
};

const getPortFromUrl = (urlValue) => {
  try {
    const parsed = new URL(urlValue);
    if (parsed.port) {
      return Number(parsed.port);
    }
    return parsed.protocol === 'https:' ? 443 : 80;
  } catch (err) {
    return null;
  }
};

const handleNewProject = async () => {
  const confirmed = await confirmProjectReplace(
    'Load a blank project?',
    'This replaces the current fixtures, looks, cue lists, and dashboard layouts with a blank project.'
  );
  if (!confirmed) return;

  const currentConfig = await fetchCurrentConfig();
  const nextConfig = mergeProjectIntoConfig(currentConfig, createBlankConfig());
  await pushConfigToServer(nextConfig);
  setCurrentProjectPath(null);
  navigateWindowHome();
};

const handleLoadDemo = async () => {
  const confirmed = await confirmProjectReplace(
    'Load the demo project?',
    'This replaces the current project with the built-in demo so you can explore the app.'
  );
  if (!confirmed) return;

  const currentConfig = await fetchCurrentConfig();
  const nextConfig = mergeProjectIntoConfig(currentConfig, createDemoConfig());
  await pushConfigToServer(nextConfig);
  setCurrentProjectPath(null);
  navigateWindowHome();
};

const handleOpenProject = async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    title: 'Open Project',
    properties: ['openFile'],
    filters: [
      { name: 'DMX Dashboard Project', extensions: [PROJECT_FILE_EXTENSION] },
      { name: 'JSON Files', extensions: ['json'] }
    ]
  });

  if (canceled || !filePaths?.[0]) return;

  const confirmed = await confirmProjectReplace(
    'Open this project file?',
    'This replaces the current fixtures, looks, cue lists, and dashboard layouts with the selected project file.'
  );
  if (!confirmed) return;

  const fileContents = fs.readFileSync(filePaths[0], 'utf8');
  let importedProject;
  try {
    importedProject = parseProjectFileContent(fileContents);
  } catch (err) {
    throw new Error('That file is not a DMX Dashboard project (it is not valid JSON).');
  }
  if (!importedProject || typeof importedProject !== 'object' || Array.isArray(importedProject)) {
    throw new Error('That file is not a DMX Dashboard project.');
  }
  const currentConfig = await fetchCurrentConfig();
  const nextConfig = mergeProjectIntoConfig(currentConfig, importedProject);
  await pushConfigToServer(nextConfig);
  setCurrentProjectPath(filePaths[0]);
  navigateWindowHome();
};

const handleSaveProjectAs = async () => {
  const defaultPath = currentProjectPath
    ? currentProjectPath
    : path.join(app.getPath('documents'), `DMX Dashboard Project.${PROJECT_FILE_EXTENSION}`);

  const { canceled, filePath } = await dialog.showSaveDialog({
    title: 'Save Project As',
    defaultPath,
    filters: [
      { name: 'DMX Dashboard Project', extensions: [PROJECT_FILE_EXTENSION] }
    ]
  });

  if (canceled || !filePath) return;
  await saveProjectToPath(normalizeSavePath(filePath));
};

const handleSaveProject = async () => {
  if (!currentProjectPath) {
    await handleSaveProjectAs();
    return;
  }

  await saveProjectToPath(currentProjectPath);
};

const buildApplicationMenu = () => {
  const fileMenu = {
    label: 'File',
    submenu: [
      {
        label: 'New Project',
        accelerator: 'CmdOrCtrl+N',
        click: () => handleNewProject().catch((err) => {
          dialog.showErrorBox('New Project Failed', err.message);
        })
      },
      {
        label: 'Open Project...',
        accelerator: 'CmdOrCtrl+O',
        click: () => handleOpenProject().catch((err) => {
          dialog.showErrorBox('Open Project Failed', err.message);
        })
      },
      {
        label: 'Save',
        accelerator: 'CmdOrCtrl+S',
        click: () => handleSaveProject().catch((err) => {
          dialog.showErrorBox('Save Failed', err.message);
        })
      },
      {
        label: 'Save As...',
        accelerator: 'CmdOrCtrl+Shift+S',
        click: () => handleSaveProjectAs().catch((err) => {
          dialog.showErrorBox('Save As Failed', err.message);
        })
      },
      { type: 'separator' },
      {
        label: 'Load Demo',
        accelerator: 'CmdOrCtrl+Shift+D',
        click: () => handleLoadDemo().catch((err) => {
          dialog.showErrorBox('Load Demo Failed', err.message);
        })
      },
      ...(process.platform === 'darwin'
        ? []
        : [{ type: 'separator' }, { role: 'quit' }])
    ]
  };

  const template = [
    ...(process.platform === 'darwin'
      ? [{
          label: app.name,
          submenu: [
            { role: 'about' },
            { type: 'separator' },
            { role: 'services' },
            { type: 'separator' },
            { role: 'hide' },
            { role: 'hideOthers' },
            { role: 'unhide' },
            { type: 'separator' },
            { role: 'quit' }
          ]
        }]
      : []),
    fileMenu,
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    {
      label: 'Window',
      submenu: process.platform === 'darwin'
        ? [
            { role: 'minimize' },
            { role: 'zoom' },
            { type: 'separator' },
            { role: 'front' }
          ]
        : [
            { role: 'minimize' },
            { role: 'close' }
          ]
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'DMX Dashboard Releases',
          click: () => shell.openExternal(RELEASES_URL)
        }
      ]
    }
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
};

const readBindAddress = () => {
  try {
    const cfg = JSON.parse(fs.readFileSync(getConfigPath(), 'utf8'));
    return cfg?.server?.bindAddress || '0.0.0.0';
  } catch (err) {
    return '0.0.0.0';
  }
};

const isPortFree = (port, host) => new Promise((resolve) => {
  const tester = net.createServer();
  tester.once('error', (err) => resolve(err.code !== 'EADDRINUSE'));
  tester.once('listening', () => tester.close(() => resolve(true)));
  tester.listen(port, host);
});

const findFreePort = async (busyPort, host) => {
  const candidates = [DEFAULT_PORT];
  for (let offset = 1; offset <= 20; offset += 1) {
    candidates.push(DEFAULT_PORT + offset);
  }
  for (const candidate of candidates) {
    if (candidate !== busyPort && await isPortFree(candidate, host)) {
      return candidate;
    }
  }
  return null;
};

// Remember the new port in the config so phones, QR codes and the next launch
// all agree. Before the first config exists, it only applies to this run.
const useServerPort = (port) => {
  const configPath = getConfigPath();
  try {
    const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    cfg.server = { ...(cfg.server || {}), port };
    const tempPath = `${configPath}.port-tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(cfg, null, 2));
    fs.renameSync(tempPath, configPath);
  } catch (err) {
    process.env.DMX_SERVER_PORT = String(port);
  }
};

// If another program already has our port, say so and offer a free one,
// instead of starting a server that cannot listen.
const resolvePortConflict = async () => {
  if (isDev && process.env.ELECTRON_START_URL) return true;
  if (process.env.DMX_SERVER_PORT || process.env.PORT) return true;

  for (;;) {
    const port = readServerPort();
    const host = readBindAddress();
    if (await isPortFree(port, host)) return true;

    const freePort = await findFreePort(port, host);
    const buttons = freePort ? [`Use Port ${freePort}`, 'Try Again', 'Quit'] : ['Try Again', 'Quit'];
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      title: 'Port in use',
      message: `Port ${port} is being used by another program`,
      detail: freePort
        ? `DMX Dashboard cannot start on port ${port}.\n\nSwitch to port ${freePort}, or close the other program and try again. If you switch, phones and tablets will need the new address (the QR code in Settings updates automatically).`
        : `DMX Dashboard cannot start on port ${port}. Close the other program and try again.`,
      buttons,
      defaultId: 0,
      cancelId: buttons.length - 1
    });
    const choice = buttons[response];
    if (choice === 'Quit') return false;
    if (choice !== 'Try Again' && freePort) {
      useServerPort(freePort);
    }
  }
};

const startServer = () => {
  const configPath = getConfigPath();
  const serverEntry = path.join(app.getAppPath(), 'server', 'server.js');

  if (isDev && process.env.ELECTRON_START_URL) {
    return readServerPort();
  }

  if (serverProcess) {
    return readServerPort();
  }

  serverLogPath = path.join(app.getPath('userData'), 'server.log');
  rotateServerLog(serverLogPath);
  serverLogStream = fs.createWriteStream(serverLogPath, { flags: 'a' });

  serverProcess = fork(serverEntry, [], {
    execPath: process.execPath,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      ELECTRON_RUN_AS_NODE: '1',
      DMX_CONFIG_PATH: configPath
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc']
  });

  if (serverProcess.stdout && serverLogStream) {
    serverProcess.stdout.pipe(serverLogStream);
  }
  if (serverProcess.stderr && serverLogStream) {
    serverProcess.stderr.pipe(serverLogStream);
  }

  const thisProcess = serverProcess;
  serverProcess.on('exit', (code, signal) => {
    if (serverLogStream && !serverLogStream.writableEnded) {
      serverLogStream.write(`\n[server] exited code=${code} signal=${signal}\n`);
    }
    if (serverProcess === thisProcess) {
      serverProcess = null;
    }
    if (!isQuitting) {
      handleServerCrash(code, signal);
    }
  });

  return readServerPort();
};

// Start a fresh log when the old one gets large, keeping one previous file.
const rotateServerLog = (logPath) => {
  try {
    if (fs.existsSync(logPath) && fs.statSync(logPath).size > MAX_SERVER_LOG_BYTES) {
      fs.renameSync(logPath, `${logPath}.1`);
    }
  } catch (err) {
    // Logging must never stop the app from starting.
  }
};

// The lighting server runs as a separate process. If it dies, bring it back
// rather than leaving a window that silently no longer controls anything.
const handleServerCrash = (code, signal) => {
  const now = Date.now();
  serverRestartTimes = serverRestartTimes.filter((time) => now - time < 60000);

  if (serverRestartTimes.length >= 3) {
    dialog.showErrorBox(
      'DMX Dashboard stopped working',
      `The lighting server keeps stopping (code ${code}, signal ${signal}).\n\nServer log: ${serverLogPath}\n\nQuit and reopen the app. If it happens again, send the log file.`
    );
    return;
  }

  serverRestartTimes.push(now);
  if (serverLogStream) {
    serverLogStream.end();
    serverLogStream = null;
  }
  setTimeout(async () => {
    if (isQuitting) return;
    serverPort = startServer();
    try {
      await waitForServer(serverPort);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.loadURL(`http://127.0.0.1:${serverPort}`);
      }
    } catch (err) {
      if (mainWindow && !mainWindow.isDestroyed()) {
        showLoadError(mainWindow, 'The lighting server stopped and could not be restarted.');
      }
    }
  }, 500);
};

const showLoadError = (win, message) => {
  const safeMessage = message.replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const logNote = serverLogPath ? `Server log: ${serverLogPath}` : 'Server log not available yet.';
  const html = `
    <html>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background:#1a1a2e; color:#fff; padding:32px;">
        <h2>DMX Dashboard failed to load</h2>
        <p>${safeMessage}</p>
        <p>${logNote}</p>
        <p>Try restarting the app. If it still fails, send the log file.</p>
      </body>
    </html>
  `;
  win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
};

const openExternalWebLink = (url) => {
  try {
    const { protocol } = new URL(url);
    if (protocol === 'http:' || protocol === 'https:') {
      shell.openExternal(url);
    }
  } catch (err) {
    // Not a URL; ignore it.
  }
};

const isAppUrl = (url, startUrl) => {
  try {
    const target = new URL(url);
    if (target.protocol === 'data:') return true; // The built-in error page
    return target.origin === new URL(startUrl).origin;
  } catch (err) {
    return false;
  }
};

const createWindow = async () => {
  if (!(await resolvePortConflict())) {
    isQuitting = true;
    app.quit();
    return;
  }
  const port = startServer();
  serverPort = port;
  const startUrl = process.env.ELECTRON_START_URL || `http://127.0.0.1:${port}`;
  const waitPort = getPortFromUrl(startUrl) || port;
  let serverReady = true;
  try {
    await waitForServer(waitPort);
  } catch (err) {
    serverReady = false;
    console.warn('[Electron] Server wait timeout:', err.message);
  }

  // Match the window's first paint to the chosen interface so it does not flash the other colour.
  const windowBackground = () => {
    try {
      const saved = JSON.parse(fs.readFileSync(getConfigPath(), 'utf8'));
      return saved?.webServer?.uiTheme === 'classic' ? '#1a1a2e' : '#121212';
    } catch (err) {
      return '#121212';
    }
  };

  const win = new BrowserWindow({
    width: 850,
    height: 950,
    minWidth: 400,
    minHeight: 400,
    title: 'DMX Dashboard',
    backgroundColor: windowBackground(),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js')
    }
  });

  mainWindow = win;

  if (serverReady) {
    win.loadURL(startUrl);
  } else {
    showLoadError(win, `Server did not respond on ${startUrl}.`);
  }

  win.webContents.on('did-fail-load', (_event, code, desc, _url, isMainFrame) => {
    // -3 is "aborted", which happens whenever one page load replaces another.
    if (!isMainFrame || code === -3) return;
    showLoadError(win, `Failed to load ${startUrl}. ${desc}`);
  });

  // Links open in the user's browser, and only ordinary web links: project
  // content must not be able to launch other apps or local files.
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternalWebLink(url);
    return { action: 'deny' };
  });

  // The window itself only ever shows the app.
  win.webContents.on('will-navigate', (event, url) => {
    if (isAppUrl(url, startUrl)) return;
    event.preventDefault();
    openExternalWebLink(url);
  });

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });
};

const setupAutoUpdater = () => {
  if (isDev) return;

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;

  autoUpdater.on('update-available', async (info) => {
    logUpdater(`Update available: ${JSON.stringify({ version: info?.version, files: info?.files?.map(f => f?.url) })}`);
    const currentVersion = app.getVersion();
    const result = await dialog.showMessageBox({
      type: 'info',
      title: 'Update available',
      message: `DMX Dashboard ${info.version} is available`,
      detail: `Current version: ${currentVersion}\nNew version: ${info.version}\n\nWould you like to download and install now?`,
      buttons: ['Download and Install', 'View Releases', 'Later'],
      defaultId: 0,
      cancelId: 2
    });

    if (result.response === 1) {
      shell.openExternal(RELEASES_URL);
      return;
    }

    if (result.response === 0) {
      try {
        await autoUpdater.downloadUpdate();
      } catch (err) {
        console.warn('[Updater] Download failed:', err);
        logUpdater(`Download failed: ${err?.message || err}`);
        dialog.showMessageBox({
          type: 'error',
          title: 'Update failed',
          message: 'Failed to download the update.',
          detail: `Please check your internet connection or download manually from the releases page.\n\nLog: ${updaterLogPath || path.join(app.getPath('userData'), 'updater.log')}`,
          buttons: ['OK', 'Open Releases'],
          defaultId: 0,
          cancelId: 0
        }).then(({ response }) => {
          if (response === 1) {
            shell.openExternal(RELEASES_URL);
          }
        });
      }
    }
  });

  autoUpdater.on('update-downloaded', () => {
    logUpdater('Update downloaded. Quitting to install.');
    autoUpdater.quitAndInstall();
  });

  autoUpdater.on('error', (err) => {
    console.warn('[Updater] Error:', err?.message || err);
    logUpdater(`Updater error: ${err?.message || err}`);
  });
};

const checkForUpdatesOnLaunch = async () => {
  if (isDev) return;
  if (!getAutoUpdateEnabled()) return;
  const online = await hasInternet();
  if (!online) {
    console.log('[Updater] Offline - skipping update check.');
    logUpdater('Offline - skipping update check.');
    return;
  }
  try {
    logUpdater('Checking for updates...');
    await autoUpdater.checkForUpdates();
  } catch (err) {
    console.warn('[Updater] Update check failed:', err?.message || err);
    logUpdater(`Update check failed: ${err?.message || err}`);
  }
};

app.on('second-instance', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.whenReady().then(async () => {
  if (!hasSingleInstanceLock) return;
  adoptStrayConfig();
  loadProjectMeta();
  buildApplicationMenu();
  await createWindow();
  setupAutoUpdater();
  checkForUpdatesOnLaunch();
});

app.on('activate', () => {
  if (hasSingleInstanceLock && app.isReady() && BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', () => {
  isQuitting = true;
  if (serverProcess) {
    serverProcess.kill();
    serverProcess = null;
  }
  if (serverLogStream) {
    serverLogStream.end();
    serverLogStream = null;
  }
});
