import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, powerMonitor, screen, Tray } from 'electron';
import { execFile } from 'node:child_process';
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WIN_W = 460, WIN_H = 520, PET_CENTER = { x: 0.5, y: 0.62 };
const SIZE_RADII = { xs: 70, s: 90, m: 110, l: 140, xl: 175 };
const bodyBox = () => { const r = SIZE_RADII[settings.value.size] || 110; const cx = WIN_W * 0.5, cy = WIN_H * 0.62; return { x0: cx - r, y0: cy - r * 1.15, x1: cx + r, y1: cy + r * 0.95 }; };
const BRIDGE_PORT = Number(process.env.HAGEMI_BRIDGE_PORT || 17892), VERIFY_PORT = Number(process.env.HAGEMI_VERIFY_PORT || 0);

// 与本机 dsh-pet 一致的 Windows 透明分层窗口渲染管线（缺一不可，否则 DWM 会隐身或出白框）
app.commandLine.appendSwitch('disable-gpu-compositing');
app.commandLine.appendSwitch('use-gl', 'angle');
app.commandLine.appendSwitch('use-angle', 'd3d11-warp-webgl');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
if (process.env.HAGEMI_FORCE_DSF === '1') app.commandLine.appendSwitch('force-device-scale-factor', '1');
if (process.platform === 'win32') app.setAppUserModelId('com.hagemi.desktop');

const geminiDir = process.env.ANTIGRAVITY_GEMINI_DIR || join(homedir(), '.gemini');
const appDataDir = resolve(geminiDir, process.env.ANTIGRAVITY_APP_DATA_DIR || 'antigravity');
const coreDir = app.isPackaged ? join(process.resourcesPath, 'core') : join(__dirname, 'core');
const iconPath = app.isPackaged ? join(process.resourcesPath, 'icon.png') : join(__dirname, 'build', 'icon.png');
const dataDir = join(appDataDir, 'sidecar_data', 'hagemi-desktop', 'data');
const stateFile = join(dataDir, 'desktop-state.json'), logFile = join(dataDir, 'desktop.log');
mkdirSync(dataDir, { recursive: true });

