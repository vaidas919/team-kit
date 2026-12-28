'use strict';

const POLL_MS = 4000;
const IMG_REF_RE = /\[image: (\/images\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:png|jpg))\]/g;
const MAX_IMAGE = 2 * 1024 * 1024;
const MAX_SHOWN_IMAGES = 4;
const IMAGE_TYPES = ['image/png', 'image/jpeg'];
const USAGE_MS = 30000;
const STATUS_MS = 10000;
const BOTTOM_SLACK = 40;
const INBOX = 'inbox';
const BOARD = 'board';
const PROPOSALS = 'proposals';
const TL_VIEW = 'teamlog';
const ALL = 'all';

let roster = Roster.Roster.fromJSON({ version: 1, roles: [
  { id: 'lead', name: 'lead', kind: 'lead', title: 'tech lead', colour: '#6a2890', colourDark: '#c99ae2', avatar: false, order: 10, active: true, usage: true },
  { id: 'builder', name: 'builder', kind: 'developer', title: 'developer', colour: '#8a6d1f', colourDark: '#e0b440', avatar: true, order: 30, active: true, usage: true } ] });
const DARK = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : { matches: false };

function paintRole(node, id) { const c = roster.colour(id, DARK.matches); if (c) node.style.setProperty('--role', c); }

let agents = [];
let messages = [];
let view = ALL;
let replyTo = null;
let wanted = viewFromHash();
let shownKey = '';
let timer = null;
let inFlight = false;
let again = null;
let stopped = false;
let ticker = null;
let sending = false;
let chatUser = 'owner';
let backlog = [];
let backlogKey = null;
let now = [];
let nowKey = null;
let settingNow = false;
let prio = { items: [], ts: null };
let draft = null;
let prioKey = null;
let savingPrio = false;
let prioTimer = null;
let prioError = null;
let prioRetries = 0;
const PRIO_SETTLE_MS = 5000;
const PRIO_MAX_RETRIES = 3;
let uploading = false;
let likes = {};
let liking = false;
let likedKey = null;
const LIKED_KINDS = ['thumb', 'heart', 'laugh'];
const LIKED_LINES = 10;
const REACTIONS = [['thumb', '\u{1F44D}', 'thumbs up'], ['heart', '\u2764\uFE0F', 'heart'], ['laugh', '\u{1F604}', 'laugh'], ['not', '\u270B', 'not this']];

const SHOW_LOCAL = false;
let local = [];
let voting = false;
const VOTES = ['good', 'bad', 'none'];
const MAX_PRIO_ITEMS = 20;
const MAX_PRIO_LEN = 200;

const $ = (id) => document.getElementById(id);

function label(a) { return roster.label(a); }

function tabName(a) { return roster.label(a); }

function tabOrder(list) { return [ALL, ...list, INBOX, PROPOSALS, BOARD]; }

function atList() {
  const at = agents.map((a) => `@${a}`);
  return at.length < 2 ? at.join('') : `${at.slice(0, -1).join(', ')} or ${at[at.length - 1]}`;
}
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const PERSONA_AVATARS = ['press'];
function avatar(from) {
  const role = roster.get(from);
  if ((role && role.avatar) || PERSONA_AVATARS.includes(from)) {
    const img = el('img', 'avatar');
    img.src = `/avatars/${from}.svg`;
    img.alt = '';
    img.width = 28; img.height = 28;
    return img;
  }
  const dot = el('span', 'avatar avatar-initial', role ? role.initial() : String(from || '?').charAt(0).toUpperCase());
  if (role) paintRole(dot, from);
  return dot;
}

const AS_RE = /^[a-z][a-z0-9-]{0,31}$/;
function personaOf(m) { return typeof m.as === 'string' && AS_RE.test(m.as) ? m.as : null; }

let statusHold = 0;
function status(msg) { $('status').textContent = msg; statusHold = Date.now() + 12000; }
function liveStatus(msg) { if (Date.now() >= statusHold) $('status').textContent = msg; }

const RELAY_ID_RE = /^lead\/[^/]+\.md$/;
const RELAY_HEAD_RE = /^([a-z][a-z0-9-]{0,31}) -> ([a-z][a-z0-9-]{0,31}):[ \t]*\r?\n/;
function relayOf(m) {
  if (!m || m.from !== 'lead' || typeof m.id !== 'string' || !RELAY_ID_RE.test(m.id) || typeof m.text !== 'string') return null;
  const h = RELAY_HEAD_RE.exec(m.text);
  if (h && agents.includes(h[1])) return { speaker: h[1], to: h[2], text: m.text.slice(h[0].length) };
  if (/^runner:\s/.test(m.text)) return { speaker: 'runner', to: null, text: m.text.replace(/^runner:\s*/, '') };
  return null;
}

let usageAt = 0;
let usageBusy = false;
let usageKey = null;
let lastUsage = null;
let agentStatus = null;
let statusAt = 0;
let statusBusy = false;
function statusOf(who) {
  const a = isObj(agentStatus) && Array.isArray(agentStatus.agents) ? agentStatus.agents.find((x) => isObj(x) && x.who === who) : null;
  return a && ['idle', 'working', 'paused', 'unknown'].includes(a.state) ? a : null;
}
function num(v) { return typeof v === 'number' && Number.isFinite(v) ? v : null; }
function usd(v) { return num(v) === null ? '$?' : `$${v.toFixed(2)}`; }
function count(v) { return num(v) === null ? '?' : String(Math.round(v)); }
function clock(t) {
  const d = new Date(t);
  return typeof t === 'string' && !Number.isNaN(d.getTime()) ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '?';
}
function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }

function renderLimits(u) {
  const b = $('limits'); if (!b) return;
  const l = isObj(u) && isObj(u.limits) ? u.limits : null;
  if (!l || num(l.five_hour) === null) { b.hidden = true; return; }
  const rs = num(l.five_hour_resets) !== null ? new Date(l.five_hour_resets * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
  b.textContent = `5h ${count(l.five_hour)}%` + (rs ? ` (reset ${rs})` : '') + (num(l.week) !== null ? ` · week ${count(l.week)}%` : '');
  b.className = num(l.five_hour) >= 70 ? 'hot' : '';
  b.title = `Max plan usage, reading at ${l.at || '?'}`;
  b.hidden = false;
}

function renderLocalUse(l) {
  const box = $('local-use'); if (!box) return;
  const ids = roster.usageIds();
  const m = isObj(l) && isObj(l.members) ? l.members : null;
  if (!m) { box.hidden = true; return; }
  const t = $('local-use-title');
  if (t) t.textContent = /^\d{4}-\d{2}-\d{2}$/.test(l.day) ? `Local model, ${l.day}` : 'Local model';
  const list = $('local-use-rows');
  list.replaceChildren();
  for (const name of ids) {
    const x = isObj(m[name]) ? m[name] : null;
    if (!x) continue;
    list.append(el('li', 'local-use-row', `${name}: ${count(x.runs)} runs, ${count(x.answers)} answers, ${count(x.lookups)} lookups`));
  }
  box.hidden = !list.children.length;
}
function renderUsage(u) {
  lastUsage = u === undefined ? null : u;
  const key = JSON.stringify([lastUsage, agentStatus]);
  if (key === usageKey) return;
  usageKey = key;
  renderLimits(u);
  const box = $('usage-box');
  if (!isObj(u)) { box.hidden = true; return; }
  const today = isObj(u.today) ? u.today : {};
  const hour = isObj(u.hour) ? u.hour : {};
  $('usage-sum').textContent = `Today ${usd(today.usd)} · ${count(today.runs)} runs · last hour ${usd(hour.usd)}`;
  const r = isObj(u.reading) && num(u.reading.pct) !== null ? u.reading : null;
  $('usage-reading').hidden = !r;
  $('usage-reading').textContent = r ? `your reading ${count(r.pct)}% at ${clock(r.at)}` +
    (num(r.estimate_pct) !== null ? `, est. now ~${count(r.estimate_pct)}%` : '') : '';
  const roles = isObj(u.roles) ? u.roles : {};
  const list = $('usage-roles');
  list.replaceChildren();
  for (const name of roster.usageIds()) {
    const x = isObj(roles[name]) ? roles[name] : null;
    if (!x) continue;
    const busy = (statusOf(name) || {}).state === 'working';
    const li = el('li', `usage-role${busy ? ' busy' : ''}`);
    li.append(el('span', 'usage-dot', busy ? '●' : ''),
      el('span', 'usage-line', `${name}: ${count(x.runs)} runs, ${usd(x.usd)}`));
    if (busy) li.title = `${name} is working now`;
    list.append(li);
  }
  renderLocalUse(u.local_use);
  $('usage-meta').textContent = `API-equivalent $, not a bill · updated ${clock(u.updated)}` +
    (typeof u.note === 'string' && u.note.trim() ? ` · ${u.note.trim().slice(0, 200)}` : '');
  box.hidden = false;
}

let queueAt = 0;
let queueBusy = false;
let queueKey = null;
const QUEUE_LINES = 40;
const QUEUE_TEXT = 200;
const QUEUE_SKIP = ['updated', 'note'];
const ISO_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d/;
function qLabel(k) { return String(k).replace(/[_-]+/g, ' ').trim().slice(0, 40); }
function qText(v, depth) {
  if (v === null || v === undefined) return '-';
  if (typeof v === 'string') return ISO_RE.test(v) ? clock(v) : v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.length ? v.slice(0, 3).map((x) => qText(x, depth + 1)).join('; ') + (v.length > 3 ? ` (+${v.length - 3})` : '') : 'none';
  if (depth >= 2) return '…';
  const parts = Object.entries(v).slice(0, 8).map(([k, x]) => `${qLabel(k)} ${qText(x, depth + 1)}`);
  return parts.length ? parts.join(', ') : '-';
}
function queueLines(q) {
  const out = [];
  for (const [k, v] of Object.entries(q)) {
    if (QUEUE_SKIP.includes(k)) continue;
    const label = qLabel(k);
    const items = Array.isArray(v) ? v : isObj(v) && Object.values(v).some(isObj) ? Object.entries(v) : null;
    if (!items) { out.push(['queue-line', `${label}: ${qText(v, 0)}`]); continue; }
    out.push(['queue-head', Array.isArray(v) ? `${label} (${v.length})` : label]);
    if (Array.isArray(v) && !v.length) { out.push(['queue-sub', 'none']); continue; }
    for (const it of items.slice(0, 8)) {
      out.push(['queue-sub', Array.isArray(v) ? qText(it, 1) : `${qLabel(it[0])}: ${qText(it[1], 1)}`]);
    }
    if (items.length > 8) out.push(['queue-sub', `… ${items.length - 8} more`]);
  }
  return out;
}
function renderQueue(q) {
  const key = JSON.stringify(q === undefined ? null : q);
  if (key === queueKey) return;
  queueKey = key;
  const box = $('queue-box');
  if (!isObj(q)) { box.hidden = true; return; }
  const list = $('queue');
  list.replaceChildren();
  const lines = queueLines(q);
  for (const [cls, text] of lines.slice(0, QUEUE_LINES)) {
    const t = text.length > QUEUE_TEXT ? `${text.slice(0, QUEUE_TEXT - 1)}…` : text;
    const li = el('li', cls, t);
    if (t !== text) li.title = text.slice(0, 2000);
    list.append(li);
  }
  if (lines.length > QUEUE_LINES) list.append(el('li', 'queue-sub', `… ${lines.length - QUEUE_LINES} more lines`));
  $('queue-meta').textContent = `runner facts · updated ${clock(q.updated)}` +
    (typeof q.note === 'string' && q.note.trim() ? ` · ${q.note.trim().slice(0, 200)}` : '');
  box.hidden = false;
}
async function loadQueue() {
  if (!$('queue-box') || queueBusy || (queueAt && Date.now() - queueAt < USAGE_MS)) return;
  queueBusy = true;
  queueAt = Date.now();
  try { renderQueue(await api('/api/queue')); } catch { renderQueue(null); } finally { queueBusy = false; }
}

async function loadStatus() {
  if (statusBusy || (statusAt && Date.now() - statusAt < STATUS_MS)) return;
  statusBusy = true;
  statusAt = Date.now();
  try { agentStatus = await api('/api/status'); } catch { agentStatus = null; } finally { statusBusy = false; }
  if (nowShownKey() !== nowKey) renderNow();
  if ($('usage-box')) renderUsage(lastUsage);
  updateWorking();
}

async function loadUsage() {
  if (!$('usage-box') || usageBusy || (usageAt && Date.now() - usageAt < USAGE_MS)) return;
  usageBusy = true;
  usageAt = Date.now();
  try { renderUsage(await api('/api/usage')); } catch { renderUsage(null); } finally { usageBusy = false; }
}

const API_READ_MS = 15000;
async function api(path, body, extra = {}) {
  const isRead = body === undefined;
  const opts = isRead ? { ...extra, signal: AbortSignal.timeout(API_READ_MS) } : { ...extra,
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  };
  let r;
  try { r = await fetch(path, { credentials: 'same-origin', ...opts }); }
  catch (e) { if (isRead && e && (e.name === 'TimeoutError' || e.name === 'AbortError')) throw new Error(`no answer within ${API_READ_MS / 1000} s`); throw e; }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || `HTTP ${r.status}`), { status: r.status });
  return data;
}

function threadAgent(m) { return agents.includes(m.from) ? m.from : m.to; }
function inView(m) { return view === ALL || threadAgent(m) === view; }

function firstOfGroup(m) { return messages.find((x) => x.group === m.group) || m; }
function shownHere(m) { return view !== TL_VIEW && inView(m) && (view !== 'lead' || !window.TeamLog || window.TeamLog.threadKeeps(m)) && !(view === ALL && m.group && firstOfGroup(m) !== m); }

