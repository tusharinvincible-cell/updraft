'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('updraft', {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (settings, apiKey) => ipcRenderer.invoke('settings:save', { settings, apiKey }),
  clearKey: (provider) => ipcRenderer.invoke('settings:clear-key', provider),
  listModels: () => ipcRenderer.invoke('models:list'),
  checkPermissions: () => ipcRenderer.invoke('permissions:check'),
  openPermission: (kind) => ipcRenderer.invoke('permissions:open', kind),
  run: (text) => ipcRenderer.invoke('task:run', text),
  stop: () => ipcRenderer.invoke('task:stop'),
  answer: (requestId, answer) => ipcRenderer.send('agent:answer', { requestId, answer }),
  on: (channel, fn) => {
    const allowed = ['agent:event', 'agent:approve', 'agent:ask', 'overlay:pointer'];
    if (!allowed.includes(channel)) return () => {};
    const handler = (_e, payload) => fn(payload);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  },
});
