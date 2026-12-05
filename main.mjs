import { app, BrowserWindow, ipcMain, Menu, nativeImage, screen, Tray } from 'electron';
import { execFileSync } from 'node:child_process';
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WIN_W = 460, WIN_H = 520, PET_CENTER = { x: 0.5, y: 0.62 };
const BRIDGE_PORT = Number(process.env.HAGEMI_BRIDGE_PORT || 17892);
const VERIFY_PORT = Number(process.env.HAGEMI_VERIFY_PORT || 0);

// 消除 Windows 透明窗头顶白框，同时保持硬件 WebGL
app.commandLine.appendSwitch('disable-gpu-compositing');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const geminiDir = process.env.ANTIGRAVITY_GEMINI_DIR || join(homedir(), '.gemini');
const appDataDir = resolve(geminiDir, process.env.ANTIGRAVITY_APP_DATA_DIR || 'antigravity');
const coreDir = app.isPackaged ? join(process.resourcesPath, 'core') : join(__dirname, 'core');
const iconPath = app.isPackaged ? join(process.resourcesPath, 'icon.png') : join(__dirname, 'build', 'icon.png');
const dataDir = join(appDataDir, 'sidecar_data', 'hagemi-desktop', 'data');
const posFile = join(dataDir, 'desktop-pos.json');
mkdirSync(dataDir, { recursive: true });

const logFile = join(dataDir, 'desktop.log');
const log = (msg) => {
  const line = `[${new Date().toISOString()}] [hagemi-desktop] ${msg}`;
  console.log(line);
  try { appendFileSync(logFile, `${line}\n`); } catch { /* ignore */ }
};

// 首次启动自动部署自包含的 hagemi-desktop-bridge 插件（零外部插件依赖）
function ensureBridgeInstalled() {
  try {
    const srcDir = app.isPackaged ? join(process.resourcesPath, 'bridge') : join(__dirname, 'bridge');
    if (!existsSync(join(srcDir, 'main.mjs'))) return;
    const bridgeRoot = join(geminiDir, 'config', 'plugins', 'hagemi-desktop-bridge');
    const sidecarDir = join(bridgeRoot, 'sidecars', 'bridge');
    mkdirSync(sidecarDir, { recursive: true });
    copyFileSync(join(srcDir, 'plugin.json'), join(bridgeRoot, 'plugin.json'));
    copyFileSync(join(srcDir, 'main.mjs'), join(sidecarDir, 'main.mjs'));
    cpSync(join(coreDir, 'lib'), join(sidecarDir, 'lib'), { recursive: true, force: true });
    let nodeCmd = 'node';
    if (process.platform === 'win32') {
      try {
        const found = execFileSync('where.exe', ['node'], { encoding: 'utf8', windowsHide: true, timeout: 3000 })
          .split(/\r?\n/).map((s) => s.trim()).find((s) => s.toLowerCase().endsWith('node.exe') && existsSync(s));
        if (found) nodeCmd = found;
      } catch { /* fallback to node */ }
    }
    writeFileSync(join(sidecarDir, 'sidecar.json'), JSON.stringify({
      display_name: 'Hagemi Desktop Bridge',
      description: 'Streams Antigravity agent activity, quota, and AI comments over localhost to Hagemi Desktop.',
      command: nodeCmd,
      args: ['main.mjs'],
      restart_policy: 'always',
    }, null, 2));
  } catch (e) { log(`bridge setup warning: ${e.message}`); }
}