const log = (msg) => { const line = `[${new Date().toISOString()}] [hagemi-desktop] ${msg}`; console.log(line); try { appendFileSync(logFile, `${line}\n`); } catch {} };
process.on('uncaughtException', (err) => { log(`FATAL: ${err.stack || err}`); if (!VERIFY_PORT && app.isReady()) dialog.showErrorBox('Hagemi Desktop 启动异常', String(err.message || err)); });
if (!VERIFY_PORT && !app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

const load = (f) => import(pathToFileURL(join(coreDir, 'lib', f)).href);
const [{ resolveLanguage, UI }, { readArt, rendererSource }, { SettingsStore }] = await Promise.all(['lines.mjs', 'renderer-source.mjs', 'settings.mjs'].map(load));

const PATCHES = [
  ['drag-start', `      animator.override('dragged', 1e9);\n      send({ type: 'touch', kind: 'grab' });`, `      animator.override('dragged', 1e9);\n      send({ type: 'touch', kind: 'grab' });\n      window.__hagemiDesktopBridge?.onDragStart();`],
  ['drag-move', `    dragging.px = event.clientX;\n    dragging.py = event.clientY;`, `    dragging.px = event.clientX;\n    dragging.py = event.clientY;\n    if (dragging.moved) window.__hagemiDesktopBridge?.onDragMove();`],
  ['drag-end', `    if (wasDrag) {\n      animator.clearOverride('dragged');\n      if (shakeFlips >= 4) {\n        animator.override('dizzy', 3200);\n        send({ type: 'touch', kind: 'shaken' });\n      } else if (x < spriteW * 0.2 || x > viewW() - spriteW * 0.2) {\n        docked = x < spriteW * 0.2 ? 'left' : 'right';\n        vx = vy = 0;\n        keepInBounds();\n        savePosition();\n      } else if (Math.hypot(vx, vy) > 1100) {\n        animator.override('surprised', 700);\n      }\n      shakeFlips = 0;`, `    if (wasDrag) {\n      window.__hagemiDesktopBridge?.onDragEnd();\n      animator.clearOverride('dragged');\n      vx = vy = 0; shakeFlips = 0;`],
  ['drag-lock', `    if (dragging && dragging.moved) {\n      const goalX = dragging.px - dragging.offsetX, goalY = dragging.py - dragging.offsetY;\n      const nextX = lerp(x, goalX, 1 - Math.exp(-dt * 24)), nextY = lerp(y, goalY, 1 - Math.exp(-dt * 24));\n      vx = (nextX - x) / Math.max(dt, 0.001);\n      vy = (nextY - y) / Math.max(dt, 0.001);\n      x = nextX;\n      y = nextY;`, `    if (dragging && dragging.moved) { vx = 0; vy = 0;`],
  ['hit-test', `  // Click-through: the hit box only catches the pointer over painted pixels.\n  function updateHitTest(event) {`, `  window.__hagemiDesktopUiOpen = () => menu.classList.contains('show') || panel.classList.contains('show');\n  window.__hagemiDesktopHitTest = (cx, cy) => {\n    if (dragging) return true;\n    for (const el of [menu, panel, bubble]) if (el.classList.contains('show')) { const r = el.getBoundingClientRect(); if (cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom) return true; }\n    const over = !!rig.opaqueAt(current, (cx - (x - STAGE.w / 2 * scale)) / scale, (cy - (y - STAGE.h / 2 * scale)) / scale);\n    if (hit.style.pointerEvents !== (over ? 'auto' : 'none')) hit.style.pointerEvents = over ? 'auto' : 'none';\n    return over;\n  };\n  // Click-through: the hit box only catches the pointer over painted pixels.\n  function updateHitTest(event) {`],
];
export function patchRenderer(src) {
  let out = src.replace(/\r\n/g, '\n');
  for (const [name, target, rep] of PATCHES) { if (!out.includes(target)) throw new Error(`patch mismatch: ${name}`); out = out.replace(target, rep); }
  return out;
}

const settings = new SettingsStore(join(dataDir, 'settings.json'));
const prefs = (() => { try { return { opacity: 1, clickThroughLock: false, autoWalk: false, voiceNotify: true, pos: null, ...JSON.parse(readFileSync(stateFile, 'utf8')) }; } catch { return { opacity: 1, clickThroughLock: false, autoWalk: false, voiceNotify: true, pos: null }; } })();
const savePrefs = () => { try { writeFileSync(stateFile, JSON.stringify(prefs)); } catch {} };

let win = null, tray = null, dragOrigin = null, ignoreState = true, uiBusy = false, offBodyMs = 0, trayOk = false;
let walkDir = 1, walkUntil = 0, walkPauseUntil = 0;
let rendererReady = false, artCount = 0, bridgeUp = false, bridgeReq = null, reconnectTimer = null, backoffMs = 1000, lastSseAt = 0, lastFacts = null, patchError = null, syncMenu = () => {};

const sendPet = (m) => { if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('hagemi:to-pet', m); };
const sendFeat = (ev) => { if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('hagemi:feature', ev); };
const posOn = (d) => ({ x: Math.round(d.workArea.x + d.workArea.width - WIN_W - 12), y: Math.round(d.workArea.y + d.workArea.height - WIN_H + 30) });
const isVisiblePos = (x, y) => screen.getAllDisplays().some((d) => {
  const cx = x + WIN_W * 0.5, cy = y + WIN_H * 0.62, wa = d.workArea;
  return cx >= wa.x + 40 && cx <= wa.x + wa.width - 40 && cy >= wa.y + 40 && cy <= wa.y + wa.height - 40;
});
const initialPos = () => (Number.isFinite(prefs.pos?.x) && Number.isFinite(prefs.pos?.y) && isVisiblePos(prefs.pos.x, prefs.pos.y)) ? prefs.pos : posOn(screen.getPrimaryDisplay());
const setIgnore = (ign) => { const n = (prefs.clickThroughLock && !uiBusy) ? true : !!ign; if (n !== ignoreState) { ignoreState = n; win && !win.isDestroyed() && win.setIgnoreMouseEvents(n, { forward: !prefs.clickThroughLock || uiBusy }); } };
const assertTop = () => { if (win && !win.isDestroyed() && win.isVisible()) win.setAlwaysOnTop(true, 'screen-saver'); };
const sendOffline = () => { const ui = UI[resolveLanguage(settings.value.language, 'zh-CN')]; sendPet({ t: 'hello', settings: { ...settings.value, position: { ...PET_CENTER } }, ui }); sendPet({ t: 'facts', state: 'idle', quota: 'ok', late: false, subagents: 0, stashLevel: null, stashLabel: '', hud: [{ label: ui.hud_agents, value: ui.hud_idle }, { label: 'Antigravity', value: ui.hud_unavailable }] }); };
const postBridge = (m) => { const d = JSON.stringify(m), r = httpRequest({ hostname: '127.0.0.1', port: BRIDGE_PORT, path: '/message', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(d) }, timeout: 3000 }); r.on('error', () => {}); r.end(d); };
const scheduleReconnect = () => { if (reconnectTimer) return; const d = backoffMs; backoffMs = Math.min(8000, backoffMs * 2); reconnectTimer = setTimeout(() => { reconnectTimer = null; connectBridge(); }, d); reconnectTimer.unref?.(); };

