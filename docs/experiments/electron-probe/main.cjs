const { app, session, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const name = app.commandLine.getSwitchValue('probe');
if (!['frames', 'relay'].includes(name)) throw Error('Unknown probe');
const profile = app.commandLine.getSwitchValue('user-data-dir');
if (!profile || !path.isAbsolute(profile)) throw Error('Use run.ps1 to allocate an isolated profile');
fs.mkdirSync(profile, { recursive: true });
for (const key of ['userData', 'sessionData', 'logs', 'crashDumps']) app.setPath(key, profile);
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');

const report = { name, electron: process.versions.electron, chrome: process.versions.chrome };
const sites = [];
const windows = [];
let done = false;

function finish(error) {
  if (done) return;
  done = true;
  report.status = error ? 'FAIL' : 'PASS';
  if (error) report.error = String(error);
  fs.writeFileSync(path.join(path.dirname(profile), 'result.json'), JSON.stringify(report, null, 2));
  for (const server of sites) server.close();
  for (const win of windows) if (!win.isDestroyed()) win.destroy();
  app.exit(error ? 1 : 0);
}

function host(handler) {
  return new Promise((resolve, reject) => {
    const site = http.createServer(handler);
    sites.push(site);
    site.once('error', reject);
    site.listen(0, '127.0.0.1', () => resolve('http://127.0.0.1:' + site.address().port));
  });
}

setTimeout(() => finish('No complete reply within 15 seconds'), 15000);
app.whenReady().then(async () => {
  const ses = session.fromPartition('persist:local-probe');
  ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, ({ url }, callback) => {
    callback({ cancel: !url.startsWith('http://127.0.0.1:') });
  });
  const loader = ses.extensions || ses;
  const ext = await loader.loadExtension(path.join(__dirname, name, 'extension'));
  const relayUrl = 'chrome-extension://' + ext.id + '/relay.html';

  function hiddenWindow(isRelay = false) {
    const prefs = { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false,
      backgroundThrottling: false };
    if (isRelay) prefs.preload = path.join(__dirname, 'relay', 'preload.cjs');
    const win = new BrowserWindow({ show: false, webPreferences: prefs });
    windows.push(win);
    win.webContents.on('preload-error', (_, file, err) => finish(err));
    win.webContents.on('render-process-gone', (_, details) => finish(details.reason));
    return win;
  }

  await require('./' + name + '/main.cjs')({ host, hiddenWindow, relayUrl, report, finish });
}).catch(finish);