function toLabel(m) {
  if (!m.group) return m.to;
  const got = messages.filter((x) => x.group === m.group).map((x) => x.to);
  return got.length && got.length < agents.length ? `${ALL} (${got.join(', ')})` : ALL;
}
function viewFromHash() {
  let h = '';
  try { h = decodeURIComponent(String(window.location && window.location.hash || '').replace(/^#/, '')); } catch {   }
  return /^[a-z][a-z0-9-]{0,31}$/.test(h) ? h : ALL;
}
function setView(v) {
  view = v; wanted = v;
  try { window.history.replaceState(null, '', v === ALL ? window.location.pathname : `#${v}`); } catch {   }
  render(true);
}
function timeOf(m) { return new Date(m.ts).toLocaleString(); }

function mentioned(text) {
  const m = /^\s*@([A-Za-z0-9_-]+)/.exec(text);
  const a = m && roster.idOf(m[1]);
  return a && agents.includes(a) ? a : null;
}

function teamRecipients(text, agents) {
  const s = typeof text === 'string' ? text : '';
  if (/^\s*\[priorities from owner\]/i.test(s)) return agents.slice();
  const named = new Set();
  const re = /(^|[^A-Za-z0-9_.@-])@([A-Za-z][A-Za-z0-9-]*)(?![A-Za-z0-9_-])/g;
  let m;
  while ((m = re.exec(s))) {
    const n = roster.idOf(m[2]);
    if (n === 'all') return agents.slice();
    if (agents.includes(n)) named.add(n);
  }
  if (agents.includes('lead')) named.add('lead');
  const out = agents.filter((a) => named.has(a));
  return out.length ? out : agents.slice();
}

function goesTo(t, text) {
  if (!t) return '';
  if (t !== ALL) return `goes to: ${t} only`;
  const r = teamRecipients(text, agents);
  if (r.length === agents.length && agents.length > 1) return `goes to: everyone (${r.join(', ')})`;
  return r.length === 1 ? `goes to: ${r[0]} only` : `goes to: ${r.join(', ')}`;
}
function target() {
  if (!agents.length) return null;

  if (view === ALL) return replyTo || ALL;
  return mentioned($('text').value) || view;
}
function updateSend() {
  const t = target();
  const b = $('send');
  const team = t === ALL ? teamRecipients($('text').value, agents) : null;
  b.textContent = team ? (team.length === agents.length && agents.length > 1 ? 'Send to all' : `Send to ${team.join(' + ')}`) : t ? `Send to ${t}` : 'Send';
  b.disabled = false;
  if ($('goes-to')) $('goes-to').textContent = goesTo(t, $('text').value);
}

function dataKey() {
  const last = messages[messages.length - 1];
  return `${agents.join(',')}|${view}|${messages.length}|${last ? last.id : ''}|${localKey()}|${JSON.stringify(likes)}`;
}

function localKey() { return local.map((l) => `${l.re}:${l.pending ? 'p' : l.id}${l.myVote ? JSON.stringify(l.myVote) : ''}`).join(','); }
function localFor(m) {
  const re = m.group || m.id;
  return local.find((l) => l.re === re && !l.pending) || local.find((l) => l.re === re) || null;
}
function localBox(l) {
  const box = el('div', l.error ? 'local local-error' : 'local');
  const model = typeof l.model === 'string' ? l.model : 'local model';
  const secs = num(l.ms) === null ? '' : ` · ${(l.ms / 1000).toFixed(1)} s`;
  if (l.pending) {
    box.append(el('div', 'local-head', `local · ${model} · thinking…`));
    return box;
  }
  box.append(el('div', 'local-head', `local · ${model} · not reviewed, may be wrong${secs}`));
  box.append(el('pre', 'local-text', typeof l.text === 'string' && !l.error ? l.text : String(l.error || 'no answer')));
  const src = Array.isArray(l.sources) ? l.sources.filter((s) => s && typeof s.file === 'string').slice(0, 8) : [];

  const part = (x) => (typeof x === 'string' && x ? `, ${x}` : '');
  const cite = (s) => `${s.file}:${s.lines}${part(s.date)}${typeof s.commit === 'string' && s.commit ? `, commit ${s.commit}` : ''}`;
  if (src.length) box.append(el('div', 'local-src', `from: ${src.map((s, i) => `[${i + 1}] ${cite(s)}`).join('  ')}`));
  return box;
}
function pageHeight() { return document.documentElement.scrollHeight; }
function atBottom() { return window.innerHeight + window.scrollY >= pageHeight() - BOTTOM_SLACK; }

function numberOf(m) { const id = (m.group ? firstOfGroup(m) : m).id; return messages.findIndex((x) => x.id === id) + 1; }
function reply(m) {
  replyTo = m.group ? ALL : threadAgent(m);
  const first = m.text.split('\n').find((l) => l.trim() && !l.startsWith('>')) || '';
  const snippet = first.length > 140 ? `${first.slice(0, 140)}…` : first;
  const box = $('text');
  box.value = `> #${numberOf(m)} ${m.from}, ${timeOf(m)}: ${snippet}\n${box.value.replace(/^> .*\n/, '')}`;
  box.focus();
  updateSend();
}

function elapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
  return `${Math.floor(s / 3600)} h ${String(Math.floor(s / 60) % 60).padStart(2, '0')} min`;
}

function waitingOn() {
  const last = messages[messages.length - 1];
  return last && last.from === 'owner' ? last : null;
}

function updateWorking() {
  const w = $('working');
  const m = waitingOn();
  const waiting = m && (m.group || inView(m));
  if (!waiting && ticker !== null) { clearInterval(ticker); ticker = null; }
  if (!waiting) { w.hidden = true; w.textContent = ''; return; }
  w.hidden = false;
  w.textContent = `working · ${elapsed(Date.now() - Date.parse(m.ts))} (waiting for ${toLabel(m)})`;
  if (ticker === null) ticker = setInterval(updateWorking, 1000);
}

let renderWaits = false;
function render(stick) {

  try {
    const sel = window.getSelection && window.getSelection(), list0 = $('messages');
    if (!stick && window.ChatCopy && list0 && !list0.hidden && window.ChatCopy.selectionIn(sel, list0)) { renderWaits = true; return; }
  } catch (e) {   }
  renderWaits = false;
  const y = window.scrollY;
  const toBottom = stick || atBottom();
  const tabs = $('tabs');
  tabs.replaceChildren();
  const row2 = el('div', 'tabrow2'); row2.style.cssText = 'display:flex;flex-wrap:wrap;gap:.25rem;flex:0 0 100%';
  const row1 = el('div', 'tabrow1'); tabs.append(row1);
  let row = row1;
  for (const v of tabOrder(agents)) {
    if (v === INBOX) { tabs.append(row2); row = row2; }
    const b = el('button', v === view ? 'tab active' : 'tab', v === ALL ? 'All' : v === INBOX ? inboxTabLabel() : v === PROPOSALS ? proposalsTabLabel() : v === BOARD ? 'Board' : tabName(v));
    b.type = 'button';
    b.addEventListener('click', () => setView(v));
    b.dataset.view = v;
    row.append(b);
  }
  {
    const b = el('button', view === TL_VIEW ? 'tab active' : 'tab', 'Team log');
    b.type = 'button'; b.dataset.view = TL_VIEW;
    b.addEventListener('click', () => setView(TL_VIEW));
    row2.append(b);
    if (window.TeamLog) window.TeamLog.show(view === TL_VIEW);
  }
  document.body.classList.toggle('view-inbox', view === INBOX);
  document.body.classList.toggle('view-proposals', view === PROPOSALS);
  document.body.classList.toggle('view-board', view === BOARD);
  $('messages').hidden = view === TL_VIEW;
  document.body.classList.toggle('in-teamlog', view === TL_VIEW);
  if (view === BOARD) { renderBoard(); shownKey = dataKey(); window.scrollTo(0, 0); return; }
  if (view === PROPOSALS) { renderProposals(proposalsData); shownKey = dataKey(); window.scrollTo(0, 0); return; }
  if (view === INBOX) { renderInbox(inboxData); shownKey = dataKey(); window.scrollTo(0, 0); return; }
  const list = $('messages');
  list.replaceChildren();
  let run = null;
  const closeRun = () => { if (run) { foldRunFinish(run); run = null; } };
  messages.forEach((m) => {
    if (!shownHere(m)) return;
    let folded = false;
    try { folded = !!(window.ChatFold && window.ChatFold.emptyMsg(m, relayOf(m))); } catch (e) { folded = false; }
    if (!folded) closeRun();

    const as = personaOf(m);
    const rl = relayOf(m);
    const li = el('li', m.from === 'owner' ? 'msg mine' : `msg theirs from-${m.from}${as ? ` as-${as}` : ''}${rl ? ` relay relay-${rl.speaker}` : ''}`);
    paintRole(li, as || m.from);
    li.append(el('div', 'meta', `#${numberOf(m)} · ${as ? `${as} via ` : ''}${m.from} -> ${toLabel(m)} · ${timeOf(m)}`));

    const who = el('div', 'who');
    who.append(avatar(rl ? rl.speaker : as || m.from));
    if (rl) who.append(el('span', 'who-name', rl.to ? `${label(rl.speaker)} -> ${label(rl.to)} (relayed by runner)` : 'runner'));
    else if (m.from !== 'owner') who.append(el('span', 'who-name', as ? `${as} (via ${label(m.from)})` : label(m.from)));
    li.append(who);
    li.append(window.ChatCopy ? window.ChatCopy.body(rl ? rl.text : m.text, el) : el('pre', 'text', rl ? rl.text : m.text));
    const pics = imageRefs(m.text);
    if (pics.length) li.append(imagesBox(pics));
    const lo = SHOW_LOCAL && m.from === 'owner' ? localFor(m) : null;
    if (lo) li.append(localBox(lo));
    if (lo && votable(lo)) li.append(voteBox(lo));
    const r = el('button', 'act', 'Reply');
    r.type = 'button';
    r.addEventListener('click', () => reply(m));
    li.append(r);
    for (const other of m.group ? [] : agents.filter((a) => a !== threadAgent(m))) {
      const f = el('button', 'act', `Forward to ${other}`);
      f.type = 'button';
      f.addEventListener('click', () => forward(m.id, other));
      li.append(f);
    }
    li.append(reactBox(m));
    if (folded) {
      if (!run) { run = { first: m.id, lis: [], who: [], head: el('li', 'fold'), btn: el('button', 'fold-btn') }; run.btn.type = 'button'; run.head.append(run.btn); list.append(run.head); }
      const nm = as ? as : label(m.from);
      if (!run.who.includes(nm)) run.who.push(nm);
      run.lis.push(li);
    }
    list.append(li);
  });
  closeRun();
  $('text').placeholder = view === ALL ? `Message to all (${agents.join(', ')}). For one person, start with ${atList()}` : `Message ${label(view)}`;
  updateSend();
  updateWorking();
  shownKey = dataKey();
  window.scrollTo(0, toBottom ? pageHeight() : y);
}

function foldRunFinish(run) {
  const open = () => !!(window.ChatFold && window.ChatFold.open.has(run.first));
  const paint = () => {
    const o = open(), n = run.lis.length;
    run.btn.textContent = `${o ? '▾' : '▸'} ${n} short note${n === 1 ? '' : 's'} from ${run.who.join(', ')}`;
    run.btn.setAttribute('aria-expanded', o ? 'true' : 'false');
    run.lis.forEach((x) => { x.hidden = !o; });
  };
  run.btn.addEventListener('click', () => {
    const set = window.ChatFold.open;
    if (set.has(run.first)) set.delete(run.first); else set.add(run.first);
    paint();
  });
  paint();
}

function votable(l) { return !l.pending && !l.error && typeof l.id === 'string' && typeof l.text === 'string'; }
function myVoteOf(l) {
  const v = l.myVote && typeof l.myVote === 'object' ? l.myVote : {};
  const b = v.better && typeof v.better === 'object' ? v.better : null;
  const better = b && typeof b.file === 'string' && typeof b.lines === 'string' ? `${b.file}:${b.lines}` : b && typeof b.text === 'string' ? b.text : '';
  return { vote: VOTES.includes(v.vote) ? v.vote : 'none', better };
}
function voteBox(l) {
  const box = el('div', 'vote-row');
  const cur = myVoteOf(l);
  for (const v of ['good', 'bad']) {
    const b = el('button', cur.vote === v ? 'act vote on' : 'act vote', v);
    b.type = 'button';
    b.title = cur.vote === v ? `your vote: ${v} (click to undo)` : `vote ${v}: stored only, wakes nobody, changes nothing yet`;
    b.addEventListener('click', () => vote(l, cur.vote === v ? 'none' : v, cur.better));
    box.append(b);
  }
  const bp = el('button', cur.better ? 'act vote on' : 'act vote', 'better passage…');
  bp.type = 'button';
  bp.title = cur.better ? `your better passage: ${cur.better} (click to change or remove)` : 'name a better passage (file:lines) or paste a short text';
  bp.addEventListener('click', () => {
    const a = prompt('A better passage for this question: file:lines, or a short pasted text (up to 500 characters). Empty = remove.', cur.better);
    if (a === null) return;
    vote(l, cur.vote, a);
  });
  box.append(bp);
  return box;
}
async function vote(l, v, better) {
  if (voting) return;
  voting = true;
  try {
    await api('/api/vote', better ? { answer: l.id, vote: v, better } : { answer: l.id, vote: v });
    await load();
  } catch (e) { status(`vote not saved: ${e.message}`); }
  finally { voting = false; }
}

function likesOf(m, kind) {
  const id = (m.group ? firstOfGroup(m) : m).id;
  const byKind = Object.prototype.hasOwnProperty.call(likes, id) ? likes[id] : null;
  const who = byKind && Object.prototype.hasOwnProperty.call(byKind, kind) ? byKind[kind] : null;
  return Array.isArray(who) ? who.filter((w) => typeof w === 'string') : [];
}
function reactBox(m) {
  const box = el('span', 'reactions');
  for (const [kind, sign, name] of REACTIONS) {
    const who = likesOf(m, kind);
    const mine = who.includes('owner');
    const b = el('button', mine ? 'act react on' : 'act react', who.length ? `${sign} ${who.length}` : sign);
    b.type = 'button';
    b.title = who.length ? `${name}: ${who.join(', ')}${mine ? ' (click to undo)' : ''}` : name;
    b.addEventListener('click', () => react(m, kind, !mine));
    box.append(b);
  }
  return box;
}
async function react(m, kind, on) {
  if (liking) return;
  liking = true;
  try {
    await api('/api/like', { id: (m.group ? firstOfGroup(m) : m).id, kind, on });
    await load();
  } catch (e) { status(`reaction not saved: ${e.message}`); }
  finally { liking = false; }
}

function speakerOf(m) { const rl = relayOf(m); return rl ? rl.speaker : personaOf(m) || m.from; }
function likedRows() {
  const rows = [];
  messages.forEach((m, i) => {
    if (m.group && firstOfGroup(m) !== m) return;
    const kinds = REACTIONS.map((r) => r[0]).filter((k) => likesOf(m, k).length);
    if (kinds.length) rows.push({ n: i + 1, m, who: speakerOf(m), kinds });
  });
  return rows.reverse();
}
function renderLiked() {
  const box = $('liked-box');
  if (!box) return;
  const rows = likedRows();
  const key = JSON.stringify(rows.map((r) => [r.n, r.who, r.kinds]));
  if (key === likedKey) return;
  likedKey = key;
  const liked = rows.filter((r) => r.kinds.some((k) => LIKED_KINDS.includes(k)));
  if (!rows.length) { box.hidden = true; return; }
  const counts = (pick) => {
    const c = {};
    for (const r of rows) if (r.who !== 'owner' && pick(r)) c[r.who] = (c[r.who] || 0) + 1;
    return Object.entries(c).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([w, n]) => `${label(w)} ${n}`).join(' · ');
  };
  const pos = counts((r) => r.kinds.some((k) => LIKED_KINDS.includes(k)));
  const not = counts((r) => r.kinds.includes('not'));
  $('liked-title').textContent = `Liked (${liked.length})`;
  $('liked-karma').textContent = (pos || 'no agent message liked yet') + (not ? ` · not this: ${not}` : '');
  const list = $('liked');
  list.replaceChildren();
  const signs = Object.fromEntries(REACTIONS.map((r) => [r[0], r[1]]));
  for (const r of liked.slice(0, LIKED_LINES)) {
    const rl = relayOf(r.m);
    const one = String(rl ? rl.text : r.m.text).replace(/\s+/g, ' ').trim();
    const t = `#${r.n} ${label(r.who)}: ${one.length > 80 ? `${one.slice(0, 79)}…` : one}`;
    const li = el('li', 'liked-line', `${r.kinds.map((k) => signs[k]).join('')} ${t}`);
    li.title = `${r.kinds.join(', ')} · ${timeOf(r.m)}`;
    list.append(li);
  }
  if (liked.length > LIKED_LINES) list.append(el('li', 'liked-line meta', `… ${liked.length - LIKED_LINES} more (GET /api/liked?format=text)`));
  $('liked-meta').textContent = 'what you liked; read-only, never acts on agents';
  box.hidden = false;
}

function renderBacklog() {
  const list = $('backlog');
  if (!list) return;
  backlogKey = backlog.map((b) => b.id).join('|');
  const title = $('backlog-title');
  if (title) title.textContent = `Waiting on you (${backlog.length})`;
  list.replaceChildren();
  if (!backlog.length) { list.append(el('li', 'bl-empty', 'Nothing waiting on you.')); return; }
  for (const b of backlog) {
    const li = el('li', 'bl-item');
    li.append(el('div', 'bl-need', b.need));
    li.append(el('div', 'meta', `${label(b.from)} · since ${timeOf(b)}`));
    li.append(el('div', 'bl-default', `If no answer: ${b.default}`));
    const ans = el('button', 'act', 'Answer');
    ans.type = 'button';
    ans.addEventListener('click', () => closeItem(b, true));
    const done = el('button', 'act', 'Done');
    done.type = 'button';
    done.addEventListener('click', () => closeItem(b, false));
    li.append(ans, done);
    list.append(li);
  }
}
async function closeItem(b, withAnswer) {
  let answer = '';
  if (withAnswer) {
    const a = prompt(`Answer for ${b.from}:\n${b.need}`);
    if (a === null || !a.trim()) return;
    answer = a;
  } else if (!confirm(`Mark as done (no answer is sent)?\n${b.need}`)) return;
  try {
    await api('/api/backlog/close', { id: b.id, answer });
    status(withAnswer ? `answered ${b.from}` : 'marked done');
    await load(true);
  } catch (e) { status(`not closed: ${e.message}`); }
}

function nowShownKey() { return JSON.stringify([now, agentStatus]); }
function renderNow() {
  const list = $('now');
  if (!list) return;
  nowKey = nowShownKey();
  list.replaceChildren();
  for (const n of now) {
    const li = el('li', `now-item now-${n.who}`);
    paintRole(li, n.who);
    li.append(el('div', 'now-who', label(n.who)));
    if (agents.includes(n.who)) {
      const s = statusOf(n.who);
      const state = s ? s.state : 'unknown';
      const line = el('div', `now-state now-${state}`, s && s.updated ? `${state} · updated ${clock(s.updated)}` : `${state} · no runner status`);
      line.title = s && typeof s.detail === 'string' ? s.detail : 'no status from the runner';
      li.append(line);
      if (n.task) li.append(el('div', 'now-task now-note', `last note: ${n.task}`));
      if (n.task && n.ts) li.append(el('div', 'meta', `note set ${timeOf(n)}`));
    } else {
      li.append(el('div', n.task ? 'now-task' : 'now-task now-none', n.task || '—'));
      if (n.ts) li.append(el('div', 'meta', `since ${timeOf(n)}`));
    }
    list.append(li);
  }
}

function prioShownKey() { return JSON.stringify([prio, draft]); }
function renderPrio() {
  const list = $('prio');
  if (!list) return;
  prioKey = prioShownKey();
  const items = draft || prio.items;
  list.replaceChildren();
  items.forEach((t, i) => {
    const li = el('li', 'prio-item');
    li.append(el('div', 'prio-text', t));
    const acts = [['Up', () => movePrio(i, i - 1), i === 0], ['Down', () => movePrio(i, i + 1), i === items.length - 1],
      ['Top', () => movePrio(i, 0), i === 0], ['Edit', () => editPrio(i), false], ['Done', () => donePrio(i), false]];
    for (const [name, fn, off] of acts) {
      const b = el('button', 'act', name);
      b.type = 'button';
      b.disabled = off;
      b.addEventListener('click', fn);
      li.append(b);
    }
    list.append(li);
  });
  $('prio-meta').textContent = prioMeta(items);
  $('prio-meta').className = prioError ? 'meta prio-failed' : 'meta';
  $('prio-cancel').hidden = !draft || savingPrio;
}

function prioMeta(items) {
  if (prioError) return `NOT SAVED: ${prioError.msg}. Your changes are kept on this page; ` +
    (prioError.retry ? `trying again in ${PRIO_SETTLE_MS / 1000} s.` : 'change the list again or press Undo.');
  if (draft && prioTimer !== null) return `saving in ${PRIO_SETTLE_MS / 1000} s…`;
  if (savingPrio) return 'saving…';
  return items.length ? `set ${timeOf(prio)}` : 'Nothing yet. "Add" puts a line at the bottom.';
}

function schedulePrio() {
  if (prioTimer !== null) clearTimeout(prioTimer);
  prioTimer = setTimeout(() => { prioTimer = null; savePrio(); }, PRIO_SETTLE_MS);
}
function prioChanged() { prioError = null; prioRetries = 0; schedulePrio(); renderPrio(); }
function startDraft() { if (!draft) draft = prio.items.slice(); return draft; }
function movePrio(from, to) {
  const d = startDraft();
  if (to < 0 || to >= d.length || to === from) return;
  const [t] = d.splice(from, 1);
  d.splice(to, 0, t);
  prioChanged();
}
function oneLine(q, dflt) {
  const a = prompt(`${q} (one line, up to ${MAX_PRIO_LEN} characters)`, dflt);
  if (a === null || !a.trim()) return null;
  const t = a.replace(/\s+/g, ' ').trim();
  if (t.length > MAX_PRIO_LEN) { status(`not added: longer than ${MAX_PRIO_LEN} characters`); return null; }
  return t;
}
function addPrio() {
  if ((draft || prio.items).length >= MAX_PRIO_ITEMS) { status(`the list is full (${MAX_PRIO_ITEMS} lines); mark one Done first`); return; }
  const t = oneLine('New priority, added at the bottom', '');
  if (t === null) return;
  startDraft().push(t);
  prioChanged();
}
function editPrio(i) {
  const d = draft || prio.items;
  const t = oneLine(`Priority ${i + 1}`, d[i]);
  if (t === null) return;
  startDraft()[i] = t;
  prioChanged();
}
function donePrio(i) {
  startDraft().splice(i, 1);
  prioChanged();
}
async function savePrio(keepalive = false) {
  if (!draft) return;
  if (savingPrio) { schedulePrio(); return; }
  if (prioTimer !== null) { clearTimeout(prioTimer); prioTimer = null; }
  savingPrio = true;
  const sent = draft.slice();
  renderPrio();
  let ok = false;
  try {
    const d = await api('/api/priorities', { items: sent }, keepalive ? { keepalive: true } : {});
    prio = d.priorities;

    if (JSON.stringify(draft) === JSON.stringify(sent)) draft = null;
    prioError = null; prioRetries = 0; ok = true;
    status('priorities saved and sent to the team');
  } catch (e) {

    const retry = (!e.status || e.status >= 500) && prioRetries < PRIO_MAX_RETRIES;
    prioError = { msg: e.message, retry };
    status(`priorities not saved: ${e.message}`);
    if (retry) { prioRetries++; schedulePrio(); }
  } finally { savingPrio = false; renderPrio(); }
  if (ok && !keepalive) await load();
}

function cancelPrio() {
  if (prioTimer !== null) { clearTimeout(prioTimer); prioTimer = null; }
  draft = null; prioError = null; prioRetries = 0;
  renderPrio(); status('changes to the priorities dropped');
}

function flushPrio() { if (draft && prioTimer !== null && !savingPrio) savePrio(true); }

async function setMine(clear) {
  if (settingNow) return;
  let task = '';
  if (clear) {
    if (!confirm('Clear your Now line?')) return;
  } else {
    const mine = now.find((n) => n.who === 'owner');
    const a = prompt('What are you working on? (one line, up to 200 characters)', (mine && mine.task) || '');
    if (a === null || !a.trim()) return;
    task = a;
  }
  settingNow = true;
  try {
    await api('/api/now', clear ? { clear: true } : { task });
    status(clear ? 'your Now line is cleared' : 'your Now line is set');
    await load();
  } catch (e) { status(`Now line not changed: ${e.message}`); } finally { settingNow = false; }
}

function cancelPoll() {
  if (timer !== null) { clearTimeout(timer); timer = null; }
}
function schedule() {
  cancelPoll();
  if (!stopped && document.visibilityState === 'visible') timer = setTimeout(() => load(), POLL_MS);
}

function byStamp(list) {
  if (!Array.isArray(list)) return list;
  let carry = -Infinity;
  const keyed = list.map((m, i) => {
    const t = m && m.ts ? Date.parse(m.ts) : NaN;
    if (!isNaN(t)) carry = t;
    return { m, i, t: carry };
  });
  keyed.sort((a, b) => a.t - b.t || a.i - b.i);
  return keyed.map((k) => k.m);
}
async function load(stick = false) {
  if (inFlight) { again = { stick: stick || (again ? again.stick : false) }; return; }
  inFlight = true;
  cancelPoll();
  try {
    const d = await api('/api/messages');
    agents = d.agents;
    chatUser = typeof d.user === 'string' ? d.user : chatUser;
    if (d.roster) { try { roster = Roster.Roster.fromJSON(d.roster); } catch (e) {   } }
    messages = byStamp(d.messages);
    likes = d.likes && typeof d.likes === 'object' && !Array.isArray(d.likes) ? d.likes : {};
    local = Array.isArray(d.local) ? d.local.filter((l) => l && typeof l.re === 'string') : [];
    backlog = Array.isArray(d.backlog) ? d.backlog : [];
    if (backlog.map((b) => b.id).join('|') !== backlogKey) renderBacklog();
    now = Array.isArray(d.now) ? d.now : [];
    if (nowShownKey() !== nowKey) renderNow();
    if (d.priorities && Array.isArray(d.priorities.items)) prio = d.priorities;
    if (prioShownKey() !== prioKey) renderPrio();
    view = wanted === ALL || wanted === INBOX || wanted === PROPOSALS || wanted === BOARD || wanted === TL_VIEW || agents.includes(wanted) ? wanted : ALL;
    if (stick || dataKey() !== shownKey) render(stick);
    renderLiked();
    renderApprovals();
    updateWorking();
    $('refresh').hidden = true;
    liveStatus(`live · updated ${new Date().toLocaleTimeString()}`);
    loadUsage();
    loadQueue();
    loadStatus();
    loadInbox();
    loadProposals();
    if (window.TeamLog) window.TeamLog.tick();
  } catch (e) {
    if (e.status === 401 || e.status === 429) {
      stopped = true;
      $('refresh').hidden = false;
      status(`error: ${e.message}. Not updating; press Reconnect or reload the page.`);
    } else {
      status(`error: ${e.message} (retrying)`);
    }
  } finally {
    inFlight = false;
    if (again) { const a = again; again = null; load(a.stick); } else schedule();
  }
}

const INBOX_MS = 30000;
let inboxData = null, inboxAt = 0, inboxBusy = false, inboxKey = null;
const inboxSt = { goodAt: 0, stale: false, suspects: 0 };

let vin = null, vinMarked = 0, vinMarking = false;

const INBOX_FOR_V = /^\s*for owner\s*:/i;
const INBOX_KEY = /\?|\b(approv\w*|yes\s*(\/|or)\s*no|decide|decision|confirm)\b/i;
const inboxKeyItems = (s) => (s && Array.isArray(s.items) ? s.items.filter((it) => it && INBOX_KEY.test(String(it.title)) || it && INBOX_FOR_V.test(String(it.title))) : []);
const inboxOrdered = (items) => items.filter((it) => INBOX_FOR_V.test(String(it.title))).concat(items.filter((it) => !INBOX_FOR_V.test(String(it.title))));
function inboxCount() { return inboxData && Array.isArray(inboxData.sections) ? inboxData.sections.reduce((n, s) => n + inboxKeyItems(s).length, 0) : null; }
function inboxTabLabel() { const n = inboxCount(), u = vin && vin.unread > 0 ? vin.unread : 0; return n || u ? `Inbox (${[n ? n : null, u ? `${u} new` : null].filter(Boolean).join(' · ')})` : 'Inbox'; }
async function loadInbox() {
  if (inboxBusy || (inboxAt && Date.now() - inboxAt < INBOX_MS)) return;
  inboxBusy = true; inboxAt = Date.now();
  let fresh = null, v = null;
  try { [fresh, v] = await Promise.all([api('/api/inbox').catch(() => null), api('/api/owner-inbox').catch((e) => ({ error: String((e && e.message) || 'unreachable').slice(0, 80) }))]); } finally { inboxBusy = false; }
  inboxData = settleList(inboxSt, inboxData, fresh, !!fresh && Array.isArray(fresh.sections), false);
  if (v && Array.isArray(v.entries)) vin = v; else if (!vin) vin = { error: (v && v.error) || 'unavailable', entries: [], unread: 0, maxSeq: 0 };
  const k = JSON.stringify(inboxData) + inboxSt.stale + JSON.stringify(vin);
  if (k === inboxKey) return;
  inboxKey = k;
  render(false);
}

async function markVinRead() {
  if (view !== INBOX || !vin || !vin.maxSeq || vin.unread <= 0 || vinMarking || vinMarked >= vin.maxSeq) return;
  vinMarking = true; const upTo = vin.maxSeq;
  try {
    const r = await fetch('/api/owner-inbox/read', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ upTo }) });
    const k = await r.json();
    if (r.ok) { vinMarked = upTo; vin = Object.assign({}, vin, { unread: k.unread }); inboxKey = null; setTimeout(() => { inboxAt = 0; loadInbox(); }, 0); }
  } catch {   } finally { vinMarking = false; }
}

