import { contextBridge, ipcRenderer } from 'electron'
contextBridge.exposeInMainWorld('reAnchor', {
  request: (method: string, payload: unknown = {}) =>
    ipcRenderer.invoke('studio:request', method, payload),
  subscribe: (fn: (event: unknown) => void) => {
    const listener = (_: Electron.IpcRendererEvent, event: unknown) => fn(event)
    ipcRenderer.on('studio:event', listener)
    return () => ipcRenderer.removeListener('studio:event', listener)
  },
})