function deployBridgeAsync() {
  const srcDir = app.isPackaged ? join(process.resourcesPath, 'bridge') : join(__dirname, 'bridge');
  if (!existsSync(join(srcDir, 'main.mjs'))) return;
  const bridgeRoot = join(geminiDir, 'config', 'plugins', 'hagemi-desktop-bridge'), sidecarDir = join(bridgeRoot, 'sidecars', 'bridge');
  const writeManifest = (nodeCmd) => {
    try {
      mkdirSync(sidecarDir, { recursive: true });
      copyFileSync(join(srcDir, 'plugin.json'), join(bridgeRoot, 'plugin.json'));
      copyFileSync(join(srcDir, 'main.mjs'), join(sidecarDir, 'main.mjs'));
      cpSync(join(coreDir, 'lib'), join(sidecarDir, 'lib'), { recursive: true, force: true });
      writeFileSync(join(sidecarDir, 'sidecar.json'), JSON.stringify({ display_name: 'Hagemi Desktop Bridge', description: 'Local bridge for Hagemi Desktop.', command: nodeCmd, args: ['main.mjs'], restart_policy: 'always' }, null, 2));
    } catch (e) { log(`bridge deploy: ${e.message}`); }
  };
  if (process.platform !== 'win32') return writeManifest('node');
  execFile('where.exe', ['node'], { windowsHide: true, timeout: 3000 }, (_err, stdout) => {
    const found = String(stdout || '').split(/\r?\n/).map((s) => s.trim()).find((s) => s.toLowerCase().endsWith('node.exe') && existsSync(s));
    writeManifest(found || 'node');
  });
}

function connectBridge() {
  if (bridgeReq) { try { bridgeReq.destroy(); } catch {} bridgeReq = null; }
  const req = httpRequest({ hostname: '127.0.0.1', port: BRIDGE_PORT, path: '/events', method: 'GET', headers: { Accept: 'text/event-stream' } }, (res) => {
    if (res.statusCode !== 200) { res.resume(); return scheduleReconnect(); }
    bridgeUp = true; backoffMs = 1000; lastSseAt = Date.now(); syncMenu();
    if (rendererReady) postBridge({ type: 'ready' });
    let buf = ''; res.setEncoding('utf8');
    res.on('data', (chunk) => {
      lastSseAt = Date.now(); buf += chunk;
      for (let i; (i = buf.indexOf('\n\n')) !== -1; ) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        for (const line of block.split('\n')) {
          if (!line.startsWith('data: ')) continue;
          try {
            const p = JSON.parse(line.slice(6));
            if (p.t === 'chat_done') { sendFeat({ t: 'chat-done' }); continue; }
            if (p.t === 'notify') { if (prefs.voiceNotify) sendFeat({ t: 'tts', text: p.text }); continue; }
            if (p.t === 'facts') { const ch = lastFacts?.stashLabel !== p.stashLabel; lastFacts = p; if (ch) syncMenu(); }
            if (p.t === 'hello' && p.settings) p.settings = { ...p.settings, position: { ...PET_CENTER } };
            sendPet(p);
          } catch {}
        }
      }
    });
    const drop = () => { if (!bridgeUp) return; bridgeUp = false; bridgeReq = null; syncMenu(); sendOffline(); scheduleReconnect(); };
    res.on('end', drop); res.on('error', drop);
  });
  req.on('error', () => { if (bridgeUp) { bridgeUp = false; syncMenu(); sendOffline(); } bridgeReq = null; scheduleReconnect(); });
  req.end(); bridgeReq = req;
}

