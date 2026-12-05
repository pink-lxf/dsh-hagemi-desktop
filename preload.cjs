const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('__hagemiCall', (json) => ipcRenderer.send('hagemi:from-pet', json));
contextBridge.exposeInMainWorld('__hagemiDesktop', {
  getRendererSource: () => ipcRenderer.invoke('hagemi:get-renderer'),
  setIgnoreMouse: (ignore) => ipcRenderer.send('hagemi:ignore-mouse', !!ignore),
  setUiBusy: (busy) => ipcRenderer.send('hagemi:ui-busy', !!busy),
  focusForChat: () => ipcRenderer.send('hagemi:focus-chat'),
  sendChat: (text) => ipcRenderer.send('hagemi:chat', String(text || '')),
  copyText: (text) => ipcRenderer.send('hagemi:copy', String(text || '')),
  inspectDroppedFile: (file) => ipcRenderer.invoke('hagemi:inspect-file', { name: file.name, path: webUtils.getPathForFile(file), size: file.size }),
  startWindowDrag: () => ipcRenderer.send('hagemi:drag-start'),
  moveWindowDrag: () => ipcRenderer.send('hagemi:drag-move'),
  endWindowDrag: () => ipcRenderer.send('hagemi:drag-end'),
  onMessage: (cb) => ipcRenderer.on('hagemi:to-pet', (_e, msg) => cb(msg)),
  onFeatureEvent: (cb) => ipcRenderer.on('hagemi:feature', (_e, ev) => cb(ev)),
});
