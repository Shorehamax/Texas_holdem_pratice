const { app, BrowserWindow, ipcMain, net, protocol, shell } = require('electron');
const { execFile } = require('node:child_process');
const { join, resolve, sep } = require('node:path');
const { pathToFileURL } = require('node:url');

const ORIGIN = 'riverline://table';
const webRoot = join(__dirname, '..', 'web');

protocol.registerSchemesAsPrivileged([{
  scheme: 'riverline',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
}]);

function nativeBinary() {
  const location = app.isPackaged ? process.resourcesPath : join(__dirname, '..');
  return join(location, 'native-bin', process.platform === 'win32' ? 'riverline-rank.exe' : 'riverline-rank');
}

function rankRows(rows) {
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 8192 ||
      rows.some(hand => !Array.isArray(hand) || hand.length !== 7 ||
      hand.some(card => !Number.isInteger(card) || card < 0 || card > 51) || new Set(hand).size !== 7)) return null;

  return new Promise(resolveResult => {
    const child = execFile(nativeBinary(), { timeout: 3500, maxBuffer: 262_144, windowsHide: true }, (error, stdout) => {
      if (error) return resolveResult(null);
      try {
        const result = JSON.parse(stdout);
        if (result.ranks.length === rows.length) return resolveResult(result);
      } catch {
        // A missing or failed native backend leaves the renderer CPU engine available.
      }
      resolveResult(null);
    });
    child.stdin.on('error', () => {});
    const input = Buffer.alloc(4 + rows.length * 7);
    input.writeUInt32LE(rows.length);
    input.set(rows.flat(), 4);
    child.stdin.end(input);
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1480, height: 995, minWidth: 450, minHeight: 650, backgroundColor: '#0b0d0b',
    title: 'Riverline', autoHideMenuBar: true, icon: join(webRoot, 'assets', 'logo.png'),
    webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://github.com/') || url === 'https://www.pokerstars.com/poker/games/texas-holdem/') {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(ORIGIN + '/')) event.preventDefault();
  });
  win.loadURL(ORIGIN + '/');
}

app.whenReady().then(() => {
  protocol.handle('riverline', request => {
    const url = new URL(request.url);
    if (url.host !== 'table') return new Response('Unknown origin', { status: 403 });
    const path = resolve(webRoot, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
    if (!path.startsWith(webRoot + sep)) return new Response('Unknown resource', { status: 404 });
    return net.fetch(pathToFileURL(path).href);
  });
  ipcMain.handle('riverline-rank', (event, rows) => {
    if (!event.senderFrame?.url.startsWith(ORIGIN + '/')) return null;
    return rankRows(rows);
  });
  createWindow();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