function vinReply(li, e) {
  const who = agents.includes(e.from) ? e.from : 'lead', id = flatLine(e.id, 60) || flatLine(e.seq, 60);
  const body = flatLine(String(e.text || '').replace(/^\s*for owner\s*:\s*/i, ''), REPLY_QUOTE), head = `re ${id}: ${who === e.from ? '' : '@' + flatLine(e.from, 30) + ' '}${body}\n> `;
  replyBox(li, 'vin:' + id, { openLabel: 'Reply', openCls: 'reply-open', label: `Reply to ${flatLine(e.from, 30) || who}`, tag: 'textarea', maxlen: REPLY_MAX, to: who, keys: true,
    clean: (raw) => String(raw == null ? '' : raw).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim().slice(0, REPLY_MAX),
    build: (a) => head + a.slice(0, Math.max(1, MAX_TEXT - head.length)), emptyNote: 'write an answer first', sentLabel: () => `to ${who}` });
}

function vinAnswers(entries, msgs) {
  const out = new Map();
  if (!Array.isArray(entries) || !Array.isArray(msgs)) return out;
  const t = (x) => { const v = Date.parse(x && x.ts); return Number.isNaN(v) ? 0 : v; };
  const mine = msgs.filter((m) => m && m.from === 'owner' && typeof m.text === 'string').sort((x, y) => t(x) - t(y));
  const es = entries.filter((e) => e && e.id != null).slice().sort((x, y) => t(x) - t(y));
  const used = new Set();
  const reOf = (x) => { const k = /^\s*re\s+([^\s:]+)\s*(?::|\s|$)/i.exec(x.text); return k ? k[1].toLowerCase() : null; };
  for (const e of es) {
    const id = String(e.id), m = mine.find((x) => !used.has(x) && x.to === e.from && reOf(x) === id.toLowerCase());
    if (m) { out.set(id, m); used.add(m); }
  }
  es.forEach((e, i) => {
    const id = String(e.id); if (out.has(id)) return;
    const next = es.slice(i + 1).find((x) => x.from === e.from), end = next ? t(next) : Infinity;
    const m = mine.find((x) => !used.has(x) && x.to === e.from && t(x) > t(e) && t(x) < end && reOf(x) === null);
    if (m) { out.set(id, m); used.add(m); }
  });
  return out;
}

