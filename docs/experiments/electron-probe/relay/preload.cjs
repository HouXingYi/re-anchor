const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('probe', {
  report(message) {
    if (['hello', 'ack', 'failed'].includes(message?.kind)) ipcRenderer.send('relay-status', message);
  },
  listen(callback) {
    ipcRenderer.on('relay-command', (_, message) => {
      if (message.kind === 'ping') callback(message);
    });
  }
});
