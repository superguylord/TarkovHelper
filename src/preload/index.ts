import { contextBridge, ipcRenderer } from 'electron'
import type { Api } from '@shared/types'

const api: Api = {
  getData: () => ipcRenderer.invoke('data:get'),
  refreshData: () => ipcRenderer.invoke('data:refresh'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  getProgress: () => ipcRenderer.invoke('progress:get'),
  setTaskStatus: (id, status) => ipcRenderer.invoke('progress:task', id, status),
  setPlayerLevel: (level) => ipcRenderer.invoke('progress:level', level),
  setObjectiveDone: (id, done) => ipcRenderer.invoke('progress:objective', id, done),
  setObjectiveCount: (id, count, total) => ipcRenderer.invoke('progress:objective-count', id, count, total),
  setHideoutLevel: (id, level) => ipcRenderer.invoke('progress:hideout', id, level),
  setTraderLevel: (trader, level) => ipcRenderer.invoke('progress:trader', trader, level),
  getStory: () => ipcRenderer.invoke('story:get'),
  getKappaSpawns: () => ipcRenderer.invoke('kappa:spawns'),
  getGoons: () => ipcRenderer.invoke('goons:get'),
  getUpdate: () => ipcRenderer.invoke('update:get'),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  importFromLogs: () => ipcRenderer.invoke('progress:import'),
  rebuildFromLogs: (apply) => ipcRenderer.invoke('progress:rebuild', apply),
  setStoryChoice: (key, value) => ipcRenderer.invoke('progress:story-choice', key, value),
  setItemMark: (name, mark) => ipcRenderer.invoke('progress:item-mark', name, mark),
  setKappaFound: (id, found) => ipcRenderer.invoke('progress:kappa', id, found),
  clearKappaFound: () => ipcRenderer.invoke('progress:kappa-clear'),
  setQuestNote: (id, text) => ipcRenderer.invoke('progress:note', id, text),
  getLive: () => ipcRenderer.invoke('live:get'),
  setCurrentMap: (map) => ipcRenderer.invoke('live:map', map),
  checkPrice: () => ipcRenderer.invoke('price:check'),
  searchItems: (q) => ipcRenderer.invoke('items:search', q),
  setOverlayMode: (mode) => ipcRenderer.invoke('overlay:mode', mode),
  pickFolder: () => ipcRenderer.invoke('dialog:folder'),
  invokeExtra: (channel, ...args) => ipcRenderer.invoke(`extra:${channel}`, ...args),
  on(channel, cb) {
    const listener = (_e: unknown, payload: unknown) => cb(payload)
    ipcRenderer.on(channel, listener)
    return () => ipcRenderer.removeListener(channel, listener)
  }
}

contextBridge.exposeInMainWorld('api', api)
