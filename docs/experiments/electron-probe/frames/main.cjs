const assert = require('node:assert/strict');

const fixture = `<!doctype html><meta charset="utf-8">
<button id="record" data-called="no">Record</button>
<button id="pick" data-called="no">Pick</button>
<div id="open"></div><div id="closed"></div>
<script>
  for (const el of document.querySelectorAll('button')) {
    el.addEventListener('click', () => el.dataset.called = 'yes');
  }
  for (const mode of ['open', 'closed']) {
    const button = document.createElement('button');
    button.id = mode + '-button';
    button.textContent = mode;
    document.getElementById(mode).attachShadow({mode}).appendChild(button);
  }
</script>`;

module.exports = async ({ host, hiddenWindow, report, finish }) => {
  const urls = [];
  const results = report.frames = [];
  function receive(i, row) {
    results.push(row);
    assert.equal(row.url, urls[i]);
    assert.equal(row.initial, 'loading');
    assert.deepEqual(row.clicks, ['record', 'pick']);
    assert.equal(row.normalCalled, 'yes');
    assert.equal(row.pickedCalled, 'no');
    assert.equal(row.open, 'open-button');
    assert.equal(row.outlineWidth, '3px');
    assert.equal(row.closedNative, false);
    for (const reply of [row.message, row.port]) {
      assert.equal(reply.echo, urls[i]);
      assert.equal(reply.senderUrl, urls[i]);
      assert.ok(Number.isInteger(reply.tab) && Number.isInteger(reply.frame));
      assert.equal(reply.frame === 0, i === 0);
    }
    assert.deepEqual(row.message, row.port);
    if (results.length === 3) {
      assert.equal(new Set(results.map(r => r.url)).size, 3);
      assert.equal(new Set(results.map(r => r.port.tab)).size, 1);
      assert.equal(new Set(results.map(r => r.port.frame)).size, 3);
      report.closedShadowReadable = results.every(r => r.closedExt === 'closed-button');
      finish();
    }
  }

  for (let i = 2; i >= 0; i--) {
    const origin = await host((req, res) => {
      if (req.url === '/report' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
          res.end('ok');
          try { receive(i, JSON.parse(body)); } catch (error) { finish(error); }
        });
        return;
      }
      if (req.url !== '/f' + i) return res.writeHead(404).end();
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(fixture + (i < 2 ? '<iframe src="' + urls[i + 1] + '"></iframe>' : ''));
    });
    urls[i] = origin + '/f' + i;
  }
  await hiddenWindow().loadURL(urls[0]);
};
