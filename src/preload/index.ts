import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { StudioApi } from './api'

const subscribe = <T>(channel: string, callback: (payload: T) => void): (() => void) => {
  const listener = (_event: Electron.IpcRendererEvent, payload: T): void => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api: StudioApi = {
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    set: (update) => ipcRenderer.invoke('settings:set', update)
  },
  project: {
    create: () => ipcRenderer.invoke('project:new'),
    open: () => ipcRenderer.invoke('project:open'),
    openPath: (dir) => ipcRenderer.invoke('project:openPath', dir),
    recent: () => ipcRenderer.invoke('project:recent'),
    startup: () => ipcRenderer.invoke('project:startup'),
    quickCreate: (name) => ipcRenderer.invoke('project:quickCreate', name),
    createFromTemplate: (payload) => ipcRenderer.invoke('project:createFromTemplate', payload),
    undo: () => ipcRenderer.invoke('project:undo'),
    importModels: (currentCode) => ipcRenderer.invoke('project:import', currentCode),
    openFile: (currentCode) => ipcRenderer.invoke('project:openFile', currentCode),
    openFiles: (payload) => ipcRenderer.invoke('project:openFiles', payload),
    pathForFile: (file) => webUtils.getPathForFile(file),
    onOpenRequest: (callback) => subscribe('project:openRequest', callback),
    onConvertSvg: (callback) => subscribe('svg:convert', callback),
    convertedSvg: (payload) => ipcRenderer.send('svg:converted', payload),
    canLeave: (currentCode) => ipcRenderer.invoke('project:canLeave', currentCode),
    saveAs: () => ipcRenderer.invoke('project:saveAs'),
    onReplaced: (callback) => subscribe('project:replaced', callback),
    close: () => ipcRenderer.invoke('project:close'),
    save: (payload) => ipcRenderer.invoke('project:save', payload),
    saveMeta: (payload) => ipcRenderer.invoke('project:saveMeta', payload),
    savePaint: (paint) => ipcRenderer.invoke('project:savePaint', paint),
    paintRules: () => ipcRenderer.invoke('project:paintRules'),
    history: () => ipcRenderer.invoke('project:history'),
    restore: (id) => ipcRenderer.invoke('project:restore', id),
    reveal: () => ipcRenderer.invoke('project:reveal'),
    onCodeChanged: (callback) => subscribe('project:codeChanged', callback),
    onLiveCodeRequest: (callback) => subscribe('project:liveCodeRequest', callback),
    liveCode: (id, code) => ipcRenderer.send('project:liveCode', { id, code })
  },
  openscad: {
    canDownload: process.platform === 'win32',
    status: () => ipcRenderer.invoke('openscad:status'),
    download: () => ipcRenderer.invoke('openscad:download'),
    onStatus: (callback) => subscribe('openscad:status', callback)
  },
  render: (payload) => ipcRenderer.invoke('render', payload),
  renderObjects: (payload) => ipcRenderer.invoke('render:objects', payload),
  exportMesh: (payload) => ipcRenderer.invoke('export:mesh', payload),
  slicer: {
    presets: (app) => ipcRenderer.invoke('slicer:presets', app),
    chooseOutput: (defaultName) => ipcRenderer.invoke('slicer:chooseOutput', defaultName),
    exportProject: (payload) => ipcRenderer.invoke('slicer:export', payload),
    analyse: (payload) => ipcRenderer.invoke('slicer:analyse', payload),
    open: (path) => ipcRenderer.invoke('slicer:open', path)
  },
  ai: {
    models: (force) => ipcRenderer.invoke('ai:models', force),
    localModels: () => ipcRenderer.invoke('ai:localModels'),
    agentModels: (agent) => ipcRenderer.invoke('ai:agentModels', agent),
    messages: () => ipcRenderer.invoke('ai:messages'),
    clear: () => ipcRenderer.invoke('ai:clear'),
    stop: () => ipcRenderer.invoke('ai:stop'),
    send: (payload) => ipcRenderer.invoke('ai:send', payload),
    readiness: () => ipcRenderer.invoke('ai:readiness'),
    onEvent: (callback) => subscribe('ai:event', callback)
  },
  menu: {
    onCommand: (callback) => subscribe('menu:command', callback)
  },
  capture: {
    onRequest: (callback) => subscribe('capture:request', callback),
    respond: (id, dataUrl) => ipcRenderer.send('capture:response', { id, dataUrl })
  },
  outline: {
    trace: (payload) => ipcRenderer.invoke('outline:trace', payload),
    onProgress: (callback) => subscribe('outline:progress', callback)
  }
}

contextBridge.exposeInMainWorld('studio', api)
