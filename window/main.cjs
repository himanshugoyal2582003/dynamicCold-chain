const { app, BrowserWindow, dialog, shell } = require('electron');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const fs = require('node:fs');

let serverProcess;
let mainWindow;
let isQuitting = false;
let appOrigin;

function findOpenPort() {
  const candidates = [3001, 3002, 3000];
  return candidates.reduce((pending, port) => pending.catch(() => new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => server.close(error => error ? reject(error) : resolve(port)));
  })), Promise.reject(new Error('No desktop frontend port available. Close the web app and try again.')));
}

function frontendDirectory() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'frontend')
    : path.resolve(__dirname, '../frontend/.next/standalone');
}

function appendServerLog(stream, label, logPath) {
  let buffer = '';
  stream.setEncoding('utf8');
  stream.on('data', chunk => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';
    for (const line of lines) {
      if (line.trim()) fs.appendFile(logPath, '[' + label + '] ' + line + '\n', () => {});
    }
  });
}

async function startFrontend() {
  const port = await findOpenPort();
  appOrigin = 'http://127.0.0.1:' + port;
  const serverDir = frontendDirectory();
  const serverFile = path.join(serverDir, 'server.js');
  if (!fs.existsSync(serverFile)) {
    throw new Error('The Next.js production build is missing. Build the frontend before starting the Windows app.');
  }

  const backendUrl = (process.env.BACKEND_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000').replace(/\/+$/, '');
  const logPath = path.join(app.getPath('userData'), 'frontend.log');
  serverProcess = spawn(process.execPath, [serverFile], {
    cwd: serverDir,
    windowsHide: true,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      PORT: String(port),
      HOSTNAME: '127.0.0.1',
      BACKEND_API_URL: backendUrl,
      NEXT_PUBLIC_API_URL: backendUrl,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  appendServerLog(serverProcess.stdout, 'stdout', logPath);
  appendServerLog(serverProcess.stderr, 'stderr', logPath);
  serverProcess.once('exit', (code, signal) => {
    if (!isQuitting && mainWindow && !mainWindow.isDestroyed()) {
      dialog.showErrorBox('ColdChain stopped', 'The local frontend stopped unexpectedly (code ' + code + ', signal ' + signal + '). Check the log at:\n' + logPath);
      app.quit();
    }
  });

  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    if (serverProcess.exitCode !== null) throw new Error('The local frontend failed to start. Details are available in ' + logPath);
    try {
      const response = await fetch(appOrigin, { signal: AbortSignal.timeout(1500) });
      if (response.ok || response.status < 500) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  throw new Error('The frontend did not become ready in time. Check the log at:\n' + logPath);
}

async function createWindow() {
  await startFrontend();
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 1024,
    minHeight: 680,
    title: 'ColdChain',
    icon: path.join(__dirname, 'build', 'icon.png'),
    backgroundColor: '#f6f7f5',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin !== appOrigin) {
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    }
  });
  await mainWindow.loadURL(appOrigin);
}

app.whenReady().then(async () => {
  try {
    await createWindow();
  } catch (error) {
    const detail = error && error.stack ? error.stack : String(error);
    dialog.showErrorBox('Could not open ColdChain', detail + '\n\nMake sure the backend is running at ' + (process.env.BACKEND_API_URL || 'http://localhost:4000') + '.');
    app.quit();
  }
});

app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => {
  isQuitting = true;
  if (serverProcess && serverProcess.exitCode === null) serverProcess.kill();
});