ensureBridgeInstalled();
if (!VERIFY_PORT && !app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

const load = (f) => import(pathToFileURL(join(coreDir, 'lib', f)).href);
const [{ resolveLanguage, UI }, { readArt, rendererSource }, { SettingsStore }] = await Promise.all(['lines.mjs', 'renderer-source.mjs', 'settings.mjs'].map(load));

const PATCHES = [
  ['drag-start', `      animator.override('dragged', 1e9);\n      send({ type: 'touch', kind: 'grab' });`, `      animator.override('dragged', 1e9);\n      send({ type: 'touch', kind: 'grab' });\n      window.__hagemiDesktopBridge?.onDragStart();`],
  ['drag-move', `    dragging.px = event.clientX;\n    dragging.py = event.clientY;`, `    dragging.px = event.clientX;\n    dragging.py = event.clientY;\n    if (dragging.moved) window.__hagemiDesktopBridge?.onDragMove();`],
  ['drag-end', `    if (wasDrag) {\n      animator.clearOverride('dragged');\n      if (shakeFlips >= 4) {\n        animator.override('dizzy', 3200);\n        send({ type: 'touch', kind: 'shaken' });\n      } else if (x < spriteW * 0.2 || x > viewW() - spriteW * 0.2) {\n        docked = x < spriteW * 0.2 ? 'left' : 'right';\n        vx = vy = 0;\n        keepInBounds();\n        savePosition();\n      } else if (Math.hypot(vx, vy) > 1100) {\n        animator.override('surprised', 700);\n      }\n      shakeFlips = 0;`, `    if (wasDrag) {\n      window.__hagemiDesktopBridge?.onDragEnd();\n      animator.clearOverride('dragged');\n      vx = vy = 0; shakeFlips = 0;`],
  ['drag-lock', `    if (dragging && dragging.moved) {\n      const goalX = dragging.px - dragging.offsetX, goalY = dragging.py - dragging.offsetY;\n      const nextX = lerp(x, goalX, 1 - Math.exp(-dt * 24)), nextY = lerp(y, goalY, 1 - Math.exp(-dt * 24));\n      vx = (nextX - x) / Math.max(dt, 0.001);\n      vy = (nextY - y) / Math.max(dt, 0.001);\n      x = nextX;\n      y = nextY;`, `    if (dragging && dragging.moved) { vx = 0; vy = 0;`],
  ['hit-test', `  // Click-through: the hit box only catches the pointer over painted pixels.\n  function updateHitTest(event) {`, `  window.__hagemiDesktopHitTest = (cx, cy) => {\n    if (dragging) return true;\n    for (const el of [menu, panel, bubble]) if (el.classList.contains('show')) { const r = el.getBoundingClientRect(); if (cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom) return true; }\n    const over = !!rig.opaqueAt(current, (cx - (x - STAGE.w / 2 * scale)) / scale, (cy - (y - STAGE.h / 2 * scale)) / scale);\n    if (hit.style.pointerEvents !== (over ? 'auto' : 'none')) hit.style.pointerEvents = over ? 'auto' : 'none';\n    return over;\n  };\n  // Click-through: the hit box only catches the pointer over painted pixels.\n  function updateHitTest(event) {`],
];

export function patchRenderer(src) {
  let out = src;
  for (const [name, target, rep] of PATCHES) {
    if (!out.includes(target)) throw new Error(`patch mismatch: ${name}`);
    out = out.replace(target, rep);
  }
  return out;
}

const settings = new SettingsStore(join(dataDir, 'settings.json'));
let win = null, tray = null, dragOrigin = null, ignoreState = true;
let rendererReady = false, artCount = 0, bridgeUp = false, bridgeReq = null, reconnectTimer = null;
let backoffMs = 1000, lastSseAt = 0, lastFacts = null, patchError = null;

const sendPet = (msg) => { if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('hagemi:to-pet', msg); };
const defaultPos = () => { const w = screen.getPrimaryDisplay().workArea; return { x: Math.round(w.x + w.width - WIN_W - 12), y: Math.round(w.y + w.height - WIN_H + 30) }; };
const savePos = (x, y) => { try { writeFileSync(posFile, JSON.stringify({ x: Math.round(x), y: Math.round(y) })); } catch { /* ignore */ } };
const loadPos = () => {
  try {
    const p = JSON.parse(readFileSync(posFile, 'utf8'));
    if (Number.isFinite(p?.x) && Number.isFinite(p?.y) && screen.getAllDisplays().some((d) => p.x + WIN_W > d.bounds.x + 40 && p.x < d.bounds.x + d.bounds.width - 40 && p.y + WIN_H > d.bounds.y + 40 && p.y < d.bounds.y + d.bounds.height - 40)) {
      return { x: Math.round(p.x), y: Math.round(p.y) };
    }
  } catch { /* fallback */ }
  return defaultPos();
};

const sendOffline = () => {
  const ui = UI[resolveLanguage(settings.value.language, 'zh-CN')];
  sendPet({ t: 'hello', settings: { ...settings.value, position: { ...PET_CENTER } }, ui });
  sendPet({ t: 'facts', state: 'idle', quota: 'ok', late: false, subagents: 0, stashLevel: null, stashLabel: '', hud: [{ label: ui.hud_agents, value: ui.hud_idle }, { label: 'Antigravity', value: ui.hud_unavailable }] });
};

const postBridge = (msg) => {
  const data = JSON.stringify(msg);
  const req = httpRequest({ hostname: '127.0.0.1', port: BRIDGE_PORT, path: '/message', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }, timeout: 3000 });
  req.on('error', () => {});
  req.end(data);
};

