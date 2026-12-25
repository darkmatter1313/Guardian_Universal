const { app, BrowserWindow, session, shell } = require('electron');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { UniversalNodeBridge, createApiHandler } = require('./universal-backend.cjs');

const ROOT = __dirname;
let localServer;
let bridge;

const contentTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

function startLocalServer(dataDir) {
  bridge = new UniversalNodeBridge(ROOT, dataDir);
  const handleApi = createApiHandler(bridge);
  return new Promise((resolve, reject) => {
    localServer = http.createServer((req, res) => {
      let requestedPath;
      try {
        requestedPath = decodeURIComponent((req.url || '/').split('?')[0]);
      } catch (_) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Malformed URL encoding' }));
        return;
      }
      if (requestedPath.startsWith('/api/')) {
        handleApi(req, res, requestedPath);
        return;
      }
      const rel = requestedPath === '/' ? 'index.html' : requestedPath.replace(/^[/\\]+/, '');
      const filePath = path.resolve(ROOT, rel);
      if (requestedPath.includes('..') || requestedPath.includes('\\') || requestedPath.includes('\0') || !filePath.startsWith(`${ROOT}${path.sep}`)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Forbidden path' }));
        return;
      }
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }
      res.writeHead(200, { 'Content-Type': contentTypes[path.extname(filePath).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      fs.createReadStream(filePath).on('error', () => res.destroy()).pipe(res);
    });
    localServer.once('error', reject);
    localServer.listen(0, '127.0.0.1', () => resolve(localServer.address().port));
  });
}

async function createWindow() {
  const port = await startLocalServer(app.getPath('userData'));
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 920,
    minHeight: 650,
    title: 'Guardian Universal',
    icon: path.join(ROOT, 'assets', process.platform === 'win32' ? 'guardian.ico' : 'guardian-shield.png'),
    backgroundColor: '#08111e',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  await win.loadURL(`http://127.0.0.1:${port}`);
}

app.whenReady().then(async () => {
  const allow = (p) => ['media', 'audioCapture', 'microphone', 'midi'].includes(p);
  session.defaultSession.setPermissionCheckHandler((_wc, p) => allow(p));
  session.defaultSession.setPermissionRequestHandler((_wc, p, cb) => cb(allow(p)));
  await createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
}).catch((err) => { console.error('Guardian Universal failed to start:', err); app.quit(); });

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', () => { if (bridge) bridge.disconnect(); if (localServer) localServer.close(); });