function renderVin(box) {
  box.append(el('h2', 'inbox-h', `For Owner (${vin && Array.isArray(vin.entries) ? vin.entries.length : 0})`));
  if (!vin || vin.error) { box.append(el('p', 'inbox-err', `Inbox error: ${String(vin && vin.error || 'unknown').slice(0, 80)}`)); return; }
  if (!vin.entries.length) { box.append(el('p', 'inbox-note', 'Nothing yet. A member message that starts with "For Owner:" appears here.')); return; }
  const ol = el('ol', 'inbox-list vinbox-list'), ans = vinAnswers(vin.entries, messages);
  for (const e of vin.entries) {
    const a = ans.get(String(e.id));
    const li = el('li', 'inbox-item' + (e.read ? '' : ' vinbox-new') + (a ? ' vinbox-answered' : ''));
    li.append(el('span', 'inbox-title', String(e.from || '?')));
    li.append(el('div', 'meta', `${String(e.ts || '')}${a ? ' · answered' : e.read ? '' : ' · new'}`));
    li.append(el('pre', 'text', String(e.text || '').replace(/^\s*for owner\s*:\s*/i, '')));
    vinReply(li, e);
    if (a) {
      li.append(el('div', 'meta', `Owner answered ${String(a.ts || '')}`));
      li.append(el('pre', 'text vinbox-answer', String(a.text || '').replace(/^\s*re\s+[^\n]*\n>\s?/i, '')));
    }
    ol.append(li);
  }
  box.append(ol);
}

const REPLY_MAX = 4000;
function replyToItem(li, it) {
  const id = flatLine(it.id, 60), head = `re ${id}: ${flatLine(it.title, REPLY_QUOTE)}\n> `;
  const cleanAnswer = (raw) => String(raw == null ? '' : raw).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim();
  replyBox(li, 'in:' + id, { openLabel: 'Reply', openCls: 'reply-open', label: `Reply to ${id}`, tag: 'textarea', maxlen: REPLY_MAX, to: 'lead', keys: true,
    clean: (raw) => cleanAnswer(raw).slice(0, REPLY_MAX), build: (a) => head + a.slice(0, Math.max(1, MAX_TEXT - head.length)), emptyNote: 'write an answer first',
    sentLabel: () => `re ${id}` });
}
function renderInbox(d) {
  const box = $('inbox-view');
  if (!box) return;
  box.replaceChildren();
  renderVin(box);
  markVinRead();
  if (!d || !Array.isArray(d.sections)) { box.append(el('p', 'inbox-note', 'Open items not available right now (will retry).')); return; }
  box.append(el('p', 'inbox-note', `Open items waiting for you: ${inboxCount()} · updated ${d.updated ? new Date(d.updated).toLocaleTimeString() : '?'}`));
  if (inboxSt.stale) box.append(staleNote(inboxSt));
  for (const s of d.sections) {
    const keyItems = inboxOrdered(inboxKeyItems(s));
    const hidden = s && Array.isArray(s.items) ? s.items.length - keyItems.length : 0;
    const h = el('h2', 'inbox-h', `${String(s && s.name || '?').slice(0, 40)} (${keyItems.length})`);
    box.append(h);
    if (!s || !s.ok || !Array.isArray(s.items)) { box.append(el('p', 'inbox-err', `unreadable: ${String(s && s.error || 'unknown').slice(0, 80)}`)); continue; }
    if (!keyItems.length) { box.append(el('p', 'inbox-note', hidden ? `no questions or approvals (${hidden} other open items stay with the team)` : 'nothing open')); continue; }
    const ol = el('ol', 'inbox-list');
    for (const it of keyItems) {
      const li = el('li', 'inbox-item');
      li.append(el('span', 'chip chip-open', 'open'));
      li.append(el('span', 'inbox-title', ` ${String(it.title)}`));
      li.append(el('div', 'meta', `${String(it.id)} · ${String(it.owner)} · ${it.since ? String(it.since) : 'no date'}${it.link ? ` · ${String(it.link)}` : ''}`));
      replyToItem(li, it);
      ol.append(li);
    }
    box.append(ol);
    if (hidden) box.append(el('p', 'inbox-note', `${hidden} other open items stay with the team`));
  }
}

function settleList(st, prev, fresh, ok, suspect) {
  if (ok && suspect && st.suspects < 1) { st.suspects++; st.stale = true; return prev; }
  if (ok) { st.suspects = 0; st.stale = false; st.goodAt = Date.now(); return fresh; }
  st.stale = !!prev;
  return prev;
}
const staleNote = (st) => el('p', 'inbox-note inbox-stale', `Could not refresh: showing the list from ${new Date(st.goodAt).toLocaleTimeString()}. Retrying.`);

const PROPOSALS_MS = 30000, PROP_ID_RE = /^P\d{3,4}$/;
let proposalsData = null, proposalsAt = 0, proposalsBusy = false, proposalsKey = null;
const proposalsSt = { goodAt: 0, stale: false, suspects: 0 };
const propSent = {};
function proposalsList() { return proposalsData && Array.isArray(proposalsData.items) ? proposalsData.items : null; }
function proposalsOpenCount() { const l = proposalsList(); return l ? l.filter((i) => i && i.status === 'open' && PROP_ID_RE.test(String(i.id))).length : null; }
function proposalsTabLabel() { const n = proposalsOpenCount(); return n ? `Proposals (${n})` : 'Proposals'; }
async function loadProposals() {
  if (proposalsBusy || (proposalsAt && Date.now() - proposalsAt < PROPOSALS_MS)) return;
  proposalsBusy = true; proposalsAt = Date.now();
  let fresh = null;
  try { fresh = await api('/api/proposals'); } catch { fresh = null; } finally { proposalsBusy = false; }
  const isList = !!fresh && Array.isArray(fresh.items);
  const ok = isList && (fresh.items.length > 0 || !!fresh.updated);
  const was = proposalsList();
  proposalsData = settleList(proposalsSt, proposalsData, fresh, ok, ok && fresh.items.length === 0 && !!was && was.length > 0);
  const k = JSON.stringify(proposalsData) + proposalsSt.stale;
  if (k === proposalsKey) return;
  proposalsKey = k;
  render(false);
  renderApprovals();
}

const REASON_MAX = 300, REPLY_QUOTE = 120, REPLY_HEAD_MAX = 400;
const flatLine = (v, n) => String(v == null ? '' : v).replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, n);
const boxState = {};
function boxSt(k) { return boxState[k] || (boxState[k] = { open: false, draft: '', sent: '', err: '', busy: false }); }

const propBusy = {};

const openBoxes = {};
function openOnly(key) { for (const k of Object.keys(openBoxes)) if (k !== key) { boxSt(k).open = false; openBoxes[k](); } }
const isAnswered = (e) => /already\s+answered/i.test(String(e && e.message));
const notSent = (e) => `Not sent: ${String(e && e.message).replace(/\s+/g, ' ').replace(/[.\s]+$/, '').slice(0, 80)}. Try again.`;

function replyBox(host, key, o) {
  const st = boxSt(key);
  if (st.sent) { host.append(el('p', 'prop-line', o.sentLine || `sent: ${st.sent}`)); return null; }
  const openBtn = el('button', o.openCls, o.openLabel); openBtn.type = 'button';
  const wrap = el('div', 'reply-box'); wrap.hidden = !st.open;
  const head = o.header ? el('p', 'reply-head', o.header) : null;
  const lab = el('label', 'reply-label', o.label);
  const field = el(o.tag, 'reply-field'); field.maxLength = o.maxlen; field.value = st.draft;
  if (o.tag === 'textarea') field.rows = 3; else field.type = 'text';
  const send = el('button', 'reply-send', o.sendLabel || 'Send'); send.type = 'button';
  const retry = el('button', 'reply-send reply-retry', 'Try again'); retry.type = 'button';
  const sw = o.switchTo ? el('button', 'reply-switch', o.switchLabel || 'Switch to Yes') : null; if (sw) sw.type = 'button';
  const cancel = el('button', 'reply-cancel', 'Cancel'); cancel.type = 'button';
  const note = el('p', 'reply-note', st.err);
  note.setAttribute('role', 'status');
  const sync = () => {
    sync0(); const ok = o.optional || o.clean(field.value).length > 0;
    send.disabled = !ok || st.busy; send.hidden = !!st.err; retry.hidden = !st.err; retry.disabled = st.busy || !ok; if (sw) sw.disabled = st.busy;
    if (st.busy) { note.setAttribute('aria-live', 'polite'); note.textContent = 'sending…'; } else if (!st.err) { note.setAttribute('aria-live', 'polite'); note.textContent = ok ? '' : o.emptyNote; }
  };

  const count = el('p', 'reply-count'); count.hidden = true;
  const sync0 = () => { if (o.countFrom) { const n = field.value.length; count.hidden = n < o.countFrom; count.textContent = `${n} / ${o.maxlen}`; } };
  wrap.append(...(head ? [head] : []), lab, field, count, send, retry, ...(sw ? [sw] : []), cancel, note);
  openBoxes[key] = () => { wrap.hidden = true; };
  openBtn.addEventListener('click', () => { openOnly(key); st.open = true; wrap.hidden = false; sync(); if (field.focus) field.focus(); });
  cancel.addEventListener('click', () => { st.open = false; st.draft = ''; st.err = ''; field.value = ''; wrap.hidden = true; sync(); });
  if (sw) sw.addEventListener('click', () => { if (st.busy) return; cancel.click(); o.switchTo(); });
  field.addEventListener('input', () => { st.draft = field.value; st.err = ''; sync(); });
  if (o.keys) field.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') { ev.preventDefault(); cancel.click(); if (openBtn.focus) openBtn.focus(); }
    else if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); const b = st.err ? retry : send; if (!b.disabled) b.click(); }
  });
  const liveSent = el('p', 'prop-line prop-sent'); liveSent.setAttribute('role', 'status');
  if (st.busy) cancel.disabled = true;
  const doSend = async () => {
    if (st.busy || st.sent || (o.blocked && o.blocked())) return;
    const clean = o.clean(field.value);
    if (!clean && !o.optional) { sync(); return; }
    const text = o.build(clean);
    st.busy = true; st.err = ''; if (o.onBusy) o.onBusy(true); send.disabled = true; cancel.disabled = true; sync();
    try {
      await api('/api/send', { to: o.to, text });
      st.sent = o.sentLabel ? o.sentLabel(clean, text) : text; st.open = false; st.err = '';
      wrap.hidden = true; openBtn.disabled = true; liveSent.textContent = o.sentLine || `sent: ${st.sent}`;
      if (o.after) o.after();
    } catch (e) {
      if (isAnswered(e)) {
        st.open = false; st.err = ''; st.draft = ''; wrap.hidden = true; openBtn.disabled = true; liveSent.textContent = 'Already answered. Updating the list.';
        if (o.onAnswered) o.onAnswered();
      } else {
        st.err = notSent(e); note.setAttribute('aria-live', 'assertive'); note.textContent = st.err;
        cancel.disabled = false;
      }
    } finally { st.busy = false; if (o.onBusy) o.onBusy(false); if (!host.isConnected) render(false); else if (!st.sent) { sync(); } }
  };
  send.addEventListener('click', () => { if (!send.disabled) doSend(); });
  retry.addEventListener('click', () => { if (!retry.disabled) doSend(); });
  host.append(openBtn, wrap, liveSent);
  sync();
  return openBtn;
}