const scheduleReconnect = () => {
  if (reconnectTimer) return;
  const delay = backoffMs;
  backoffMs = Math.min(8000, backoffMs * 2);
  reconnectTimer = setTimeout(() => { reconnectTimer = null; connectBridge(); }, delay);
  reconnectTimer.unref?.();
};

function connectBridge() {
  if (bridgeReq) { try { bridgeReq.destroy(); } catch { /* ignore */ } bridgeReq = null; }
  const req = httpRequest({ hostname: '127.0.0.1', port: BRIDGE_PORT, path: '/events', method: 'GET', headers: { Accept: 'text/event-stream' } }, (res) => {
    if (res.statusCode !== 200) { res.resume(); return scheduleReconnect(); }
    bridgeUp = true; backoffMs = 1000; lastSseAt = Date.now();
    tray?.setToolTip(patchError ? `Hagemi Desktop (补丁异常: ${patchError})` : 'Hagemi Desktop (已连接 Antigravity)');
    if (rendererReady) postBridge({ type: 'ready' });
    let buf = '';
    res.setEncoding('utf8');
    res.on('data', (chunk) => {
      lastSseAt = Date.now();
      buf += chunk;
      for (let i; (i = buf.indexOf('\n\n')) !== -1; ) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        for (const line of block.split('\n')) {
          if (!line.startsWith('data: ')) continue;
          try {
            const p = JSON.parse(line.slice(6));
            if (p.t === 'facts') lastFacts = p;
            if (p.t === 'hello' && p.settings) p.settings = { ...p.settings, position: { ...PET_CENTER } };
            sendPet(p);
          } catch { /* ignore */ }
        }
      }
    });
    const drop = () => { if (!bridgeUp) return; bridgeUp = false; bridgeReq = null; tray?.setToolTip('Hagemi Desktop (等待 Antigravity)'); sendOffline(); scheduleReconnect(); };
    res.on('end', drop); res.on('error', drop);
  });
  req.on('error', () => { if (bridgeUp) { bridgeUp = false; sendOffline(); } bridgeReq = null; scheduleReconnect(); });
  req.end();
  bridgeReq = req;
}

const moveDrag = () => {
  if (!win || win.isDestroyed() || !dragOrigin) return;
  const p = screen.getCursorScreenPoint();
  const nx = Math.round(dragOrigin.wx + (p.x - dragOrigin.cx)), ny = Math.round(dragOrigin.wy + (p.y - dragOrigin.cy));
  if (nx === dragOrigin.lx && ny === dragOrigin.ly) return;
  dragOrigin.lx = nx; dragOrigin.ly = ny;
  win.setPosition(nx, ny, false);
};
const startDrag = () => {
  if (!win || win.isDestroyed()) return;
  const c = screen.getCursorScreenPoint(), [wx, wy] = win.getPosition();
  dragOrigin = { cx: c.x, cy: c.y, wx, wy, lx: wx, ly: wy };
};
const endDrag = () => {
  if (!dragOrigin) return;
  dragOrigin = null;
  if (win && !win.isDestroyed()) {
    win.setContentSize(WIN_W, WIN_H);
    const [x, y] = win.getPosition();
    savePos(x, y);
  }
};

