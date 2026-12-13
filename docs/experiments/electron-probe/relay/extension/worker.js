const routes = new Map();
let control;
chrome.runtime.onConnect.addListener(port => {
  const sender = port.sender;
  if (sender.id !== chrome.runtime.id) return;
  if (port.name === 'control' && sender.url === chrome.runtime.getURL('relay.html')) {
    control = port;
    control.onMessage.addListener(({ tab, frame, kind, nonce }) => {
      if (kind !== 'ping') return;
      const target = routes.get(tab + '/' + frame);
      if (target) target.port.postMessage({ kind, nonce });
      else control.postMessage({ kind: 'failed', error: 'missing route' });
    });
    // Each synthetic page may have connected before the relay opened.
    for (const target of routes.values()) if (target.hello) control.postMessage(target.hello);
  } else if (port.name === 'content' && sender.url.startsWith('http://127.0.0.1:')) {
    const tab = sender.tab?.id;
    const frame = sender.frameId;
    const route = { port };
    routes.set(tab + '/' + frame, route);
    port.onMessage.addListener(message => {
      const reply = { ...message, tab, frame, senderUrl: sender.url };
      if (reply.kind === 'hello') route.hello = reply;
      control?.postMessage(reply);
    });
  }
});
