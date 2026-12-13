const row = { url: location.href, initial: document.readyState, clicks: [] };
document.addEventListener('DOMContentLoaded', async () => {
  document.addEventListener('click', event => {
    const id = event.composedPath()[0].id;
    row.clicks.push(id);
    if (id === 'pick') {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);

  const record = document.querySelector('#record');
  const pick = document.querySelector('#pick');
  record.click();
  pick.click();
  row.normalCalled = record.dataset.called;
  row.pickedCalled = pick.dataset.called;

  const button = document.querySelector('#open').shadowRoot.querySelector('button');
  row.open = button.id;
  button.style.outline = '3px solid red';
  row.outlineWidth = getComputedStyle(button).outlineWidth;
  const closed = document.querySelector('#closed');
  row.closedNative = !!closed.shadowRoot;
  row.closedApi = typeof chrome.dom?.openOrClosedShadowRoot;
  try {
    row.closedExt = chrome.dom.openOrClosedShadowRoot(closed)?.querySelector('button')?.id;
  } catch (error) {
    row.closedError = String(error);
  }

  const msg = { url: row.url };
  try {
    row.message = await chrome.runtime.sendMessage(msg);
    row.port = await new Promise((resolve, reject) => {
      const port = chrome.runtime.connect({ name: 'local-port' });
      port.onMessage.addListener(resolve);
      port.onDisconnect.addListener(() => reject(Error(chrome.runtime.lastError?.message || 'disconnected')));
      port.postMessage(msg);
    });
  } catch (error) {
    row.error = String(error);
  }
  await fetch('/report', { method: 'POST', body: JSON.stringify(row) });
}, { once: true });