ipcMain.handle('hagemi:get-renderer', () => {
  const raw = rendererSource({ standalone: false }).source;
  try { patchError = null; return patchRenderer(raw); }
  catch (e) { patchError = e.message; log(`patch failed: ${e.message}`); tray?.setToolTip(`Hagemi Desktop (补丁异常: ${e.message})`); return raw; }
});
ipcMain.on('hagemi:ignore-mouse', (_e, ign) => { ignoreState = !!ign; if (win && !win.isDestroyed()) win.setIgnoreMouseEvents(ignoreState, { forward: true }); });
ipcMain.on('hagemi:drag-start', startDrag);
ipcMain.on('hagemi:drag-move', moveDrag);
ipcMain.on('hagemi:drag-end', endDrag);
ipcMain.on('hagemi:from-pet', (_e, json) => {
  try {
    const m = JSON.parse(json);
    if (m.type === 'art') { artCount++; return sendPet({ t: 'art', name: m.name, data: readArt(m.name) }); }
    if (m.type === 'ready') { rendererReady = true; return bridgeUp ? postBridge(m) : (sendOffline(), connectBridge()); }
    if (m.type === 'remount') return win && !win.isDestroyed() && win.reload();
    if (m.type === 'error') return log(`pet error: ${String(m.message).slice(0, 300)}`);
    if (m.type === 'settings') {
      const patch = { ...(m.patch || {}) }; delete patch.position;
      if (Object.keys(patch).length) { settings.patch(patch); bridgeUp ? postBridge({ type: 'settings', patch }) : sendOffline(); }
      return;
    }
    if (bridgeUp) postBridge(m);
  } catch { /* ignore */ }
});

function startVerifyServer() {
  if (!VERIFY_PORT) return;
  createServer(async (req, res) => {
    const u = new URL(req.url || '/', `http://127.0.0.1:${VERIFY_PORT}`);
    const out = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (u.pathname === '/state') return out({ rendererReady, artCount, bridgeUp, ignoreState, dragging: !!dragOrigin, patchError, pos: win?.getPosition(), size: win?.getContentSize(), displays: screen.getAllDisplays().map((d) => ({ id: d.id, bounds: d.bounds, workArea: d.workArea, scale: d.scaleFactor })), facts: lastFacts, rssMB: Math.round(process.memoryUsage().rss / 1048576) });
    if (u.pathname === '/pixels') { const img = await win.webContents.capturePage(), s = img.getSize(), b = img.toBitmap(), a = (x, y) => b[(y * s.width + x) * 4 + 3]; let opaque = 0; for (let i = 3; i < b.length; i += 4) if (b[i] > 20) opaque++; return out({ width: s.width, height: s.height, cornersAlpha: [a(2, 2), a(s.width - 3, 2), a(2, s.height - 3), a(s.width - 3, s.height - 3)], opaque }); }
    if (u.pathname === '/hit') { const cx = +u.searchParams.get('x'), cy = +u.searchParams.get('y'); return out({ cx, cy, hit: await win.webContents.executeJavaScript(`typeof window.__hagemiDesktopHitTest==='function'?window.__hagemiDesktopHitTest(${cx},${cy}):false`) }); }
    if (u.pathname === '/bench-drag') { const x = +u.searchParams.get('x'), y = +u.searchParams.get('y'), steps = Math.min(200, +u.searchParams.get('steps') || 50), [sx, sy] = win.getPosition(), samples = []; startDrag(); for (let i = 1; i <= steps; i++) { const t0 = performance.now(); win.setPosition(Math.round(sx + (x - sx) * i / steps), Math.round(sy + (y - sy) * i / steps), false); samples.push(performance.now() - t0); } endDrag(); samples.sort((a, b) => a - b); return out({ pos: win.getPosition(), size: win.getContentSize(), steps, p50Ms: +samples[Math.floor(steps * 0.5)].toFixed(3), p95Ms: +samples[Math.floor(steps * 0.95)].toFixed(3), maxMs: +samples[steps - 1].toFixed(3) }); }
    if (u.pathname === '/reset') { const p = defaultPos(); savePos(p.x, p.y); win.setPosition(p.x, p.y, false); win.setContentSize(WIN_W, WIN_H); return out(p); }
    if (u.pathname === '/quit') { out({ ok: true }); return setTimeout(() => app.exit(0), 50); }
    res.writeHead(404); res.end();
  }).listen(VERIFY_PORT, '127.0.0.1');
}

