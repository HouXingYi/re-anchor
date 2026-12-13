const { ipcMain } = require('electron');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');

module.exports = async ({ host, hiddenWindow, relayUrl, report, finish }) => {
  const inner = await host((req, res) => res.end('<!doctype html><p>Frame</p>'));
  const outer = await host((req, res) => {
    if (!['/a', '/b'].includes(req.url)) return res.writeHead(404).end();
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><iframe src="' + inner + req.url + '"></iframe>');
  });
  const pages = [hiddenWindow(), hiddenWindow()];
  await Promise.all([pages[0].loadURL(outer + '/a'), pages[1].loadURL(outer + '/b')]);
  report.noBusinessPreload = pages.every(w => !w.webContents.getLastWebPreferences().preload);
  assert.ok(report.noBusinessPreload);

  const relay = hiddenWindow(true);
  const routes = report.routes = [];
  const acks = report.acks = [];
  const pending = new Map();
  const missing = new Set([inner + '/a', inner + '/b', outer + '/a', outer + '/b']);
  ipcMain.on('relay-status', (event, msg) => {
    try {
      assert.ok(event.sender === relay.webContents && event.senderFrame === relay.webContents.mainFrame);
      assert.equal(event.senderFrame.url, relayUrl);
      if (msg.kind === 'failed') throw Error(msg.error);
      const { tab, frame, url, nonce } = msg;
      assert.equal(msg.senderUrl, url);
      assert.ok(Number.isInteger(tab) && Number.isInteger(frame));
      const route = { tab, frame, url };
      if (msg.kind === 'hello') {
        assert.ok(missing.delete(url), 'duplicate or unknown document');
        assert.equal(frame === 0, url.startsWith(outer + '/'));
        routes.push(route);
        if (missing.size) return;
        assert.equal(new Set(routes.map(r => r.tab)).size, 2);
        assert.equal(new Set(routes.map(r => r.tab + '/' + r.frame)).size, 4);
        for (const r of routes) {
          const id = randomUUID();
          pending.set(id, r);
          relay.webContents.send('relay-command', { kind: 'ping', nonce: id, tab: r.tab, frame: r.frame });
        }
      } else {
        assert.equal(msg.kind, 'ack');
        assert.deepEqual(route, pending.get(nonce));
        pending.delete(nonce);
        acks.push(route);
        if (acks.length === 4) finish();
      }
    } catch (error) {
      finish(error);
    }
  });
  await relay.loadURL(relayUrl);
};