function propAnswered(id, pair) { propSent[id] = 'answered'; pair.forEach((x) => { x.disabled = true; }); proposalsAt = 0; loadProposals(); }

function propButton(row, id, pair) {
  return replyBox(row, 'yes:' + id, { openLabel: 'Yes', openCls: 'prop-yes', header: `Yes to ${id}`, label: 'Note (optional)', sendLabel: 'Submit Yes', tag: 'textarea', countFrom: 240, keys: true, sentLine: 'Sent, waiting for runner', maxlen: REASON_MAX, to: 'lead', optional: true,
    clean: (raw) => flatLine(raw, REASON_MAX), build: (n) => (n ? `yes ${id} ${n}` : `yes ${id}`), emptyNote: '', blocked: () => !!propSent[id],
    onBusy: (v) => { propBusy[id] = v; if (v || !propSent[id]) pair.forEach((x) => { x.disabled = v; }); }, after: () => { propSent[id] = 'yes'; pair.forEach((x) => { x.disabled = true; }); }, onAnswered: () => propAnswered(id, pair) });
}

function noReasonBox(card, id, pair, yesBtn) {
  return replyBox(card, 'no:' + id, { openLabel: 'No', openCls: 'prop-no', header: `No to ${id}`, label: 'Reason (required)', sendLabel: 'Submit No', tag: 'textarea', countFrom: 240, keys: true, sentLine: 'Sent, waiting for runner', maxlen: REASON_MAX, to: 'lead',
    switchTo: () => { if (yesBtn && !yesBtn.disabled) yesBtn.click(); },
    clean: (raw) => flatLine(raw, REASON_MAX), build: (r) => `no ${id}: ${r}`, emptyNote: `a reason is needed (1-${REASON_MAX} characters)`, blocked: () => !!propSent[id], onBusy: (v) => { propBusy[id] = v; if (v || !propSent[id]) pair.forEach((x) => { x.disabled = v; }); }, after: () => { propSent[id] = 'no'; pair.forEach((x) => { x.disabled = true; }); }, onAnswered: () => propAnswered(id, pair) });
}

let boardData = null, boardBusy = false, boardQuery = '', boardMatch = null, boardOpen = new Set();
async function loadBoard(q) {
  if (boardBusy) return;
  boardBusy = true;
  try { boardData = await api('/api/kanban' + (q ? '?q=' + encodeURIComponent(q) : '')); boardMatch = q && boardData && Array.isArray(boardData.match) ? boardData.match : null; }
  catch { boardData = { ok: false, error: 'board not reachable right now' }; }
  finally { boardBusy = false; }
  if (view === BOARD) render(false);
}
function renderBoard() {
  const box = $('board-view');
  if (!box) return;
  box.replaceChildren();
  if (!boardData) { box.append(el('p', 'inbox-note', 'Loading the board…')); loadBoard(boardQuery); return; }
  const d = boardData;
  const bar = el('div', 'board-bar');
  const inp = el('input', 'board-search'); inp.type = 'search'; inp.placeholder = 'Ask the board: words (e.g. inbox filter QA)'; inp.value = boardQuery; inp.maxLength = 200;
  const go = el('button', '', 'Search'); go.type = 'button';
  const clear = el('button', '', 'All cards'); clear.type = 'button';
  const run = () => { boardQuery = inp.value.trim(); boardData = null; boardMatch = null; render(false); };
  go.addEventListener('click', run); inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') run(); });
  clear.addEventListener('click', () => { inp.value = ''; run(); });
  bar.append(inp, go, clear); box.append(bar);
  if (!d.ok) { box.append(el('p', 'inbox-note', `Board not available: ${String(d.error || 'unknown').slice(0, 120)} (will retry when you reopen the tab).`)); boardData = null; return; }
  const cards = Array.isArray(d.cards) ? d.cards : [];
  box.append(el('p', 'inbox-note', `${cards.length} cards from ${d.files} event files in team memory. Read-only: a card moves when a member writes an event; "Done" needs a "seen" event.${d.unreadable ? ` ${d.unreadable} file(s) unreadable.` : ''}`));
  if (boardMatch) {
    box.append(el('p', 'inbox-note', boardMatch.length ? `Best matches for "${boardQuery}": ${boardMatch.join(', ')} (highlighted below).` : `No card matches "${boardQuery}".`));
  }
  const cols = el('div', 'board-cols');
  for (const name of Array.isArray(d.columns) ? d.columns : []) {
    const col = el('section', 'board-col'); col.append(el('h3', '', name));
    const inCol = cards.filter((c) => c.column === name);
    col.firstChild.textContent = `${name} (${inCol.length})`;
    for (const c of inCol) {
      const li = el('div', 'board-card' + (boardMatch && boardMatch.includes(c.id) ? ' hit' : '') + (c.flags && c.flags.length ? ' flagged' : ''));
      li.append(el('div', 'board-title', `${c.id} · ${String(c.title || '(no title)').slice(0, 120)}`));
      const last = c.last || {};
      li.append(el('div', 'meta', `${c.owner || 'no owner'} · last: ${last.kind || '?'} by ${last.who || '?'} ${String(last.utc || '').slice(0, 16).replace('T', ' ')}`));
      for (const f of c.flags || []) li.append(el('div', 'board-flag', f));
      const open = boardOpen.has(c.id);
      const b = el('button', 'board-more', open ? 'Hide events' : `Events (${(c.events || []).length})`); b.type = 'button';
      b.addEventListener('click', () => { if (boardOpen.has(c.id)) boardOpen.delete(c.id); else boardOpen.add(c.id); render(false); });
      li.append(b);
      if (open) {
        const ul = el('ol', 'board-events');
        for (const e of c.events || []) ul.append(el('li', '', `${String(e.utc).slice(0, 16).replace('T', ' ')} ${e.who} ${e.kind}${e.to ? ' → ' + e.to : ''}${e.text ? ': ' + e.text.slice(0, 300) : ''}${e.ref ? ' [' + e.ref.slice(0, 120) + ']' : ''}`));
        li.append(ul);
        if (c.link) li.append(el('div', 'meta', `link: ${String(c.link).slice(0, 200)}`));
      }
      col.append(li);
    }
    cols.append(col);
  }
  box.append(cols);
}
function renderProposals(d) {
  const box = $('proposals-view');
  if (!box) return;
  box.replaceChildren();
  const items = d && Array.isArray(d.items) ? d.items : null;
  if (!items) { box.append(el('p', 'inbox-note', 'Proposals not available right now (will retry).')); return; }
  box.append(el('p', 'inbox-note', `Open proposals: ${proposalsOpenCount()} · updated ${d.updated ? String(d.updated).slice(0, 40) : '?'}`));
  if (proposalsSt.stale) box.append(staleNote(proposalsSt));
  if (!items.length) { box.append(el('p', 'inbox-note', 'nothing listed')); return; }
  const ul = el('ul', 'prop-list');
  for (const it of items) {
    if (!it || typeof it !== 'object' || !PROP_ID_RE.test(String(it.id))) continue;
    const open = it.status === 'open';
    const card = el('li', open ? 'prop-card' : 'prop-card closed');
    card.append(el('div', 'prop-head', `${it.id} · ${open ? 'open' : String(it.status || 'closed').slice(0, 20)} · ${String(it.area || '').slice(0, 60)} · ${String(it.size || '').slice(0, 20)} · ${String(it.who || '').slice(0, 60)}`));
    card.append(el('p', 'prop-line', `What: ${String(it.what || '')}`));
    card.append(el('p', 'prop-line', `Why: ${String(it.why || '')}`));
    card.append(el('p', 'prop-line', `Done when: ${String(it.done_when || '')}`));
    if (it.source || it.fits) card.append(el('p', 'prop-src', `Source: ${String(it.source || '-')} · Fits: ${String(it.fits || '-')}`));
    if (!open && it.answer) card.append(el('p', 'prop-line', `answered: ${String(it.answer).slice(0, 300)}`));
    if (open) {
      const row = el('div', 'prop-btns');
      const pair = [];
      const yes = propButton(row, it.id, pair);
      const noBtn = noReasonBox(row, it.id, pair, yes);
      if (yes) pair.push(yes); if (noBtn) pair.push(noBtn);
      if (propSent[it.id] || propBusy[it.id]) { pair.forEach((x) => { x.disabled = true; }); if (propSent[it.id] === 'answered') card.append(el('p', 'prop-line', 'Already answered. Updating the list.')); else if (propSent[it.id] && propSent[it.id] !== 'no' && propSent[it.id] !== 'yes') card.append(el('p', 'prop-line', 'Sent, waiting for runner')); else if (!propSent[it.id]) card.append(el('p', 'prop-line', 'sending…')); }
      card.append(row);
    }
    ul.append(card);
  }
  box.append(ul);
}

function imageRefs(text) {
  const out = [];
  if (typeof text !== 'string') return out;
  for (const m of text.matchAll(IMG_REF_RE)) {
    if (!out.includes(m[1])) out.push(m[1]);
    if (out.length >= MAX_SHOWN_IMAGES) break;
  }
  return out;
}
function imagesBox(urls) {
  const d = el('div', 'images');
  for (const u of urls) {
    const a = el('a', 'image-link');
    a.href = u; a.target = '_blank'; a.rel = 'noopener noreferrer';
    const i = el('img', 'pasted');
    i.src = u; i.alt = 'pasted image'; i.loading = 'lazy';
    a.append(i);
    d.append(a);
  }
  return d;
}

let attached = [];
function renderAttach(error) {
  const box = $('attach');
  if (!box) return;
  box.replaceChildren();
  for (const a of attached) {
    const item = el('span', 'attach-item');
    const i = el('img', 'attach-thumb');
    i.src = a.url; i.alt = 'pasted image';
    item.append(i, el('span', 'attach-ok', `image uploaded${num(a.bytes) !== null ? ` (${Math.max(1, Math.round(a.bytes / 1024))} KB)` : ''}`));
    const rm = el('button', 'act', 'Remove');
    rm.type = 'button';
    rm.addEventListener('click', () => {
      const t = $('text');
      t.value = t.value.split(`[image: ${a.url}]`).join('').replace(/ {2,}/g, ' ').trim();
      attached = attached.filter((x) => x !== a);
      updateSend(); renderAttach();
      status('image removed from the message');
    });
    item.append(rm);
    box.append(item);
  }
  if (error) box.append(el('span', 'attach-error', error));
  box.hidden = !attached.length && !error;
}
function pasteError(msg) { status(msg); renderAttach(msg); }

function pickImage(list) {
  const imgs = list.filter((x) => x && /^image\//.test(x.type));
  if (!imgs.length) return null;
  return imgs.find((x) => IMAGE_TYPES.includes(x.type)) || imgs[0];
}
function pastedImage(cd) {
  if (!cd) return null;
  const items = cd.items ? Array.from(cd.items).filter((x) => x && x.kind === 'file') : [];
  const it = pickImage(items);
  if (it) return { type: it.type, file: it.getAsFile() };
  const f = pickImage(cd.files ? Array.from(cd.files) : []);
  return f ? { type: f.type, file: f } : null;
}

const MAX_SOURCE = 40 * 1024 * 1024;
const MAX_SIDE = 4096;
async function fitImage(file, type) {
  if (IMAGE_TYPES.includes(type) && file.size <= MAX_IMAGE) return { file, type, converted: false };
  const canConvert = typeof createImageBitmap === 'function' && typeof document.createElement === 'function';
  if (!canConvert) {
    throw new Error(IMAGE_TYPES.includes(type) ? 'larger than 2 MB' : `only PNG or JPEG (this is ${type || 'an unknown type'})`);
  }
  if (file.size > MAX_SOURCE) throw new Error('larger than 40 MB, too big to shrink here');
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { bmp = null; }
  if (!bmp || !(bmp.width > 0) || !(bmp.height > 0)) throw new Error(`this browser cannot read ${type || 'the picture'}; only PNG or JPEG`);
  const canvas = document.createElement('canvas');
  const encode = (t, q) => new Promise((res) => { try { canvas.toBlob((b) => res(b), t, q); } catch { res(null); } });
  const draw = (w, h, white) => {
    canvas.width = w; canvas.height = h;
    const g = canvas.getContext('2d');
    if (white) { g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); }
    g.drawImage(bmp, 0, 0, w, h);
  };
  const size = (s) => [Math.max(1, Math.round(bmp.width * s)), Math.max(1, Math.round(bmp.height * s))];
  const fits = (b, t) => !!b && b.type === t && b.size > 0 && b.size <= MAX_IMAGE;
  try {
    let scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    if (!IMAGE_TYPES.includes(type) && file.size <= MAX_IMAGE) {
      draw(...size(scale), false);
      const b = await encode('image/png');
      if (fits(b, 'image/png')) return { file: b, type: 'image/png', converted: true };
    }
    for (let step = 0; step < 8; step++, scale *= 0.75) {
      draw(...size(scale), true);
      const b = await encode('image/jpeg', 0.85);
      if (fits(b, 'image/jpeg')) return { file: b, type: 'image/jpeg', converted: true };
    }
  } finally { if (typeof bmp.close === 'function') bmp.close(); }
  throw new Error('still larger than 2 MB after shrinking');
}