app.whenReady().then(() => {
  const pos = loadPos();
  win = new BrowserWindow({ x: pos.x, y: pos.y, width: WIN_W, height: WIN_H, show: false, transparent: true, frame: false, thickFrame: false, alwaysOnTop: true, skipTaskbar: true, resizable: false, movable: true, hasShadow: false, fullscreenable: false, webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  win.once('ready-to-show', () => { win.setAlwaysOnTop(true, 'screen-saver'); win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); win.setIgnoreMouseEvents(true, { forward: true }); win.showInactive(); });
  win.webContents.on('console-message', (_e, lv, msg) => { if (lv >= 3) log(`renderer[ERR] ${msg}`); });
  win.loadFile(join(__dirname, 'index.html'));

  tray = new Tray(nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 }));
  tray.setToolTip('Hagemi Desktop (连接中...)');
  const toggle = () => { if (!win || win.isDestroyed()) return; win.isVisible() ? win.hide() : (win.showInactive(), win.setAlwaysOnTop(true, 'screen-saver')); syncMenu(); };
  const syncMenu = () => tray.setContextMenu(Menu.buildFromTemplate([
    { label: win?.isVisible() ? '隐藏 Hagemi' : '显示 Hagemi', click: toggle },
    { label: '重置位置到主屏右下角', click: () => { const p = defaultPos(); savePos(p.x, p.y); win?.setPosition(p.x, p.y, false); win?.setContentSize(WIN_W, WIN_H); win?.showInactive(); } },
    { label: '重新连接 Antigravity', click: () => { backoffMs = 1000; connectBridge(); } },
    { type: 'separator' },
    { label: '退出 Hagemi Desktop', click: () => app.quit() },
  ]));
  syncMenu();
  tray.on('double-click', toggle);

  connectBridge();
  startVerifyServer();

  // 1) 3s 置顶保活 + 35s SSE 假死检测自愈；2) 120ms 纯本地算术越界恢复穿透（零 executeJavaScript）
  setInterval(() => {
    if (win && !win.isDestroyed() && win.isVisible()) win.setAlwaysOnTop(true, 'screen-saver');
    if (bridgeUp && Date.now() - lastSseAt > 35000) { log('SSE heartbeat timeout, reconnecting'); bridgeUp = false; backoffMs = 1000; connectBridge(); }
  }, 3000).unref?.();
  setInterval(() => {
    if (!win || win.isDestroyed() || ignoreState || dragOrigin) return;
    const p = screen.getCursorScreenPoint(), b = win.getBounds();
    if (p.x < b.x || p.x > b.x + b.width || p.y < b.y || p.y > b.y + b.height) {
      ignoreState = true; win.setIgnoreMouseEvents(true, { forward: true });
    }
  }, 120).unref?.();
});

app.on('second-instance', () => { win?.showInactive(); win?.setAlwaysOnTop(true, 'screen-saver'); });
app.on('before-quit', () => { endDrag(); try { bridgeReq?.destroy(); } catch { /* ignore */ } });
