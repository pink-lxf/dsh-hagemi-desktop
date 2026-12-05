// Compact localhost bridge sidecar for Hagemi Desktop (credentials stay in memory).
import { createServer } from 'node:http';
import { existsSync, mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PORT = Number(process.env.HAGEMI_BRIDGE_PORT || 17892), MINUTE = 60000, STARTED = Date.now();
const HERE = dirname(fileURLToPath(import.meta.url));
const geminiDir = process.env.ANTIGRAVITY_GEMINI_DIR || join(homedir(), '.gemini');
const appDataDir = resolve(geminiDir, process.env.ANTIGRAVITY_APP_DATA_DIR || 'antigravity');
const dataDir = join(appDataDir, 'sidecar_data', 'hagemi-desktop', 'data');
try { mkdirSync(dataDir, { recursive: true }); process.chdir(dataDir); } catch {}

const LIB_DIR = process.env.HAGEMI_CORE_LIB_DIR || join(HERE, 'lib');
const load = (f) => import(pathToFileURL(join(LIB_DIR, f)).href);
const [{ Brain, Budget, ModelResolver }, { ambientTriggers, chooseState, classifyTurnEnd, festival, isLate, modelFamily, REACTIONS, timeOfDay }, { fill, resolveLanguage, UI }, { LanguageServer }, { Monitor }, { formatDuration, isResetSoon, levelForModel, parseQuota, quotaEvents, quotaRows, summarize }, { SettingsStore }] = await Promise.all(['brain.mjs', 'director.mjs', 'lines.mjs', 'ls-client.mjs', 'monitor.mjs', 'quota.mjs', 'settings.mjs'].map(load));

const clients = new Set();
const broadcast = (p) => { const s = `data: ${JSON.stringify(p)}\n\n`; for (const r of clients) { try { r.write(s); } catch { clients.delete(r); } } };
const settings = new SettingsStore(join(dataDir, 'settings.json')), budget = new Budget(join(dataDir, 'budget.json')), ls = new LanguageServer(), models = new ModelResolver(ls);
const updateState = { phase: 'current', currentVersion: '1.0.0', canInstall: false, reason: '' };

let appLang = 'zh-CN', selectedModel = null, activeSince = null, lastToolAt = 0, lastFactsJson = '', lastState = null, greeted = false, prevRun = 0, prevWait = false;
let facts = { running: 0, subagents: 0, category: null, idleMs: 0, quietMs: 0, connected: false }, quota = { level: null, mood: 'ok', buckets: [], resetInMs: null }, allBuckets = [], presence = { visible: true, focused: true, idleMs: 0 };

const lang = () => resolveLanguage(settings.value.language, appLang), ui = () => UI[lang()];
const qOpts = () => ({ lowAt: settings.value.quota.lowAt, criticalAt: settings.value.quota.criticalAt, resetSoonMs: settings.value.quota.resetSoonMin * MINUTE });
const petSettings = () => ({ ...settings.value, position: { x: 0.5, y: 0.62 } });
const ctx = (extra = {}) => ({ running: facts.running, subagents: facts.subagents, lastTool: facts.lastTool, toolCount: facts.toolCount, title: facts.title, userText: facts.userText, agentText: facts.agentText, quotaPercent: quota.level == null ? null : Math.round(quota.level * 100), model: selectedModel?.label, ...extra });
const brain = new Brain({ ls, budget, models, log: () => {}, getSettings: () => settings.value, getLanguage: lang, getPresence: () => ({ visible: clients.size > 0, focused: true, idleMs: presence.idleMs }), getQuotaLevel: () => levelForModel(allBuckets, models.resolve(settings.value.ai.model)?.label || settings.value.ai.model), say: (r, tr) => broadcast({ t: 'say', text: r.text, mood: r.mood, ai: r.ai, force: tr === 'greet' }) });
const moment = (tr, ex = {}, opt = {}) => { if (REACTIONS[tr]?.react) broadcast({ t: 'react', ...REACTIONS[tr].react }); brain.consider(tr, ctx(ex), opt).catch(() => {}); };

const buildFacts = () => {
  const s = ui(), rows = quotaRows(quota.buckets, s, lang());
  rows.push({ label: s.hud_agents, value: facts.subagents ? fill(s.hud_subagents, facts) : facts.running ? fill(s.hud_running, facts) : s.hud_idle });
  if (settings.value.ai.enabled) rows.push({ label: s.hud_comments, value: `${budget.usage.calls}/${settings.value.ai.maxPerDay} · ~${budget.usage.tokens}` });
  if (!facts.connected) rows.push({ label: 'Antigravity', value: s.hud_unavailable });
  const state = chooseState({ ...facts, idleMs: Math.min(facts.idleMs || 0, presence.visible ? presence.idleMs : Infinity) }, quota, { resetSoon: isResetSoon(quota, qOpts()) });
  if (lastState === 'sleeping' && state !== 'sleeping') moment('wake');
  lastState = state;
  return { t: 'facts', state, quota: quota.mood === 'empty' ? 'critical' : quota.mood, late: isLate(new Date()), subagents: facts.subagents, stashLevel: quota.level, stashLabel: quota.level == null ? '' : `${Math.round(quota.level * 100)}%`, hud: rows };
};
const publishFacts = (force = false) => { const m = buildFacts(), j = JSON.stringify(m); if (force || j !== lastFactsJson) { lastFactsJson = j; broadcast(m); } else broadcast({ t: 'heartbeat' }); };

const monitor = new Monitor({
  ls, brainDir: join(appDataDir, 'brain'),
  onEvent(e) {
    if (e.type === 'turn_start') { activeSince ||= Date.now(); lastToolAt = Date.now(); moment('turn_start'); }
    else if (e.type === 'turn_end') { moment(classifyTurnEnd(e), { title: e.title, toolCount: e.toolCount, durationMin: Math.round((e.durationMs || 0) / MINUTE), userText: e.userText, agentText: e.agentText, vars: { count: e.toolCount || 0 } }); broadcast({ t: 'notify', kind: 'done', text: '任务完成啦，快来看看结果吧' }); }
    else if (e.type === 'tool') { lastToolAt = Date.now(); if (e.category === 'drawing') moment('drawing'); }
    else if (e.type === 'subagent_start') { const c = facts.subagents + 1; moment(c >= 3 ? 'subagent_many' : 'subagent_start', { vars: { count: c } }); }
    else if (e.type === 'subagent_done' && facts.subagents <= 1) moment('subagent_done');
    else if (['step_error', 'compact', 'context_big'].includes(e.type)) { moment(e.type, { title: e.title }); if (e.type === 'step_error') broadcast({ t: 'notify', kind: 'error', text: '注意一下，刚才的步骤好像出错了' }); }
  },
  onFacts(next) {
    const now = Date.now();
    facts = { ...next, quietMs: lastToolAt ? now - lastToolAt : 0 };
    if (next.waiting && !prevWait) { moment('waiting'); broadcast({ t: 'notify', kind: 'waiting', text: '代理正在等你确认回复哦' }); } prevWait = next.waiting;
    if (next.running === 2 && prevRun < 2) moment('busy');
    if (next.running >= 3 && prevRun < 3) moment('swamped', { vars: { count: next.running } });
    prevRun = next.running;
    activeSince = (next.running || next.subagents) ? (activeSince || now) : (next.idleMs > 10 * MINUTE ? null : activeSince);
    if (next.longestRunMs > 12 * MINUTE && !monitor.longRunWarned) { monitor.longRunWarned = true; moment('long_run', { durationMin: Math.round(next.longestRunMs / MINUTE) }); }
    if (!next.running) monitor.longRunWarned = false;
    publishFacts();
  },
});
monitor.onError = () => { facts = { ...facts, connected: false }; };

async function pollQuota() {
  try {
    const now = Date.now();
    allBuckets = parseQuota(await ls.call('RetrieveUserQuotaSummary'), now);
    const next = summarize(allBuckets, selectedModel?.label || 'gemini', qOpts(), now);
    for (const ev of quotaEvents(quota, next, qOpts())) if (ev.type !== 'quota_ok') moment(ev.type, { vars: { left: ev.type === 'reset_soon' ? formatDuration(ev.resetInMs, lang()) : `${Math.round(ev.level * 100)}%` } });
    quota = next; publishFacts();
  } catch {}
}
async function pollModel() {
  try {
    const id = (await readFile(join(appDataDir, 'antigravity_state.pbtxt'), 'utf8')).match(/last_selected_agent_model:\s*(\S+)/)?.[1];
    if (!id) return; await models.refresh(); const label = models.labelOf(id); if (!label) return;
    const prev = selectedModel; selectedModel = { id, label, family: modelFamily(label) };
    if (prev && prev.id !== id) { if (['claude', 'gpt'].includes(selectedModel.family)) moment(`model_rival_${selectedModel.family}`); else if (selectedModel.family === 'gemini' && prev.family !== 'gemini') moment('model_back'); }
  } catch {}
}

const sendModels = () => models.refresh().then((c) => broadcast({ t: 'models', models: c.map((x) => x.label), usage: budget.usage })).catch(() => {});
const handleMsg = (m) => {
  if (m.type === 'ready') {
    broadcast({ t: 'hello', settings: petSettings(), ui: ui() }); broadcast({ t: 'update', update: updateState }); lastFactsJson = ''; publishFacts(true); sendModels();
    if (!greeted) { greeted = true; setTimeout(() => { const sc = festival(new Date()) || `greet_${timeOfDay(new Date())}`; broadcast({ t: 'react', state: sc, ms: 4200, gesture: 'hop', burst: 'sparkles' }); brain.consider('greet', {}, { line: sc }).catch(() => {}); }, 900); }
  } else if (m.type === 'panelOpened') broadcast({ t: 'update', update: updateState });
  else if (m.type === 'settings') { const p = { ...(m.patch || {}) }; delete p.position; if (Object.keys(p).length) { const b = settings.value.language; settings.patch(p); if (settings.value.language !== b) broadcast({ t: 'settings', settings: petSettings(), ui: ui() }); publishFacts(); } }
  else if (m.type === 'presence') { presence = { visible: !!m.visible, focused: true, idleMs: Number(m.idleMs) || 0 }; if (m.language) appLang = m.language; }
  else if (m.type === 'talk') brain.consider('talk', ctx(), { force: true, line: 'talk_offline' }).catch(() => {});
  else if (m.type === 'chat' && m.text) {
    (async () => {
      try {
        await models.refresh();
        const model = models.resolve(settings.value.ai?.model || 'gemini 3.8 flash') || models.configs[0];
        if (!model) throw new Error('no model');
        const prompt = `你是桌宠哈基米（Hagemi），一只可爱活泼的二次元猫娘助手。请用自然简洁的${lang() === 'zhs' ? '简体中文' : 'English'}（不超过90字）直接回答用户的问题：\n${String(m.text).slice(0, 1000)}`;
        const r = await ls.call('GetModelResponse', { prompt, model: model.id }, 25000);
        const reply = String(r?.response || '').trim().replace(/^["']|["']$/g, '').slice(0, 200) || '喵~ 收到啦！';
        broadcast({ t: 'say', text: reply, mood: 'happy', ai: true, force: true });
      } catch {
        broadcast({ t: 'say', text: '暂时没连上模型喵，请确认 Antigravity 已登录~', mood: 'oops', ai: false, force: true });
      } finally {
        broadcast({ t: 'chat_done' });
      }
    })();
  }
  else if (m.type === 'touch' && ['poke', 'pet', 'coax', 'annoyed', 'puffed', 'redhot', 'sulk', 'shaken', 'grab'].includes(m.kind)) brain.consider(m.kind, {}).catch(() => {});
};

const server = createServer((req, res) => {
  const path = new URL(req.url || '/', `http://127.0.0.1:${PORT}`).pathname;
  if (req.method === 'GET' && path === '/health') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: true, connected: facts.connected, running: facts.running, subagents: facts.subagents, quotaBuckets: allBuckets.length, clients: clients.size, uptimeSec: Math.round((Date.now() - STARTED) / 1000) })); }
  if (req.method === 'GET' && path === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(': connected\n\n'); clients.add(res);
    for (const msg of [{ t: 'hello', settings: petSettings(), ui: ui() }, { t: 'update', update: updateState }, buildFacts()]) res.write(`data: ${JSON.stringify(msg)}\n\n`);
    sendModels(); req.on('close', () => clients.delete(res)); return;
  }
  if (req.method === 'POST' && path === '/message') { let b = ''; req.on('data', (c) => { if (b.length < 65536) b += c; }); req.on('end', () => { try { handleMsg(JSON.parse(b || '{}')); res.writeHead(200); res.end('{"ok":true}'); } catch (e) { res.writeHead(400); res.end(JSON.stringify({ ok: false, error: e.message })); } }); return; }
  res.writeHead(404); res.end();
}).listen(PORT, '127.0.0.1', () => console.log(`[hagemi-bridge] listening on http://127.0.0.1:${PORT}`));

[setInterval(pollQuota, 60000), setInterval(pollModel, 20000), setInterval(() => { for (const t of ambientTriggers({ now: Date.now(), active: facts.running > 0, activeSinceMs: activeSince ? Date.now() - activeSince : 0, lastRemarkAgoMs: Date.now() - brain.lastBubbleAt, idleMs: Math.min(facts.idleMs || 0, presence.idleMs || 0) })) { moment(t, { vars: { name: `${new Date().getHours()}:00` } }); break; } }, 5 * MINUTE), setInterval(() => { for (const r of clients) { try { r.write(': ping\n\n'); } catch { clients.delete(r); } } }, 15000)].forEach((t) => t.unref?.());
pollModel().then(pollQuota); monitor.start();
const keepAlive = setInterval(() => {}, 1 << 30), shutdown = () => { clearInterval(keepAlive); monitor.stop(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 1000).unref?.(); };
for (const s of ['SIGTERM', 'SIGINT']) process.once(s, shutdown);
setInterval(() => { if (!existsSync(join(HERE, 'sidecar.json'))) shutdown(); }, 5000).unref?.();