const startDrag = () => { if (!win || win.isDestroyed() || prefs.clickThroughLock) return; const c = screen.getCursorScreenPoint(), [wx, wy] = win.getPosition(); dragOrigin = { cx: c.x, cy: c.y, wx, wy, lx: wx, ly: wy }; };
const moveDrag = () => { if (!win || win.isDestroyed() || !dragOrigin) return; const p = screen.getCursorScreenPoint(), nx = Math.round(dragOrigin.wx + p.x - dragOrigin.cx), ny = Math.round(dragOrigin.wy + p.y - dragOrigin.cy); if (nx !== dragOrigin.lx || ny !== dragOrigin.ly) { dragOrigin.lx = nx; dragOrigin.ly = ny; win.setPosition(nx, ny, false); } };
const endDrag = () => { if (!dragOrigin) return; dragOrigin = null; if (win && !win.isDestroyed()) { win.setContentSize(WIN_W, WIN_H); const [x, y] = win.getPosition(); prefs.pos = { x, y }; savePrefs(); } };

ipcMain.handle('hagemi:get-renderer', () => { try { patchError = null; return patchRenderer(rendererSource({ standalone: false }).source); } catch (e) { patchError = e.message; log(`patch failed: ${e.message}`); syncMenu(); return rendererSource({ standalone: false }).source; } });
ipcMain.on('hagemi:ignore-mouse', (_e, ign) => setIgnore(ign));
ipcMain.on('hagemi:ui-busy', (_e, b) => { uiBusy = !!b; if (uiBusy) setIgnore(false); else if (prefs.clickThroughLock) setIgnore(true); });
ipcMain.on('hagemi:focus-chat', () => { if (win && !win.isDestroyed()) { win.show(); win.focus(); } });
ipcMain.on('hagemi:copy', (_e, text) => { try { clipboard.writeText(String(text || '')); } catch {} });
ipcMain.on('hagemi:chat', (_e, text) => {
  if (bridgeUp) postBridge({ type: 'chat', text: String(text || '').slice(0, 1200) });
  else { sendPet({ t: 'say', text: 'Antigravity 还没连上喵，打开客户端就能陪你聊天啦~', mood: 'oops', force: true }); sendFeat({ t: 'chat-done' }); }
});
ipcMain.handle('hagemi:inspect-file', (_e, f) => {
  const name = String(f?.name || '文件'), filePath = String(f?.path || ''), size = Number(f?.size) || 0;
  const sizeText = size < 1024 ? `${size}B` : size < 1048576 ? `${(size / 1024).toFixed(1)}KB` : `${(size / 1048576).toFixed(1)}MB`;
  let excerpt = '';
  if (filePath && existsSync(filePath) && /\.(txt|md|json|js|mjs|cjs|ts|py|yml|yaml|csv|log|html|css|xml|ini|sh|bat|ps1)$/i.test(name)) {
    try { if (statSync(filePath).size <= 262144) excerpt = readFileSync(filePath, 'utf8').slice(0, 600).trim(); } catch {}
  }
  return { name, path: filePath, sizeText, excerpt };
});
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
    if (m.type === 'settings') { const p = { ...(m.patch || {}) }; delete p.position; if (Object.keys(p).length) { settings.patch(p); bridgeUp ? postBridge({ type: 'settings', patch: p }) : sendOffline(); } return; }
    if (bridgeUp) postBridge(m);
  } catch {}
});

