const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('dmxApp', {
  isDesktopApp: true
});
