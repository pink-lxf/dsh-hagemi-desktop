// Independent objective verification & benchmark suite for Hagemi Desktop v2.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const VERIFY_PORT = 17899;
const BRIDGE_PORT = 17892;
const ELECTRON = join(__dirname, 'node_modules', 'electron', 'dist', 'electron.exe');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = async (url, timeoutMs = 4000) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  return res.json();
};

const BRIDGE_PLUGIN = join(homedir(), '.gemini', 'config', 'plugins', 'hagemi-desktop-bridge');
const PROD_FILES = [
  join(__dirname, 'main.mjs'),
  join(__dirname, 'preload.cjs'),
  join(__dirname, 'index.html'),
  join(__dirname, 'features.js'),
  join(__dirname, 'bridge', 'main.mjs'),
  join(__dirname, 'bridge', 'plugin.json'),
];

const lineStats = PROD_FILES.map((p) => ({
  file: p.split('\\').slice(-2).join('/'),
  lines: readFileSync(p, 'utf8').split(/\r?\n/).length,
}));
const totalLines = lineStats.reduce((a, b) => a + b.lines, 0);

const checks = [];
const record = (name, ok, detail) => {
  checks.push({ name, ok: !!ok, detail });
  console.log(`[VERIFY] ${ok ? 'PASS' : 'FAIL'} ${name}: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
};

record('code-reduction-over-50pct', totalLines < 565, { v1Lines: 1131, v2Lines: totalLines, reductionPct: +(((1131 - totalLines) / 1131) * 100).toFixed(1), files: lineStats });

// 1. 确认桥接服务在线（由 Antigravity 官方托管）
let bridgeHealth = null;
for (let i = 0; i < 15; i++) {
  try { bridgeHealth = await getJson(`http://127.0.0.1:${BRIDGE_PORT}/health`, 1500); break; } catch { await sleep(500); }
}
record('bridge-health', !!(bridgeHealth?.ok && bridgeHealth.quotaBuckets > 0), bridgeHealth || 'unreachable');

// 2. 清空所有 ANTIGRAVITY_* 环境变量启动独立 Electron，模拟纯桌面快捷方式双击
const cleanEnv = { ...process.env, HAGEMI_VERIFY_PORT: String(VERIFY_PORT) };
for (const k of Object.keys(cleanEnv)) {
  if (k.startsWith('ANTIGRAVITY_')) delete cleanEnv[k];
}

const tBoot = performance.now();
const child = spawn(ELECTRON, ['.'], { cwd: __dirname, env: cleanEnv, stdio: 'ignore' });

try {
  let state = null;
  for (let i = 0; i < 50; i++) {
    try {
      state = await getJson(`http://127.0.0.1:${VERIFY_PORT}/state`, 1000);
      if (state.rendererReady && state.bridgeUp && state.facts && state.artCount > 0) break;
    } catch { /* waiting */ }
    await sleep(150);
  }
  const coldStartMs = Math.round(performance.now() - tBoot);

  record('cold-start-and-bridge-autoconnect', !!(state?.rendererReady && state?.bridgeUp && !state?.patchError), {
    coldStartMs,
    rendererReady: state?.rendererReady,
    bridgeUp: state?.bridgeUp,
    artCount: state?.artCount,
    patchError: state?.patchError,
    rssMB: state?.rssMB,
  });

  record('live-antigravity-sync-not-sleeping', !!(state?.facts && state.facts.state !== 'sleeping' && state.facts.stashLabel), {
    state: state?.facts?.state,
    stashLabel: state?.facts?.stashLabel,
    hudCount: state?.facts?.hud?.length,
  });

  await sleep(800);
  const pixels = await getJson(`http://127.0.0.1:${VERIFY_PORT}/pixels`);
  record('transparent-no-white-box', pixels.cornersAlpha.every((a) => a === 0), pixels);
  record('pet-rendered-pixels', pixels.opaque > 1000 && pixels.opaque < pixels.width * pixels.height * 0.7, { opaque: pixels.opaque, total: pixels.width * pixels.height });

  const centerHit = await getJson(`http://127.0.0.1:${VERIFY_PORT}/hit?x=230&y=322`);
  const cornerHit = await getJson(`http://127.0.0.1:${VERIFY_PORT}/hit?x=5&y=5`);
  record('pixel-hit-test-accuracy', centerHit.hit === true && cornerHit.hit === false, { centerHit, cornerHit });

  const feat = await getJson(`http://127.0.0.1:${VERIFY_PORT}/test-features`);
  record('new-features-chat-and-tts-ready', feat.loaded && feat.openState === true && feat.chatHit === true && feat.closedState === false && feat.hasSpeech === true, feat);
  record('tray-icon-initialized', state?.trayOk === true, { trayOk: state?.trayOk });

  // 3. 混合 DPI（主屏 1.5x -> 副屏 1.0x）60 步连续拖拽基准测试
  const displays = state?.displays || [];
  const secondary = displays.find((d) => d.bounds.x !== 0 || d.bounds.y !== 0) || displays[0];
  const tx = Math.round(secondary.workArea.x + 160);
  const ty = Math.round(secondary.workArea.y + 140);
  const dragBench = await getJson(`http://127.0.0.1:${VERIFY_PORT}/bench-drag?x=${tx}&y=${ty}&steps=60`, 8000);
  record('cross-screen-drag-benchmark', Math.abs(dragBench.pos[0] - tx) <= 5 && Math.abs(dragBench.pos[1] - ty) <= 5 && dragBench.size[0] === 460 && dragBench.size[1] === 520 && dragBench.p95Ms < 16.6, dragBench);

  // 4. 拖拽后桌宠是否仍在中心（不飞出/不贴边隐藏）
  const afterHit = await getJson(`http://127.0.0.1:${VERIFY_PORT}/hit?x=230&y=322`);
  record('pet-centered-after-cross-screen-drag', afterHit.hit === true, afterHit);

  // 5. 复位主屏右下角
  await getJson(`http://127.0.0.1:${VERIFY_PORT}/reset`);
  await getJson(`http://127.0.0.1:${VERIFY_PORT}/quit`).catch(() => {});
} finally {
  setTimeout(() => { try { child.kill(); } catch { /* ignore */ } }, 300);
}

const failed = checks.filter((c) => !c.ok).length;
const report = { timestamp: new Date().toISOString(), passed: checks.length - failed, failed, totalLines, checks };
writeFileSync(join(__dirname, 'verify-report.json'), JSON.stringify(report, null, 2));
console.log(`[VERIFY] SUMMARY: ${report.passed}/${checks.length} passed, totalLines=${totalLines}`);
process.exit(failed === 0 ? 0 : 1);