function startVerifyServer() {
  if (!VERIFY_PORT) return;
  createServer(async (req, res) => {
    const u = new URL(req.url || '/', `http://127.0.0.1:${VERIFY_PORT}`), out = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (u.pathname === '/state') return out({ rendererReady, artCount, bridgeUp, trayOk, ignoreState, dragging: !!dragOrigin, uiBusy, opacity: prefs.opacity, clickThroughLock: prefs.clickThroughLock, patchError, pos: win?.getPosition(), size: win?.getContentSize(), displays: screen.getAllDisplays().map((d) => ({ id: d.id, bounds: d.bounds, workArea: d.workArea, scale: d.scaleFactor })), facts: lastFacts, rssMB: Math.round(process.memoryUsage().rss / 1048576) });
    if (u.pathname === '/pixels') { const img = await win.webContents.capturePage(), s = img.getSize(), b = img.toBitmap(), a = (x, y) => b[(y * s.width + x) * 4 + 3]; let opaque = 0; for (let i = 3; i < b.length; i += 4) if (b[i] > 20) opaque++; return out({ width: s.width, height: s.height, cornersAlpha: [a(2, 2), a(s.width - 3, 2), a(2, s.height - 3), a(s.width - 3, s.height - 3)], opaque }); }
    if (u.pathname === '/hit') { const cx = +u.searchParams.get('x'), cy = +u.searchParams.get('y'); return out({ cx, cy, hit: await win.webContents.executeJavaScript(`typeof window.__hagemiDesktopHitTest==='function'?window.__hagemiDesktopHitTest(${cx},${cy}):false`) }); }
    if (u.pathname === '/test-features') {
      const resFeat = await win.webContents.executeJavaScript(`(() => {
        const f = window.__hagemiFeatures;
        if (!f) return { loaded: false };
        f.setChatOpen(true);
        const openState = f.isOpen();
        const chatHit = f.hit(230, 485);
        f.setChatOpen(false);
        const closedState = f.isOpen();
        return { loaded: true, openState, chatHit, closedState, hasSpeech: !!window.speechSynthesis };
      })()`);
      return out(resFeat);
    }
    if (u.pathname === '/bench-drag') { const x = +u.searchParams.get('x'), y = +u.searchParams.get('y'), steps = Math.min(200, +u.searchParams.get('steps') || 50), [sx, sy] = win.getPosition(), samples = []; startDrag(); for (let i = 1; i <= steps; i++) { const t0 = performance.now(); win.setPosition(Math.round(sx + (x - sx) * i / steps), Math.round(sy + (y - sy) * i / steps), false); samples.push(performance.now() - t0); } endDrag(); samples.sort((a, b) => a - b); return out({ pos: win.getPosition(), size: win.getContentSize(), steps, p50Ms: +samples[Math.floor(steps * 0.5)].toFixed(3), p95Ms: +samples[Math.floor(steps * 0.95)].toFixed(3), maxMs: +samples[steps - 1].toFixed(3) }); }
    if (u.pathname === '/reset') { const p = posOn(screen.getPrimaryDisplay()); prefs.pos = p; savePrefs(); win.setPosition(p.x, p.y, false); win.setContentSize(WIN_W, WIN_H); return out(p); }
    if (u.pathname === '/quit') { out({ ok: true }); return setTimeout(() => app.exit(0), 50); }
    res.writeHead(404); res.end();
  }).listen(VERIFY_PORT, '127.0.0.1');
}

const revealAndGreet = () => {
  if (!win || win.isDestroyed()) return;
  prefs.clickThroughLock = false; savePrefs();
  const [x, y] = win.getPosition();
  if (!isVisiblePos(x, y)) { const p = posOn(screen.getPrimaryDisplay()); prefs.pos = p; savePrefs(); win.setPosition(p.x, p.y, false); }
  if (prefs.opacity < 0.65) { prefs.opacity = 1; savePrefs(); }
  sendFeat({ t: 'opacity', value: prefs.opacity });
  win.showInactive(); assertTop(); syncMenu();
  sendPet({ t: 'react', state: 'happy', ms: 1800, gesture: 'hop', burst: 'sparkles' });
};