async function attachImage(pic, verb, more) {

  if (attached.length >= MAX_SHOWN_IMAGES) { pasteError(`image not ${verb}: at most ${MAX_SHOWN_IMAGES} pictures per message`); return; }
  if (!pic.file) { pasteError(`image not ${verb}: the browser gave no file`); return; }
  if (uploading) { status('wait: an image is still uploading'); return; }
  uploading = true;
  try {
    let fit;
    try {
      if (!(IMAGE_TYPES.includes(pic.type) && pic.file.size <= MAX_IMAGE)) status('making the picture fit (PNG/JPEG, under 2 MB)…');
      fit = await fitImage(pic.file, pic.type);
    } catch (err) { pasteError(`image not ${verb}: ${err.message}`); return; }
    status('uploading image…');
    const r = await fetch('/api/image', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': fit.type }, body: fit.file });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || typeof data.url !== 'string' || !imageRefs(`[image: ${data.url}]`).length) throw new Error(data.error || `HTTP ${r.status}`);
    const box = $('text');
    const ref = `[image: ${data.url}]`;
    const v = box.value;
    const at = typeof box.selectionStart === 'number' ? box.selectionStart : v.length;
    const before = v.slice(0, at);
    const after = v.slice(at);
    box.value = before + (before && !/\s$/.test(before) ? ' ' : '') + ref + (after && !/^\s/.test(after) ? ' ' : '') + after;
    updateSend();
    attached.push({ url: data.url, bytes: data.bytes });
    renderAttach();
    status(`image uploaded${fit.converted ? ` (converted to ${fit.type === 'image/png' ? 'PNG' : 'JPEG'})` : ''}: it goes with the message when you press Send${more > 0 ? `; ${more} more picture${more === 1 ? '' : 's'} ignored (one at a time)` : ''}`);
  } catch (err) { pasteError(`image not ${verb}: ${err.message}`); } finally { uploading = false; }
}

function countImages(list) { return list.filter((x) => x && /^image\//.test(x.type)).length; }
function pastedImageCount(cd) {
  if (!cd) return 0;
  const n = countImages(cd.items ? Array.from(cd.items).filter((x) => x && x.kind === 'file') : []);
  return n || countImages(cd.files ? Array.from(cd.files) : []);
}

async function onPaste(e) {
  const cd = e.clipboardData;
  const pic = pastedImage(cd);
  if (!pic) {

    const types = cd && cd.types ? Array.from(cd.types) : [];
    if (!types.includes('text/plain') && !types.includes('text/uri-list') && types.length) {
      e.preventDefault();
      pasteError(`image not pasted: the clipboard has no PNG/JPEG picture (it has: ${types.slice(0, 4).join(', ')}). Copy the picture itself, e.g. a screenshot with Ctrl+Shift+Cmd+4.`);
    }
    return;
  }
  e.preventDefault();
  await attachImage(pic, 'pasted', pastedImageCount(cd) - 1);
}

function hasFiles(dt) { return !!(dt && dt.types && Array.from(dt.types).includes('Files')); }
function onDragOver(e) {
  if (!hasFiles(e.dataTransfer)) return;
  e.preventDefault();
  try { e.dataTransfer.dropEffect = 'copy'; } catch {   }
}

const MAX_TEXT = 8000;
function isTextFile(f) {
  if (!f) return false;
  const name = typeof f.name === 'string' ? f.name.toLowerCase() : '';
  return /\.(md|markdown|txt)$/.test(name) || f.type === 'text/markdown' || f.type === 'text/plain';
}
async function attachTextFile(f, more) {
  const name = (typeof f.name === 'string' && f.name.trim()) ? f.name.trim().replace(/[\r\n\]]/g, ' ') : 'dropped file';
  let body;
  try { body = await f.text(); } catch (err) { pasteError(`not added: ${name} could not be read (${err && err.message ? err.message : 'unknown error'})`); return; }
  if (String(body).includes('\u0000')) { pasteError(`not added: ${name} looks like a binary file`); return; }
  body = String(body).replace(/\r\n?/g, '\n');
  const box = $('text');
  const v = box.value;
  const at = typeof box.selectionStart === 'number' ? box.selectionStart : v.length;
  const before = v.slice(0, at);
  const after = v.slice(at);
  const block = `[file: ${name}]\n${body.replace(/\n+$/, '')}`;
  const joined = before + (before && !/\n$/.test(before) ? '\n' : '') + block + (after && !/^\n/.test(after) ? '\n' : '') + after;
  if (joined.length > MAX_TEXT) {
    pasteError(`not added: ${name} is ${body.length} characters; the limit is ${MAX_TEXT} per message` +
      (v.length ? ` (the box already has ${v.length})` : ''));
    return;
  }
  box.value = joined;
  updateSend();
  renderAttach();
  status(`${name} added (${body.length} characters)${more ? '; only the first dropped file was used' : ''}: it goes with the message when you press Send`);
}
async function onDrop(e) {
  const dt = e.dataTransfer;
  if (!hasFiles(dt)) return;
  e.preventDefault();
  const files = dt.files ? Array.from(dt.files) : [];
  const first = files[0];
  if (isTextFile(first)) { await attachTextFile(first, files.length > 1); return; }
  const f = pickImage(files);
  if (!f) { pasteError('not added: only pictures and .md/.txt files can be dropped'); return; }
  await attachImage({ type: f.type, file: f }, 'added', countImages(files) - 1);
}

async function sendText() {
  const text = $('text').value;
  const to = target();
  if (!text.trim() || sending) return;
  if (uploading) { status('wait: an image is still uploading'); return; }
  if (!to) { status(`not sent: say who gets it. Start with ${atList()}, or use Reply.`); $('text').focus(); return; }
  sending = true;

  const keepAttached = attached;
  $('text').value = '';
  attached = []; renderAttach();
  updateSend();
  try {
    const r = await api('/api/send', { to, text });
    replyTo = null;
    const recs = Array.isArray(r.messages) ? r.messages : (r && r.id ? [r] : []);
    for (const m of recs) if (!messages.some((x) => x.id === m.id)) messages.push(m);
    if (recs.length) { shownKey = ''; render(true); }
    load(true);
  } catch (e) {
    if (!$('text').value) $('text').value = text;
    attached = keepAttached; renderAttach(); updateSend();
    status(`not sent: ${e.message}`);
  } finally { sending = false; }
}

async function forward(id, to) {
  if (!confirm(`Forward this message to ${to}?`)) return;
  try {
    await api('/api/forward', { id, to });
    status(`forwarded to ${to}`);
    await load();
  } catch (e) { status(`not forwarded: ${e.message}`); }
}

$('send').addEventListener('click', sendText);
window.addEventListener('hashchange', () => { const v = viewFromHash(); if (v !== view) { wanted = v; load(true); } });
$('refresh').addEventListener('click', () => { stopped = false; load(); });
$('text').addEventListener('input', updateSend);
$('text').addEventListener('paste', onPaste);
document.addEventListener('dragover', onDragOver);
document.addEventListener('drop', onDrop);
$('text').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendText(); }
});
if ($('prio-add')) $('prio-add').addEventListener('click', addPrio);
window.addEventListener('pagehide', flushPrio);
if ($('prio-cancel')) $('prio-cancel').addEventListener('click', cancelPrio);
if ($('now-set')) $('now-set').addEventListener('click', () => setMine(false));
if ($('now-clear')) $('now-clear').addEventListener('click', () => setMine(true));
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') load(); else cancelPoll();
});

(function () {
  'use strict';
  const LOG = 'teamlog';
  const PAGE = 50, COLLAPSE = 140, LOG_MS = 30000, LOG_OPEN_MS = 10000, STATUS_MS = 10000;
  const $ = (id) => document.getElementById(id);
  const S = { items: [], hasMore: false, lastSeen: null, markFrom: null, loading: false, error: false, loaded: false,
              open: false, expanded: new Set(), at: 0, busy: false, status: null, statusAt: 0 };

  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
  async function get(path) { const r = await fetch(path, { credentials: 'same-origin' }); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }
  async function post(path, body) {
    const r = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error('HTTP ' + r.status); return r.json().catch(() => ({}));
  }

  const idKey = (id) => { const m = /^([a-z]*)(\d+)$/i.exec(String(id)); return m ? [m[1], Number(m[2])] : [String(id), -1]; };
  const cmp = (a, b) => {
    const ta = Date.parse(a.ts), tb = Date.parse(b.ts), na = isNaN(ta), nb = isNaN(tb);
    if (na !== nb) return na ? 1 : -1;
    if (!na && ta !== tb) return tb - ta;
    const [pa, xa] = idKey(a.id), [pb, xb] = idKey(b.id);
    if (pa !== pb) return pa === 't' ? -1 : pb === 't' ? 1 : (pa < pb ? 1 : -1);
    return xb - xa;
  };
  const sorted = () => S.items.slice().sort(cmp);

  const newerThan = (rows, i, seen) => { if (!seen) return true; const k = rows.findIndex((x) => x.id === seen); return k < 0 ? true : rows.indexOf(i) < k; };
  const hhmm = (ts) => { const d = new Date(ts); return isNaN(d) ? '' : d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }); };
  const day = (ts) => new Date(ts).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
  const newest = () => { const r = sorted(); return r.length ? r[0].id : null; };
  const unread = () => { const r = sorted(); return r.length > 0 && r[0].id !== S.lastSeen && newerThan(r, r[0], S.lastSeen); };

  function chip(i) {
    const nm = (x) => (x === 'lead' ? 'Lead' : x || '?');
    if (i.kind === 'runner') return 'Runner';
    if (i.kind === 'architect') return 'Architect';
    if (i.kind === 'agent-to-lead') return `${nm(i.from)} -> Lead`;
    if (i.kind === 'lead-to-agent') return `Lead -> ${nm(i.to)}`;
    if (!i.from || !i.to) return 'Team';
    return `${nm(i.from)} -> ${nm(i.to)}`;
  }

  function ensurePanel() {
    if ($('teamlog')) return $('teamlog');
    const p = el('section', 'tl'); p.id = 'teamlog'; p.hidden = true; p.setAttribute('aria-label', 'Team log');
    const intro = el('p', 'note', 'Notices from the runner and the team, newest first. Your own messages and Lead\'s replies stay in the thread.');
    const st = el('p', 'tl-state'); st.id = 'tl-state';
    const list = el('ol', 'tl-list'); list.id = 'tl-list';
    const more = el('button', 'tl-more', 'Show earlier'); more.type = 'button'; more.id = 'tl-more'; more.hidden = true;
    more.addEventListener('click', () => fetchLog(true));
    p.append(intro, st, list, more);
    $('messages').parentNode.insertBefore(p, $('messages'));
    return p;
  }

  function renderLog() {
    const p = ensurePanel();
    const st = $('tl-state'), list = $('tl-list');
    p.hidden = !S.open;

    st.className = 'tl-state'; st.removeAttribute('role'); st.textContent = '';
    st.replaceChildren();
    if (S.error) {
      st.setAttribute('role', 'alert'); st.append('Could not load the log. ');
      const b = el('button', 'tl-retry', 'Try again'); b.type = 'button'; b.addEventListener('click', () => fetchLog(false)); st.append(b);
    } else if (S.loading && !S.items.length) {
      st.setAttribute('role', 'status'); st.textContent = 'Loading…';
    } else if (S.loaded && !S.items.length) {
      st.textContent = 'Nothing from the team yet. When agents work, their notices appear here.';
    }
    list.replaceChildren();
    const rows = sorted();
    let lastDay = '';
    for (const i of rows) {
      const d = day(i.ts);
      if (d !== lastDay) { const h = el('li', 'tl-day', d); h.setAttribute('role', 'presentation'); list.append(h); lastDay = d; }
      const isNew = newerThan(rows, i, S.markFrom);
      const li = el('li', 'tl-row' + (isNew ? ' tl-new' : ''));
      const head = el('div', 'tl-head');
      head.append(el('span', 'tl-time', hhmm(i.ts)), el('span', 'tl-chip tl-' + (i.kind || 'other'), chip(i)));
      if (isNew) head.append(el('span', 'tl-newword', 'New'));
      const text = String(i.text == null ? '' : i.text);
      const long = text.length > COLLAPSE, open = S.expanded.has(i.id);
      const body = el('div', 'tl-text' + (open ? ' tl-open' : ''), long && !open ? text.slice(0, COLLAPSE).trimEnd() + '…' : text);
      li.append(head, body);
      if (long) {
        const b = el('button', 'tl-toggle', open ? 'Show less' : 'Show more'); b.type = 'button';
        b.setAttribute('aria-expanded', String(open));
        b.addEventListener('click', () => { open ? S.expanded.delete(i.id) : S.expanded.add(i.id); renderLog(); });
        li.append(b);
      }
      list.append(li);
    }
    $('tl-more').hidden = !S.hasMore; $('tl-more').disabled = S.loading;
    renderDot();
  }

  function renderDot() {
    const b = document.querySelector('#tabs [data-view="' + LOG + '"]'); if (!b) return;
    const dot = b.querySelector('.tl-dot');
    const show = unread() && !S.open;
    if (show && !dot) { const d = el('span', 'tl-dot'); d.setAttribute('aria-hidden', 'true'); b.append(d); }
    if (!show && dot) dot.remove();
    b.setAttribute('aria-label', 'Team log' + (show ? ', new items' : ''));
  }

  async function fetchLog(older) {
    if (S.busy) return;
    S.busy = true; S.loading = true; S.error = false; renderLog();
    try {
      const rs = sorted(), oldest = rs.length ? rs[rs.length - 1].id : null;
      const d = await get('/api/teamlog?limit=' + PAGE + (older && oldest ? '&before=' + encodeURIComponent(oldest) : ''));
      const have = new Set(S.items.map((i) => i.id));
      for (const i of Array.isArray(d.items) ? d.items : []) if (!have.has(i.id)) S.items.push(i);
      if (older || !S.loaded) S.hasMore = !!d.has_more;
      if (!S.loaded) S.lastSeen = d.last_seen_id || null;
      if (!S.loaded && !S.open) S.markFrom = S.lastSeen;
      S.loaded = true; S.at = Date.now();
    } catch { S.error = true; } finally { S.busy = false; S.loading = false; renderLog(); }
  }

  function enter() { S.open = true; S.markFrom = S.lastSeen; fetchLog(false); }
  function leave() {
    S.open = false;
    const id = newest();
    if (id && id !== S.lastSeen && newerThan(sorted(), sorted()[0], S.lastSeen)) { S.lastSeen = id; post('/api/teamlog/seen', { id }).catch(() => {   }); }
    S.markFrom = S.lastSeen; renderLog();
  }

  async function fetchStatus() {
    if (Date.now() - S.statusAt < STATUS_MS) return;
    S.statusAt = Date.now();
    try { S.status = await get('/api/teamstatus'); } catch { S.status = null; }
    renderTeamLine();
  }
  function renderTeamLine() {
    let a = $('teamline');
    if (!a) {
      a = el('a', 'teamline'); a.id = 'teamline'; a.href = '#' + LOG; a.setAttribute('role', 'status'); a.setAttribute('aria-live', 'off');
      $('tabs').parentNode.insertAdjacentElement('afterend', a);
    }
    const s = S.status;
    if (!s || !s.last_activity_ts || isNaN(Date.parse(s.last_activity_ts))) { a.hidden = true; return; }
    const names = Array.isArray(s.agents) ? s.agents.filter((n) => n !== 'lead') : [];
    const working = s.state === 'working' && names.length > 0;
    a.hidden = false; a.className = 'teamline' + (working ? '' : ' tl-idle');
    a.textContent = working ? `Team working: ${names.join(', ')}. Last activity ${hhmm(s.last_activity_ts)}` : `Team idle. Last activity ${hhmm(s.last_activity_ts)}`;
  }

  window.TeamLog = {
    VIEW: LOG,
    _sort: (items) => items.slice().sort(cmp),
    show(on) { if (on === S.open) { renderDot(); return; } on ? enter() : leave(); },

    tick() {
      fetchStatus();
      const every = S.open ? LOG_OPEN_MS : LOG_MS;
      if (!S.busy && Date.now() - S.at >= every) { if (S.loaded) refresh(); else fetchLog(false); }
    },

    threadKeeps(m) {
      if (m.from === 'architect' && m.to === 'owner') return true;
      const pair = (m.from === 'owner' && m.to === 'lead') || (m.from === 'lead' && m.to === 'owner');
      return pair && !relayOf(m);
    },
  };
  async function refresh() {
    if (S.busy) return; S.busy = true;
    try {
      const d = await get('/api/teamlog?limit=' + PAGE);
      const have = new Set(S.items.map((i) => i.id));
      for (const i of Array.isArray(d.items) ? d.items : []) if (!have.has(i.id)) S.items.push(i);
      S.error = false; S.at = Date.now();
    } catch { if (S.open) S.error = true; S.at = Date.now(); } finally { S.busy = false; renderLog(); }
  }
})();
load(true);

