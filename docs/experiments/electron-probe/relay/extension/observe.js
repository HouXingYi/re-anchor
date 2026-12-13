const port = chrome.runtime.connect({ name: 'content' });
port.onMessage.addListener(({ kind, nonce }) => {
  if (kind === 'ping') port.postMessage({ kind: 'ack', nonce, url: location.href });
});
port.postMessage({ kind: 'hello', url: location.href });