app.whenReady().then(() => {
  deployBridgeAsync();
  const pos = initialPos();
  win = new BrowserWindow({ x: pos.x, y: pos.y, width: WIN_W, height: WIN_H, show: false, transparent: true, frame: false, thickFrame: false, alwaysOnTop: true, skipTaskbar: true, resizable: false, movable: true, hasShadow: false, fullscreenable: false, webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  const showPetWindow = () => {
    if (!win || win.isDestroyed()) return;
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.setIgnoreMouseEvents(true, { forward: !prefs.clickThroughLock });
    if (!win.isVisible()) win.showInactive();
    sendFeat({ t: 'opacity', value: prefs.opacity });
    log(`window shown: visible=${win.isVisible()} bounds=${JSON.stringify(win.getBounds())}`);
  };
  win.once('ready-to-show', showPetWindow);
  win.webContents.once('did-finish-load', () => setTimeout(showPetWindow, 150));
  win.webContents.on('console-message', (_e, lv, msg) => { if (lv >= 3) log(`renderer[ERR] ${msg}`); });
  win.loadFile(join(__dirname, 'index.html'));

  const toggle = () => { if (!win || win.isDestroyed()) return; win.isVisible() ? win.hide() : (win.showInactive(), assertTop()); syncMenu(); };
  const moveTo = (d) => { const p = posOn(d); prefs.pos = p; savePrefs(); win?.setPosition(p.x, p.y, false); win?.setContentSize(WIN_W, WIN_H); win?.showInactive(); assertTop(); };

  // 使用 Buffer 读取图标，彻底免疫 Windows 中文路径下 Tray 创建失败
  try {
    const icon = existsSync(iconPath) ? nativeImage.createFromBuffer(readFileSync(iconPath)).resize({ width: 16, height: 16 }) : nativeImage.createEmpty();
    tray = new Tray(icon); trayOk = !icon.isEmpty();
  } catch (e) { log(`tray init warning: ${e.message}`); }

  syncMenu = () => {
    if (!tray) return;
    const st = patchError ? `补丁异常: ${patchError}` : bridgeUp ? `已连接 Antigravity${lastFacts?.stashLabel ? ` · 小鱼干 ${lastFacts.stashLabel}` : ''}` : '独立运行（等待 Antigravity）';
    tray.setToolTip(`Hagemi Desktop - ${st}`);
    const pid = screen.getPrimaryDisplay().id;
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: st, enabled: false }, { type: 'separator' },
      { label: `${win?.isVisible() ? '隐藏' : '显示'} Hagemi (Alt+Shift+H)`, click: toggle },
      { label: '快捷聊天框 (Alt+Shift+C)', click: () => { if (win && !win.isDestroyed()) { win.show(); win.focus(); sendFeat({ t: 'toggle-chat' }); } } },
      { label: '让 Hagemi 说句话 (Alt+Shift+T)', click: () => bridgeUp && postBridge({ type: 'talk' }) },
      { label: '自动桌面溜达', type: 'checkbox', checked: !!prefs.autoWalk, click: (it) => { prefs.autoWalk = it.checked; savePrefs(); syncMenu(); } },
      { label: '任务语音播报 (TTS)', type: 'checkbox', checked: !!prefs.voiceNotify, click: (it) => { prefs.voiceNotify = it.checked; savePrefs(); syncMenu(); } },
      { label: '勿扰穿透模式（防误触）', type: 'checkbox', checked: !!prefs.clickThroughLock, click: (it) => { prefs.clickThroughLock = it.checked; savePrefs(); ignoreState = !prefs.clickThroughLock; setIgnore(true); syncMenu(); } },
      { label: '透明度', submenu: [1, 0.85, 0.65, 0.45].map((v) => ({ label: `${Math.round(v * 100)}%`, type: 'radio', checked: Math.abs(prefs.opacity - v) < 0.02, click: () => { prefs.opacity = v; savePrefs(); sendFeat({ t: 'opacity', value: v }); syncMenu(); } })) },
      { label: '移动到屏幕', submenu: screen.getAllDisplays().map((d, i) => ({ label: `显示器 ${i + 1}${d.id === pid ? '（主屏）' : '（副屏）'}`, click: () => moveTo(d) })) },
      { label: '开机自启动', type: 'checkbox', checked: app.getLoginItemSettings().openAtLogin, click: (it) => { app.setLoginItemSettings({ openAtLogin: it.checked }); syncMenu(); } },
      { label: '重新连接 Antigravity', click: () => { backoffMs = 1000; connectBridge(); } },
      { type: 'separator' }, { label: '退出 Hagemi Desktop', click: () => app.quit() },
    ]));
  };
  syncMenu(); tray?.on('double-click', toggle);

  if (!VERIFY_PORT) {
    const bindKey = (acc, fn) => { if (!globalShortcut.register(acc, fn)) log(`hotkey already in use: ${acc}`); };
    bindKey('Alt+Shift+H', toggle);
    bindKey('Alt+Shift+T', () => bridgeUp && postBridge({ type: 'talk' }));
    bindKey('Alt+Shift+C', () => { if (win && !win.isDestroyed()) { win.show(); win.focus(); sendFeat({ t: 'toggle-chat' }); } });
  }
  powerMonitor.on('resume', () => { assertTop(); backoffMs = 1000; connectBridge(); });
  screen.on('display-removed', () => { if (win && !win.isDestroyed()) { const [x, y] = win.getPosition(); if (!isVisiblePos(x, y)) moveTo(screen.getPrimaryDisplay()); } syncMenu(); });
  screen.on('display-added', syncMenu);

  connectBridge(); startVerifyServer();
  setInterval(() => { if (process.platform === 'win32' && win && !win.isDestroyed() && win.isVisible()) win.setSkipTaskbar(true); if (bridgeUp && Date.now() - lastSseAt > 35000) { bridgeUp = false; backoffMs = 1000; connectBridge(); } }, 3000).unref?.();
  setInterval(() => {
    if (!win || win.isDestroyed() || !win.isVisible() || dragOrigin || prefs.clickThroughLock) return;
    const p = screen.getCursorScreenPoint(), b = win.getBounds();
    if (p.x < b.x || p.x >= b.x + b.width || p.y < b.y || p.y >= b.y + b.height) { offBodyMs = 0; return setIgnore(true); }
    const cx = p.x - b.x, cy = p.y - b.y, box = bodyBox();
    if (cx >= box.x0 && cx <= box.x1 && cy >= box.y0 && cy <= box.y1) { offBodyMs = 0; return setIgnore(false); }
    if (uiBusy) { offBodyMs = 0; return; }
    offBodyMs += 60; if (!ignoreState && offBodyMs >= 400) setIgnore(true);
  }, 60).unref?.();
  // 自动桌面溜达（在当前显示器工作区内慢速漫步，鼠标靠近/拖拽/交互时自动停步）
  setInterval(() => {
    if (!prefs.autoWalk || !win || win.isDestroyed() || !win.isVisible() || dragOrigin || uiBusy) return;
    const now = Date.now(), p = screen.getCursorScreenPoint(), b = win.getBounds();
    if (p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height) return;
    if (now < walkPauseUntil) return;
    if (now > walkUntil) {
      if (walkUntil && Math.random() < 0.6) { walkPauseUntil = now + 4000 + Math.random() * 5000; walkUntil = 0; return; }
      walkDir = Math.random() < 0.5 ? -1 : 1;
      walkUntil = now + 4000 + Math.random() * 5000;
    }
    const wa = screen.getDisplayMatching(b).workArea;
    const minX = wa.x - 80, maxX = wa.x + wa.width - WIN_W + 80;
    let nx = b.x + walkDir * 2;
    if (nx <= minX) { nx = minX; walkDir = 1; }
    else if (nx >= maxX) { nx = maxX; walkDir = -1; }
    win.setPosition(Math.round(nx), b.y, false);
  }, 45).unref?.();
});

app.on('second-instance', revealAndGreet);
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('before-quit', () => { endDrag(); if (win && !win.isDestroyed()) { const [x, y] = win.getPosition(); if (isVisiblePos(x, y)) { prefs.pos = { x, y }; savePrefs(); } } try { bridgeReq?.destroy(); } catch {} });
