const port = chrome.runtime.connect({ name: 'control' });
port.onMessage.addListener(message => window.probe.report(message));
port.onDisconnect.addListener(() => {
  window.probe.report({ kind: 'failed', error: chrome.runtime.lastError?.message || 'disconnected' });
});
window.probe.listen(message => port.postMessage(message));
