const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('__hagemiCall', (json) => ipcRenderer.send('hagemi:from-pet', json));
contextBridge.exposeInMainWorld('__hagemiDesktop', {
  getRendererSource: () => ipcRenderer.invoke('hagemi:get-renderer'),
  setIgnoreMouse: (ignore) => ipcRenderer.send('hagemi:ignore-mouse', !!ignore),
  startWindowDrag: () => ipcRenderer.send('hagemi:drag-start'),
  moveWindowDrag: () => ipcRenderer.send('hagemi:drag-move'),
  endWindowDrag: () => ipcRenderer.send('hagemi:drag-end'),
  onMessage: (cb) => ipcRenderer.on('hagemi:to-pet', (_e, msg) => cb(msg)),
});