(() => {
  try {
    const $ = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };
    const bar = $('div', 'lc-offline', ''); bar.hidden = true;
    const barText = $('span', '', 'The internet seems to be away. Your messages to the team stay and are answered when it is back.');
    const barBtn = $('button', 'lc-open', 'Talk to Local'); barBtn.type = 'button';
    bar.append(barText, barBtn);
    const btn = $('button', 'lc-toggle', 'Local'); btn.type = 'button';
    const panel = $('section', 'lc-panel'); panel.hidden = true; panel.setAttribute('aria-label', 'Local thread');
    const head = $('div', 'lc-head');
    head.append($('strong', '', 'Local'), $('span', 'lc-sub', 'answers from the model on this Mac, no internet, may be wrong. Say "no, it is ..." and it notes it.'));
    const close = $('button', 'lc-close', 'Close'); close.type = 'button'; head.append(close);
    const list = $('div', 'lc-list'); list.setAttribute('aria-live', 'polite');
    const form = $('form', 'lc-form'); const box = $('textarea', 'lc-box'); box.rows = 2; box.placeholder = 'Write to Local…';
    const send = $('button', 'lc-send', 'Send'); send.type = 'submit'; form.append(box, send);

    const card = $('section', 'lc-q'); card.hidden = true; card.setAttribute('aria-label', 'A question from Local');
    const qTag = $('div', 'lc-q-tag', 'Local asks'), qText = $('div', 'lc-q-text', ''), qBox = $('textarea', 'lc-q-box'); qBox.rows = 2; qBox.placeholder = 'Your answer (only this box answers the question)…'; qBox.setAttribute('aria-label', 'Answer to Local\'s question');
    const qNote = $('div', 'lc-q-note', ''); qNote.setAttribute('role', 'status');
    const qRow = $('div', 'lc-q-row'); const qReply = $('button', 'lc-q-reply', 'Reply'), qSkip = $('button', 'lc-q-skip', 'Skip'), qLater = $('button', 'lc-q-later', 'Not now');
    for (const b of [qReply, qSkip, qLater]) b.type = 'button'; qRow.append(qReply, qSkip, qLater); card.append(qTag, qText, qBox, qNote, qRow);
    panel.append(head, list, card, form);
    let curQ = null;
    const qDone = () => { curQ = null; card.hidden = true; qBox.value = ''; qNote.textContent = ''; };
    async function loadQuestion() {
      try {
        const j = await (await fetch('/api/local/question')).json(); const q = j && j.question;
        if (!q || !q.qid) { qDone(); return; }
        curQ = q; qText.textContent = q.question; qNote.textContent = ''; card.hidden = false;
      } catch {   }
    }
    async function qPost(path, body) { const r = await fetch('/api/local/question/' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); let j = {}; try { j = await r.json(); } catch {   } return { ok: r.ok, j }; }
    qSkip.addEventListener('click', async () => { if (!curQ) return; try { const r = await qPost('skip', { qid: curQ.qid }); if (r.ok) qDone(); else qNote.textContent = r.j.error || 'Could not skip.'; } catch { qNote.textContent = 'Could not reach the chat server.'; } });
    qLater.addEventListener('click', async () => { if (!curQ) return; try { const r = await qPost('later', { qid: curQ.qid }); if (r.ok) qDone(); else qNote.textContent = r.j.error || 'Could not postpone.'; } catch { qNote.textContent = 'Could not reach the chat server.'; } });
    qReply.addEventListener('click', async () => {
      const text = qBox.value.trim(); if (!curQ || !text) { qNote.textContent = 'Write an answer first, or press Skip.'; return; }
      qReply.disabled = true;
      try {
        const r = await qPost('reply', { qid: curQ.qid, text });
        if (r.ok) { const id = r.j.id, line = r.j.line; const qs = curQ.question; qDone(); askedBubble(qs); bubble('me', text); notedLine(id, line); } else qNote.textContent = r.j.error || 'Could not save the answer.';
      } catch { qNote.textContent = 'Could not reach the chat server.'; }
      qReply.disabled = false;
    });
    qBox.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); qReply.click(); } });
    const hdr = document.querySelector('header');
    (hdr || document.body).append(btn); document.body.prepend(bar); document.body.append(panel);

    const show = (on) => { panel.hidden = !on; if (on) { load(); loadQuestion(); box.focus(); } };
    btn.addEventListener('click', () => show(panel.hidden)); close.addEventListener('click', () => show(false)); barBtn.addEventListener('click', () => show(true));

    const bubble = (role, text) => { const d = $('div', 'lc-msg lc-' + role); d.append($('div', 'lc-text', text)); list.append(d); list.scrollTop = list.scrollHeight; return d; };
    const askedBubble = (q) => { if (q) bubble('local', 'Local asked: ' + q); };
    const notedLine = (id, line) => {
      const d = $('div', 'lc-noted'); d.append($('span', '', line));
      const b = $('button', 'lc-back', 'Take back'); b.type = 'button';
      b.addEventListener('click', async () => {
        b.disabled = true;
        try { const r = await fetch('/api/local/takeback', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }) });
          if (r.ok) { d.classList.add('lc-gone'); b.remove(); d.append($('span', '', ' Taken back.')); } else { b.disabled = false; } } catch { b.disabled = false; }
      });
      d.append(b); list.append(d); list.scrollTop = list.scrollHeight;
    };
    async function load() {
      try {
        const j = await (await fetch('/api/local/thread')).json(); list.textContent = '';
        const live = new Set((j.lessons || []).map((l) => l.id));
        for (const m of j.messages || []) {
          if (m.reply && m.question) askedBubble(m.question);
          bubble(m.role === 'owner' ? 'me' : 'local', m.text);
          if (m.lesson && live.has(m.lesson)) notedLine(m.lesson, 'Noted (kept).');
        }
      } catch { list.textContent = ''; bubble('local', 'Could not load the thread.'); }
    }
    let busy = false;
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault(); const text = box.value.trim(); if (!text || busy) return;
      busy = true; send.disabled = true; box.value = ''; bubble('me', text);
      const think = bubble('local', 'thinking…'); think.classList.add('lc-thinking'); const out = think.firstChild; let got = false;
      try {
        const r = await fetch('/api/local/ask', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
        if (!r.ok || !r.body) throw new Error('HTTP ' + r.status);
        const rd = r.body.getReader(), dec = new TextDecoder(); let buf = '';
        for (;;) {
          const { value, done } = await rd.read(); if (done) break;
          buf += dec.decode(value, { stream: true }); let i;
          while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue;
            let e; try { e = JSON.parse(line); } catch { continue; }
            if (e.noted) notedLine(e.noted.id, e.noted.line);
            if (e.w) { if (!got) { out.textContent = ''; think.classList.remove('lc-thinking'); got = true; } out.textContent += e.w; list.scrollTop = list.scrollHeight; }
            if (e.done && e.error && !got) { out.textContent = 'The local model did not answer. Is Ollama running?'; got = true; }
          }
        }
        if (!got) { out.textContent = 'No answer came.'; think.classList.remove('lc-thinking'); }
      } catch { out.textContent = 'Could not reach the chat server.'; think.classList.remove('lc-thinking'); }
      busy = false; send.disabled = false; box.focus(); if (!curQ) loadQuestion();
    });
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); } });

    let misses = 0;
    async function poll() {
      try { const j = await (await fetch('/api/local/net')).json(); misses = j.online ? 0 : misses + 1; bar.hidden = misses < 2; } catch {   }
    }
    poll(); setInterval(poll, 20000);
  } catch (e) { console.error('local.js', e); }
})();

