import { contextBridge, ipcRenderer } from 'electron'
contextBridge.exposeInMainWorld('reAnchorRelay', {
  report: (data: unknown) => ipcRenderer.send('relay:report', data),
  listen: (cb: (data: unknown) => void) =>
    ipcRenderer.on('relay:command', (_, command) => cb(command)),
})
