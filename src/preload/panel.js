'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const CHANNELS = new Set(['panel:state', 'panel:shown']);

contextBridge.exposeInMainWorld('frost', {
  platform: process.platform,
  get: () => ipcRenderer.invoke('panel:get'),
  stats: () => ipcRenderer.invoke('panel:stats'),
  set: (key, value) => ipcRenderer.send('panel:set', key, value),
  action: (name, arg) => ipcRenderer.send('panel:action', name, arg),
  hide: () => ipcRenderer.send('panel:hide'),
  quit: () => ipcRenderer.send('panel:quit'),
  on: (channel, cb) => { if (CHANNELS.has(channel)) ipcRenderer.on(channel, (_e, d) => cb(d)); },
  folders: {
    list: () => ipcRenderer.invoke('folders:list'),
    choose: () => ipcRenderer.invoke('folders:choose'),
    apply: (payload) => ipcRenderer.invoke('folders:apply', payload),
    restore: (p) => ipcRenderer.invoke('folders:restore', p),
    restoreAll: () => ipcRenderer.invoke('folders:restoreAll'),
    pathForFile: (file) => { try { return webUtils.getPathForFile(file); } catch { return null; } },
  },
});
