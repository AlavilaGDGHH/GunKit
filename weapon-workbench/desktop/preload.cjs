const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('gunKitDesktop', {
  filePath: file => webUtils.getPathForFile(file),
  beginSave: name => ipcRenderer.invoke('project:begin', name),
  saveAsset: bytes => ipcRenderer.invoke('project:asset', bytes),
  finishSave: project => ipcRenderer.invoke('project:finish', project),
  openProject: () => ipcRenderer.invoke('project:open'),
  openSavedProject: path => ipcRenderer.invoke('project:open-saved', path),
  projectLibrary: () => ipcRenderer.invoke('project:library'),
  resetProject: () => ipcRenderer.invoke('project:reset'),
  rememberGame: source => ipcRenderer.invoke('game:remember', source),
  openAsset: key => ipcRenderer.invoke('project:read', key),
  finishOpen: useSelectedFile => ipcRenderer.invoke('project:accept', useSelectedFile),
  restoreGame: source => ipcRenderer.invoke('game:restore', source),
  gameFile: key => ipcRenderer.invoke('game:loose', key),
  readGame: (key, start, end) => ipcRenderer.invoke('game:read', key, start, end),
  beginExport: (name, size) => ipcRenderer.invoke('export:begin', name, size),
  writeExport: bytes => ipcRenderer.invoke('export:write', bytes),
  finishExport: success => ipcRenderer.invoke('export:finish', success),
});
