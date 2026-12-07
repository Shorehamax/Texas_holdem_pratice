const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('riverlineDesktop', {
  rank: rows => ipcRenderer.invoke('riverline-rank', rows)
});
