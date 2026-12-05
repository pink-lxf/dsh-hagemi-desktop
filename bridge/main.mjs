// Localhost bridge sidecar for standalone Hagemi Desktop (credentials stay in memory).
import { createServer } from 'node:http';
import { existsSync, mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PORT = Number(process.env.HAGEMI_BRIDGE_PORT || 17892);
const MINUTE = 60000;
const PET_CENTER = { x: 0.5, y: 0.62 };
const STARTED_AT = Date.now();
const log = (msg) => console.log(`[hagemi-bridge] ${msg}`);

const HERE = dirname(fileURLToPath(import.meta.url));
const geminiDir = process.env.ANTIGRAVITY_GEMINI_DIR || join(homedir(), '.gemini');
const appDataDir = resolve(geminiDir, process.env.ANTIGRAVITY_APP_DATA_DIR || 'antigravity');
const dataDir = join(appDataDir, 'sidecar_data', 'hagemi-desktop', 'data');
try { mkdirSync(dataDir, { recursive: true }); process.chdir(dataDir); } catch { /* ignore */ }

const LIB_DIR = process.env.HAGEMI_CORE_LIB_DIR || join(HERE, 'lib');
const load = (f) => import(pathToFileURL(join(LIB_DIR, f)).href);
const [{ Brain, Budget, ModelResolver }, { ambientTriggers, chooseState, classifyTurnEnd, festival, isLate, modelFamily, REACTIONS, timeOfDay }, { fill, resolveLanguage, UI }, { LanguageServer }, { Monitor }, { formatDuration, isResetSoon, levelForModel, parseQuota, quotaEvents, quotaRows, summarize }, { SettingsStore }] = await Promise.all(['brain.mjs', 'director.mjs', 'lines.mjs', 'ls-client.mjs', 'monitor.mjs', 'quota.mjs', 'settings.mjs'].map(load));

const clients = new Set();
const broadcast = (payload) => {
  const chunk = `data: ${JSON.stringify(payload)}\n\n`;
  for (const res of clients) { try { res.write(chunk); } catch { clients.delete(res); } }
};

const settings = new SettingsStore(join(dataDir, 'settings.json'));
const budget = new Budget(join(dataDir, 'budget.json'));
const ls = new LanguageServer();
const models = new ModelResolver(ls);

let appLang = 'zh-CN', selectedModel = null, activeSince = null, lastToolAt = 0;
let lastFactsJson = '', lastState = null, greeted = false, prevRun = 0, prevWait = false;
let facts = { running: 0, subagents: 0, category: null, idleMs: 0, quietMs: 0, connected: false };
let quota = { level: null, mood: 'ok', buckets: [], resetInMs: null };
let allBuckets = [], presence = { visible: true, focused: true, idleMs: 0 };

const lang = () => resolveLanguage(settings.value.language, appLang);
const ui = () => UI[lang()];
const qOpts = () => ({ lowAt: settings.value.quota.lowAt, criticalAt: settings.value.quota.criticalAt, resetSoonMs: settings.value.quota.resetSoonMin * MINUTE });
const petSettings = () => ({ ...settings.value, position: { ...PET_CENTER } });

const updateState = { phase: 'current', currentVersion: '1.0.0', canInstall: false, reason: '' };

const brain = new Brain({
  ls, budget, models, log,
  getSettings: () => settings.value,
  getLanguage: lang,
  getPresence: () => ({ visible: clients.size > 0, focused: true, idleMs: presence.idleMs }),
  getQuotaLevel: () => levelForModel(allBuckets, models.resolve(settings.value.ai.model)?.label || settings.value.ai.model),
  say: (r, trigger) => broadcast({ t: 'say', text: r.text, mood: r.mood, ai: r.ai, force: trigger === 'greet' }),
});

const hudRows = () => {
  const s = ui(), rows = quotaRows(quota.buckets, s, lang());
  rows.push({ label: s.hud_agents, value: facts.subagents ? fill(s.hud_subagents, facts) : facts.running ? fill(s.hud_running, facts) : s.hud_idle });
  if (settings.value.ai.enabled) rows.push({ label: s.hud_comments, value: `${budget.usage.calls}/${settings.value.ai.maxPerDay} · ~${budget.usage.tokens}` });
  if (!facts.connected) rows.push({ label: 'Antigravity', value: s.hud_unavailable });
  return rows;
};

const ctx = (extra = {}) => ({
  running: facts.running, subagents: facts.subagents, lastTool: facts.lastTool, toolCount: facts.toolCount,
  title: facts.title, userText: facts.userText, agentText: facts.agentText,
  quotaPercent: quota.level == null ? null : Math.round(quota.level * 100), model: selectedModel?.label, ...extra,
});

const moment = (trigger, extra = {}, options = {}) => {
  if (REACTIONS[trigger]?.react) broadcast({ t: 'react', ...REACTIONS[trigger].react });
  brain.consider(trigger, ctx(extra), options).catch((e) => log(`remark: ${e.message}`));
};

const buildFacts = () => {
  const idleMs = Math.min(facts.idleMs || 0, presence.visible ? presence.idleMs : Infinity);
  const state = chooseState({ ...facts, idleMs }, quota, { resetSoon: isResetSoon(quota, qOpts()) });
  if (lastState === 'sleeping' && state !== 'sleeping') moment('wake');
  lastState = state;
  return {
    t: 'facts', state, quota: quota.mood === 'empty' ? 'critical' : quota.mood, late: isLate(new Date()),
    subagents: facts.subagents, stashLevel: quota.level, stashLabel: quota.level == null ? '' : `${Math.round(quota.level * 100)}%`, hud: hudRows(),
  };
};

const publishFacts = (force = false) => {
  const msg = buildFacts(), json = JSON.stringify(msg);
  if (force || json !== lastFactsJson) { lastFactsJson = json; broadcast(msg); }
  else broadcast({ t: 'heartbeat' });
};

const monitor = new Monitor({
  ls, brainDir: join(appDataDir, 'brain'),
  onEvent(e) {
    if (e.type === 'turn_start') { activeSince ||= Date.now(); lastToolAt = Date.now(); moment('turn_start'); }
    else if (e.type === 'turn_end') moment(classifyTurnEnd(e), { title: e.title, toolCount: e.toolCount, durationMin: Math.round((e.durationMs || 0) / MINUTE), userText: e.userText, agentText: e.agentText, vars: { count: e.toolCount || 0 } });
    else if (e.type === 'tool') { lastToolAt = Date.now(); if (e.category === 'drawing') moment('drawing'); }
    else if (e.type === 'subagent_start') { const c = facts.subagents + 1; moment(c >= 3 ? 'subagent_many' : 'subagent_start', { vars: { count: c } }); }
    else if (e.type === 'subagent_done') { if (facts.subagents <= 1) moment('subagent_done'); }
    else if (['step_error', 'compact', 'context_big'].includes(e.type)) moment(e.type, { title: e.title });
  },
  onFacts(next) {
    const now = Date.now();
    facts = { ...next, quietMs: lastToolAt ? now - lastToolAt : 0 };
    if (next.waiting && !prevWait) moment('waiting');
    prevWait = next.waiting;
    if (next.running === 2 && prevRun < 2) moment('busy');
    if (next.running >= 3 && prevRun < 3) moment('swamped', { vars: { count: next.running } });
    prevRun = next.running;
    if (next.running || next.subagents) activeSince ||= now;
    else if (next.idleMs > 10 * MINUTE) activeSince = null;
    if (next.longestRunMs > 12 * MINUTE && !monitor.longRunWarned) { monitor.longRunWarned = true; moment('long_run', { durationMin: Math.round(next.longestRunMs / MINUTE) }); }
    if (!next.running) monitor.longRunWarned = false;
    publishFacts();
  },
});
monitor.onError = (e) => { if (facts.connected) log(`monitor: ${e.message}`); facts = { ...facts, connected: false }; };

async function pollQuota() {
  try {
    const now = Date.now();
    allBuckets = parseQuota(await ls.call('RetrieveUserQuotaSummary'), now);
    const next = summarize(allBuckets, selectedModel?.label || 'gemini', qOpts(), now);
    for (const ev of quotaEvents(quota, next, qOpts())) {
      if (ev.type !== 'quota_ok') moment(ev.type, { vars: { left: ev.type === 'reset_soon' ? formatDuration(ev.resetInMs, lang()) : `${Math.round(ev.level * 100)}%` } });
    }
    quota = next;
    publishFacts();
  } catch (e) { log(`quota: ${e.message}`); }
}

async function pollModel() {
  try {
    const id = (await readFile(join(appDataDir, 'antigravity_state.pbtxt'), 'utf8')).match(/last_selected_agent_model:\s*(\S+)/)?.[1];
    if (!id) return;
    await models.refresh();
    const label = models.labelOf(id);
    if (!label) return;
    const prev = selectedModel, next = { id, label, family: modelFamily(label) };
    selectedModel = next;
    if (prev && prev.id !== next.id) {
      if (next.family === 'claude' || next.family === 'gpt') moment(`model_rival_${next.family}`);
      else if (next.family === 'gemini' && prev.family !== 'gemini') moment('model_back');
    }
  } catch { /* ignore */ }
}

const sendModels = () => models.refresh().then((c) => broadcast({ t: 'models', models: c.map((x) => x.label), usage: budget.usage })).catch(() => {});

function handleMessage(m) {
  if (m.type === 'ready') {
    broadcast({ t: 'hello', settings: petSettings(), ui: ui() });
    broadcast({ t: 'update', update: updateState });
    lastFactsJson = ''; publishFacts(true); sendModels();
    if (!greeted) {
      greeted = true;
      setTimeout(() => {
        const scene = festival(new Date()) || `greet_${timeOfDay(new Date())}`;
        broadcast({ t: 'react', state: scene, ms: 4200, gesture: 'hop', burst: 'sparkles' });
        brain.consider('greet', {}, { line: scene }).catch(() => {});
      }, 900);
    }
  } else if (m.type === 'panelOpened') broadcast({ t: 'update', update: updateState });
  else if (m.type === 'settings') {
    const patch = { ...(m.patch || {}) }; delete patch.position;
    if (Object.keys(patch).length) {
      const before = settings.value.language; settings.patch(patch);
      if (settings.value.language !== before) broadcast({ t: 'settings', settings: petSettings(), ui: ui() });
      publishFacts();
    }
  } else if (m.type === 'presence') {
    presence = { visible: !!m.visible, focused: true, idleMs: Number(m.idleMs) || 0 };
    if (m.language) appLang = m.language;
  } else if (m.type === 'talk') brain.consider('talk', ctx(), { force: true, line: 'talk_offline' }).catch(() => {});
  else if (m.type === 'touch' && ['poke', 'pet', 'coax', 'annoyed', 'puffed', 'redhot', 'sulk', 'shaken', 'grab'].includes(m.kind)) {
    brain.consider(m.kind, {}).catch(() => {});
  }
}

const server = createServer((req, res) => {
  const path = new URL(req.url || '/', `http://127.0.0.1:${PORT}`).pathname;
  if (req.method === 'GET' && path === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, connected: facts.connected, running: facts.running, subagents: facts.subagents, quotaBuckets: allBuckets.length, clients: clients.size, uptimeSec: Math.round((Date.now() - STARTED_AT) / 1000) }));
  }
  if (req.method === 'GET' && path === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(': connected\n\n');
    clients.add(res);
    res.write(`data: ${JSON.stringify({ t: 'hello', settings: petSettings(), ui: ui() })}\n\n`);
    res.write(`data: ${JSON.stringify({ t: 'update', update: updateState })}\n\n`);
    res.write(`data: ${JSON.stringify(buildFacts())}\n\n`);
    sendModels();
    req.on('close', () => clients.delete(res));
    return;
  }
  if (req.method === 'POST' && path === '/message') {
    let body = '';
    req.on('data', (c) => { if (body.length < 65536) body += c; });
    req.on('end', () => {
      try { handleMessage(JSON.parse(body || '{}')); res.writeHead(200); res.end('{"ok":true}'); }
      catch (e) { res.writeHead(400); res.end(JSON.stringify({ ok: false, error: e.message })); }
    });
    return;
  }
  res.writeHead(404); res.end();
});
server.listen(PORT, '127.0.0.1', () => log(`listening on 127.0.0.1:${PORT}`));

const timers = [
  setInterval(pollQuota, 60000), setInterval(pollModel, 20000),
  setInterval(() => { for (const t of ambientTriggers({ now: Date.now(), active: facts.running > 0, activeSinceMs: activeSince ? Date.now() - activeSince : 0, lastRemarkAgoMs: Date.now() - brain.lastBubbleAt, idleMs: Math.min(facts.idleMs || 0, presence.idleMs || 0) })) { moment(t, { vars: { name: `${new Date().getHours()}:00` } }); break; } }, 5 * MINUTE),
  setInterval(() => { for (const r of clients) { try { r.write(': ping\n\n'); } catch { clients.delete(r); } } }, 15000),
];
timers.forEach((t) => t.unref?.());
pollModel().then(pollQuota);
monitor.start();

const keepAlive = setInterval(() => {}, 1 << 30);
const shutdown = () => { clearInterval(keepAlive); monitor.stop(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 1000).unref?.(); };
for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, shutdown);
const manifest = join(dirname(fileURLToPath(import.meta.url)), 'sidecar.json');
setInterval(() => { if (!existsSync(manifest)) shutdown(); }, 5000).unref?.();