(() => {
  try {
    const R = (s, f) => new RegExp(s, f || 'i');
    const NMS = '(?:builder|maker|reviewer|architect|lead|cto|owner)';

    const TO = R(String.raw`@${NMS}\b(?:[\s,\/&+]{0,8}(?:and\s{1,3}|\([^()\n]{0,40}\)\s{0,3})?@${NMS}\b){0,8}(?:\s{0,3}\([^()\n]{0,60}\))?\s{0,3}(?::|,(?=\s)|(?=\s{1,3}(?:read|thanks|please|no|nothing)\b))`, 'gi');
    const FREEOF = R(String.raw`\bnothing (?:(?:more|new|else|further|is|was) )*(?:owed|open|to do|needed|from you|for you|for (?:any|all) of you)\b|\bno(?:thing)? (?:new |more )?(?:ask|action)s?\b|\b(?:do not|don['’]t) (?:answer|reply)\b|\bwrite nothing\b|\b(?:holds?|hold) stands?\b|\bi(?:['’]ll| will)? (?:ping|wake|tell) you\b|\bnothing (?:is )?owed\b`);
    const WANTS = R(String.raw`\?|\bplease\b(?! (?:write|push|send|do|answer|post) nothing| do not| don['’]t)|\b(?:can|could|would|will) you\b|\byou (?:can|may|should|need|must|have to|lead|are the)\b|\bstill (?:owed from you|owed by you|missing|needs?|open)\b|\bgo ahead\b|\bmust\b|\bneeds? (?:your|you|a|an|to)\b|`
      + String.raw`(?:^|[.!?;:,]\s+|\n\s*(?:[-*]|\d+[.)])?\s*)(?:${NMS}[,:]?\s+)?(?:then |now |also )?(?:review|check|compare|approve|post|push|run|rerun|start|test|fix|build|merge|install|send|do(?! not)|write (?!nothing)|read (?:it|the|your|/)|make|put|add|look|try|tell|give|prove|show|find|keep going|continue|answer|report|copy|open|close|change|correct|resend|repeat|decide|split)\b`);
    const NEWS = R(String.raw`\b(?:approv|re-approv|posted|pushed|is up|are up|is on\b|are on\b|is in\b|are in\b|done|finished|ready|installed|merged|pass(?:ed|es)?\b|fail|refus|wrong|error|broke|fault|bug|found|fixed|missing|blocked|stuck|cannot|can['’]t|could not|couldn['’]t|result|proof|answered|answer:|correction|new head|instead|however|sent)`);
    const POLITE = R(String.raw`^\W*(?:read|noted|understood|agreed|got it|thanks|thank you)\b`);
    const LATERON = R(String.raw`\b(?:already|stands?|wait(?:ing|s)?|hold(?:ing|s)?|when|once|after|until)\b`);
    const FRESH = R(String.raw`\b(?:fail|refus|wrong|error|broke|fault|bug|found|missing|blocked|stuck|cannot|can['’]t|could not|couldn['’]t|correction|instead|however|but)|\b(?:i|we)(?:['’]ve| have)? (?:now |just |also )*(?:posted|pushed|approved|re-approved|fixed|merged|finished|built|tested|ran|wrote|sent|opened|installed)\b|\bnew (?:formal )?(?:approval|head|request|pr)\b`);
    const LISTLINE = /^[ \t]*(?:[-*\u2022]|\d{1,3}[.)])[ \t]/m;
    const HIDDEN = R(String.raw`\bwaiting for your?\b|\bfor review\b|\byours\b|\bis installed\b|\blifted\b|\b(?:but|just|unless)\b`);
    const ORDERS = '(?:review|begin|finish|rebase|update|remove|post|push|run|rerun|start|test|fix|build|merge|install|send|check|compare|approve|write|make|put|add|look|try|tell|give|prove|show|find|continue|answer|report|copy|open|close|change|correct|resend|repeat|decide|split|reply|wake|take|use|stop|keep|wait|do)';
    const HIDDENORDER = R(String.raw`(?:^|\n)[ \t*]*(?:@\w+[^:\n]{0,60}:[ \t]*)?${ORDERS}\b|\b(?:and|then|so|now)\s{1,3}${ORDERS}\b`);

    const RUNNERNOTE = R(String.raw`^(?:runner:\s*)?(?:(?:[a-z][a-z0-9-]{0,31}) ended without a reply\.?|a hand-over from [a-z][a-z0-9-]{0,31} to [a-z][a-z0-9-]{0,31} was not delivered[^\n]{0,300}repeats an earlier one[^\n]{0,200})$`);
    const KEEPOPEN = R(String.raw`\b(?:correction|corrected|refus\w*|failed|failing|failure|errors?|wrong|missing|broken|blocked)\b|\bis not installed\b|\bno longer\b|\bhold off\b|\b(?:has|have) to\b`);
    const ILL = /\bI(?:['’]ll| will)\b/;
    const stripQuote = (t) => String(t).split('\n').filter((l) => !l.trimStart().startsWith('>')).join('\n');

    function addresses(t) {
      const ad = [];
      for (const m of t.matchAll(TO)) {

        const pre = t.slice(Math.max(0, m.index - 20), m.index);
        if (m.index === 0 || (m.index <= 20 ? /(?:^|[\n.!?;:)*-])[\s*]*$/ : /[\n.!?;:)*-][\s*]*$/).test(pre))
          ad.push({ start: m.index, end: m.index + m[0].length, names: [...m[0].matchAll(/@(\w+)/g)].map((x) => x[1].toLowerCase()) });
      }
      return ad;
    }

    function part(text, x) {
      const t = stripQuote(text), ad = addresses(t), al = x === 'lead' ? ['lead', 'lead'] : [x];
      return ad.map((a, i) => (al.some((n) => a.names.includes(n)) ? t.slice(a.end, i + 1 < ad.length ? ad[i + 1].start : t.length).trim() : null)).filter((s) => s !== null).join('\n');
    }
    function released(f, x, text) {
      const p = part(text, x);
      if (!p || !FREEOF.test(p)) return false;
      const q = p.split(/(?<=[.!?])\s+|\n/).filter((s) => s !== undefined && !(ILL.test(s) && !/\?|\bplease\b|\byou\b|@/i.test(s))).join(' ');
      if (WANTS.test(q)) return false;
      if (f === 'architect') return true;
      return !NEWS.test(p) || (POLITE.test(p) && LATERON.test(p) && !FRESH.test(p));
    }

    function addressed(text) {
      const s = new Set();
      addresses(stripQuote(text)).forEach((a) => a.names.forEach((n) => s.add(n === 'lead' ? 'lead' : n)));
      return [...s];
    }

    function emptyNote(text, from) {
      if (typeof text !== 'string' || text.length > 6000) return false;
      if (RUNNERNOTE.test(text.trim()) || /^noted\.?$/i.test(text.trim())) return true;
      if (!text.trim() || text.length > 1500) return false;
      if (/^runner:/i.test(text.trim()) || text.includes('```') || /owner/i.test(text)) return false;

      if (text.length > 700 || /`|\b[0-9a-f]{12,}\b|\b\d+\s*\/\s*\d+\b|\b(?:tests?|pass(?:ed|es)?|fail(?:ed|s|ure)?|errors?|faults?|bugs?|broke(?:n)?)\b/i.test(text)) return false;
      if (HIDDEN.test(text) || HIDDENORDER.test(text) || LISTLINE.test(text)) return false;
      if (KEEPOPEN.test(text)) return false;
      const to = addressed(text);

      const ad0 = addresses(stripQuote(text))[0];
      if (!ad0 || stripQuote(text).slice(0, ad0.start).replace(/[\s*]/g, '')) return false;

      const named = [...stripQuote(text).matchAll(R('@' + NMS + '\\b', 'gi'))].map((x) => x[0].slice(1).toLowerCase().replace('lead', 'lead'));
      if (named.some((n) => !to.includes(n))) return false;
      return to.length > 0 && to.every((x) => released(String(from || '').toLowerCase(), x, text));
    }
    function emptyMsg(m, relayed) {
      if (!m || m.from === 'owner') return false;
      if (relayed) return relayed.speaker === 'runner' && !relayed.to && typeof relayed.text === 'string' && relayed.text.length < 600 && RUNNERNOTE.test(relayed.text.trim());
      return emptyNote(m.text, m.from);
    }
    window.ChatFold = { emptyNote, emptyMsg, part, released, addressed, open: new Set() };
  } catch (e) { console.error('fold', e); }
})();

(function () {
  try {

    function splitBlocks(text) {
      const lines = String(text).split('\n'), parts = []; let cur = [], open = -1;
      for (let i = 0; i < lines.length; i++) {
        if (/^\s*```[^`]*$/.test(lines[i])) {
          if (open < 0) { open = i; const keep = cur; cur = []; parts.push({ code: false, text: keep.join('\n'), hold: true }); }
          else { const inner = cur.join('\n'); cur = []; parts.push({ code: true, text: inner }); open = -1; }
        } else cur.push(lines[i]);
      }
      if (open >= 0) {
        const head = parts.pop(); const rest = lines.slice(open).join('\n');
        parts.push({ code: false, text: head.text ? head.text + '\n' + rest : rest });
      } else if (cur.length) parts.push({ code: false, text: cur.join('\n') });
      const out = parts.filter((p) => p.code || p.text !== '' ).map((p) => ({ code: p.code, text: p.text }));
      return out.length ? out : [{ code: false, text: String(text) }];
    }

    async function copyText(text, pre, deps) {
      const nav = deps.navigator, doc = deps.document;
      try { if (nav && nav.clipboard && nav.clipboard.writeText) { await nav.clipboard.writeText(text); return 'Copied'; } } catch (e) {   }
      let ok = false;
      try { const r = doc.createRange(); r.selectNodeContents(pre); const s = deps.getSelection(); s.removeAllRanges(); s.addRange(r); ok = !!doc.execCommand('copy'); } catch (e) { ok = false; }
      return ok ? 'Copied' : 'press Cmd+C';
    }

    function body(text, mk, deps) {
      const wrap = mk('div', 'msg-body');
      for (const p of splitBlocks(text)) {
        if (!p.code) { wrap.append(mk('pre', 'text', p.text)); continue; }
        const box = mk('div', 'codeblock'), pre = mk('pre', 'code', p.text), btn = mk('button', 'act copy-btn', 'Copy'), note = mk('span', 'copy-note', '');
        btn.type = 'button';
        btn.addEventListener('click', async () => { const m = await copyText(p.text, pre, deps); note.textContent = m; btn.textContent = 'Copy'; });
        box.append(pre, btn, note); wrap.append(box);
      }
      return wrap;
    }

    function selectionIn(sel, list) {
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return false;
      const n = sel.anchorNode, f = sel.focusNode;
      return !!((n && list.contains(n)) || (f && list.contains(f)));
    }
    const real = typeof document !== 'undefined' ? { navigator, document, getSelection: () => window.getSelection() } : null;
    window.ChatCopy = { splitBlocks, copyText, body: (text, mk) => body(text, mk, real), bodyWith: body, selectionIn };
  } catch (e) { console.error('copy support', e); }
})();

document.addEventListener('selectionchange', () => {
  if (!renderWaits) return;
  try { const sel = window.getSelection(); if (!window.ChatCopy.selectionIn(sel, $('messages'))) render(false); } catch (e) { renderWaits = false; }
});

(() => {
  try {
    const ANSWER = /^(?:yes|no|approve)(?![\w-])/i;
    const FOR = /^\s*for owner\s*:/i, AT = /(?<![\w.@-])@owner(?![\w-])/i;
    const MAXLINE = 300;
    const flat = (v, n) => String(v == null ? '' : v).replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, n);

    function replyLines(text) {
      if (typeof text !== 'string' || !(FOR.test(text) || AT.test(text))) return [];
      const out = [];
      const add = (raw) => { const t = String(raw).trim(); if (t && t.length <= MAXLINE && !/[\u0000-\u001f\u007f]/.test(t) && ANSWER.test(t) && !out.includes(t)) out.push(t); };
      const found = [];
      let m;
      const code = /`([^`\n]+)`/g;
      while ((m = code.exec(text))) found.push([m.index, m[1]]);
      const said = /\b(?:reply|replies|say|type|answer|write)\s+(?:with\s+)?(?:exactly\s+)?(?:\(?["“])([^"”\n]{1,300})["”]/gi;
      while ((m = said.exec(text))) found.push([m.index, m[1]]);
      found.sort((a, b) => a[0] - b[0]).forEach((f) => add(f[1]));
      return out;
    }

    function openAsks(messages, o) {
      const { user, agents, relayOf } = o;
      const pending = new Map(), rows = [];
      (messages || []).forEach((m) => {
        if (!m || typeof m.text !== 'string') return;
        if (m.from === user) { const t = agents.includes(m.to) ? m.to : null; if (t) pending.delete(t); return; }
        if (relayOf && relayOf(m)) return;
        if (m.to !== user || !agents.includes(m.from)) return;
        const lines = replyLines(m.text);
        pending.delete(m.from);
        if (lines.length) pending.set(m.from, { id: m.id, to: m.from, from: m.from, ts: m.ts, lines, about: flat(m.text.replace(FOR, ''), 110) });
      });
      for (const r of pending.values()) for (const line of r.lines) rows.push({ key: `${r.id}|${line}`, id: r.id, to: r.to, from: r.from, ts: r.ts, line, about: r.about });
      return rows.sort((a, b) => String(b.ts).localeCompare(String(a.ts)));
    }
    function openProposals(data, sent) {
      const items = data && Array.isArray(data.items) ? data.items : [];
      return items.filter((i) => i && i.status === 'open' && /^P\d{3,4}$/.test(String(i.id)) && !(sent && sent[i.id])).map((i) => ({
        key: `prop|${i.id}`, id: String(i.id), to: 'lead', from: 'lead', ts: '', line: `yes ${i.id}`, about: flat(`${i.id}: ${i.what || ''}`, 110), prop: true }));
    }
    window.ChatApprovals = { replyLines, openAsks, openProposals };
  } catch (e) { console.error('approvals support', e); }
})();
const approveSent = {};
const approveAsk = {};
const APPROVE_CONFIRM_MS = 6000;
let approvalsKey = null;
function approvalRows() {
  const A = window.ChatApprovals;
  if (!A) return [];
  const asks = A.openAsks(messages, { user: chatUser, agents, relayOf });
  const props = A.openProposals(proposalsData, propSent);
  return [...asks, ...props].filter((r) => !approveSent[r.key] && agents.includes(r.to)).slice(0, 12);
}
function renderApprovals(force) {
  try {
    const rows = approvalRows();
    const k = rows.map((r) => r.key).join('\n');
    if (!force && k === approvalsKey) return;
    approvalsKey = k;
    let box = $('approvals-box');
    if (!box) {
      const host = $('usage-box');
      if (!host || !host.parentNode) return;
      box = el('section'); box.id = 'approvals-box'; box.setAttribute('aria-label', 'Waiting for your yes');
      host.parentNode.insertBefore(box, host.nextSibling);
    }
    box.replaceChildren();
    box.hidden = rows.length === 0;
    if (!rows.length) return;
    box.append(el('h2', null, `Needs your yes (${rows.length})`));
    const ul = el('ul', 'ap-list');
    const shortLine = (r) => r.line;
    for (const r of rows) {
      const li = el('li', 'ap-item');
      li.append(el('div', 'ap-who', `${label(r.from)}${r.ts ? ' · ' + timeOf(r) : ''}`), el('div', 'ap-about', r.about));
      const b = el('button', 'ap-btn', shortLine(r));
      b.type = 'button'; b.title = `Sends exactly: ${r.line}`;
      let t = null;
      b.addEventListener('click', async () => {
        if (b.disabled) return;
        if (!approveAsk[r.key] || Date.now() - approveAsk[r.key] > APPROVE_CONFIRM_MS) {
          approveAsk[r.key] = Date.now(); b.classList.add('ap-confirm'); b.textContent = `Send to ${label(r.to)}: ${shortLine(r)}?`;
          t = setTimeout(() => { delete approveAsk[r.key]; b.classList.remove('ap-confirm'); b.textContent = shortLine(r); }, APPROVE_CONFIRM_MS + 50);
          return;
        }
        clearTimeout(t); delete approveAsk[r.key]; b.disabled = true;
        try {
          await api('/api/send', { to: r.to, text: r.line });
          approveSent[r.key] = true;
          if (r.prop) propSent[r.id] = 'yes';
          status(`sent to ${label(r.to)}: ${r.line}`);
          renderApprovals(true); load(true);
        } catch (e) { b.disabled = false; b.classList.remove('ap-confirm'); b.textContent = shortLine(r); status(`not sent: ${String(e && e.message).slice(0, 80)}`); }
      });
      li.append(b); ul.append(li);
    }
    box.append(ul);
  } catch (e) { console.error('approvals panel', e); }
}

