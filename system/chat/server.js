'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT || 7800);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = process.env.DATA_DIR || '/data';
const IN_DIR = process.env.IN_DIR || '/in';
const PASSWORD_FILE = process.env.PASSWORD_FILE || '/run/secrets/chat-password';
const VIEWER_PASSWORD_FILE = process.env.VIEWER_PASSWORD_FILE || '/run/secrets/chat-viewer-password';
const PUBLIC_DIR = path.join(__dirname, 'public');
const LOG_FILE = path.join(DATA_DIR, 'messages.jsonl');
const BACKLOG_FILE = path.join(DATA_DIR, 'backlog.jsonl');
const NOW_FILE = path.join(DATA_DIR, 'now.jsonl');
const PRIO_FILE = path.join(DATA_DIR, 'priorities.jsonl');
const PRIO_CURRENT = path.join(DATA_DIR, 'priorities-current.txt');
const USAGE_FILE = path.join(DATA_DIR, 'usage.json');
const MAX_USAGE = 64 * 1024;
const PROPOSALS_FILE = path.join(DATA_DIR, 'proposals.json');
const PROPOSALS_COPY = process.env.PROPOSALS_COPY || '/shared/chat-proposals.json';
const QUEUE_FILE = path.join(DATA_DIR, 'queue.json');

const LOCAL_FILE = path.join(DATA_DIR, 'local.jsonl');

const LIKES_FILE = path.join(DATA_DIR, 'likes.jsonl');
const REACTIONS = ['thumb', 'heart', 'laugh', 'not'];

const VOTES_FILE = path.join(DATA_DIR, 'votes.jsonl');
const DRAFT_MARKS_FILE = path.join(DATA_DIR, 'draft-marks.jsonl');
const draftMarks = require('./draft-marks');
const LF = require('./local-first');
const teamlog = require('./teamlog');
const mentionsLib = require('./mentions');
const TEAMLOG_FILE = path.join(DATA_DIR, 'team-log.jsonl');
const OWNER_INBOX_FILE = path.join(DATA_DIR, 'owner-inbox.json');

const PREFIX = /^\s*for owner\s*:/i;

function isForOwner(rec, agents) {
  return !!rec && typeof rec.text === 'string' && typeof rec.from === 'string' && agents.includes(rec.from) && PREFIX.test(rec.text);
}

function openInbox(file, writeAtomic) {
  let entries = [];
  let migrated = false;
  let existed = false;
  let error = null;
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const o = JSON.parse(raw);
    if (!o || !Array.isArray(o.entries)) throw new Error('no entries list');
    entries = o.entries.filter((e) => e && Number.isInteger(e.seq) && typeof e.id === 'string' && typeof e.text === 'string');
    existed = true; migrated = o.migrated === 'unread-backfill';
  } catch (e) {
    if (e.code !== 'ENOENT') error = `cannot read owner-inbox.json (${String((e && e.code) || (e && e.message) || e).slice(0, 80)})`;
  }
  const ids = new Set(entries.map((e) => e.id));
  let seq = entries.reduce((m, e) => Math.max(m, e.seq), 0);
  if (!existed) migrated = true;
  const save = () => writeAtomic(file, JSON.stringify(migrated ? { migrated: 'unread-backfill', entries } : { entries }, null, 1) + '\n');
  return {
    get error() { return error; },

    migrate() {
      if (error || migrated) return 0;
      const was = entries.map((e) => e.read);
      let n = 0; for (const e of entries) if (e.read) { e.read = false; n++; }
      migrated = true;
      try { save(); } catch (er) { entries.forEach((e, i) => { e.read = was[i]; }); migrated = false; return 0; }
      return n;
    },

    add(rec, agents) {
      if (error || !isForOwner(rec, agents) || ids.has(rec.id)) return false;
      const entry = { seq: seq + 1, id: rec.id, ts: rec.ts, from: rec.from, text: rec.text, read: false };
      entries.push(entry);
      try { save(); } catch (e) { entries.pop(); error = `cannot write owner-inbox.json (${String((e && e.code) || 'error').slice(0, 40)})`; return false; }
      seq += 1; ids.add(rec.id);
      return true;
    },

    backfill(recs, agents) {
      if (error) return 0;
      const list = recs.filter((r) => isForOwner(r, agents) && !ids.has(r.id)).sort((x, y) => String(x.ts).localeCompare(String(y.ts)));
      if (!list.length) return 0;
      const before = entries.length, seq0 = seq;
      for (const r of list) { seq += 1; ids.add(r.id); entries.push({ seq, id: r.id, ts: r.ts, from: r.from, text: r.text, read: false }); }
      try { save(); } catch (e) { entries.length = before; seq = seq0; list.forEach((r) => ids.delete(r.id)); error = `cannot write owner-inbox.json (${String((e && e.code) || 'error').slice(0, 40)})`; return 0; }
      return list.length;
    },

    view() {
      if (error) return { error };
      const list = entries.slice().sort((a, b) => b.seq - a.seq);
      return { unread: entries.filter((e) => !e.read).length, maxSeq: seq, entries: list };
    },

    markRead(upTo) {
      if (error) return { status: 500, body: { error } };
      if (!Number.isInteger(upTo) || upTo < 0) return { status: 400, body: { error: 'upTo must be a whole number' } };
      let n = 0;
      const was = entries.map((e) => e.read);
      for (const e of entries) if (e.seq <= upTo && !e.read) { e.read = true; n++; }
      if (n) { try { save(); } catch (er) { entries.forEach((e, i) => { e.read = was[i]; }); return { status: 500, body: { error: 'cannot write owner-inbox.json' } }; } }
      return { status: 200, body: { ok: true, marked: n, unread: entries.filter((e) => !e.read).length } };
    },
  };
}

const MENTIONS_READ_FILE = path.join(DATA_DIR, 'mentions-read.json');
const TEAMLOG_SEEN_FILE = path.join(DATA_DIR, 'teamlog-seen.json');
const LT = LF.thread;
const inboxLib = require('./inbox_parser');
const INBOX_DIR = process.env.INBOX_DIR || DATA_DIR;
const VOTES = ['good', 'bad', 'none'];
const MAX_BETTER = 500;
const MAX_VOTE_QUESTION = 500;

const IMAGE_DIR = path.join(DATA_DIR, 'images');
const MAX_IMAGE = 2 * 1024 * 1024;
const MAX_IMAGES_HOUR = 60;
const IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg' };
const IMAGE_PATH_RE = /^\/images\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(png|jpg)$/;
const LOCAL_ON = process.env.LOCAL_ANSWERS !== 'off';
const OLLAMA_URL = process.env.OLLAMA_URL || 'http://@HOST_IP@:@WINDOW_PORT@';
const LOCAL_MODEL = process.env.LOCAL_MODEL || '@LOCAL_MODEL@';
const KEEP_ALIVE = process.env.LOCAL_KEEP_ALIVE || '@LOCAL_KEEP@';
const EMBED_MODEL = 'nomic-embed-text';
const RECALL_INDEX = process.env.RECALL_INDEX || path.join(__dirname, 'recall-index.jsonl');

const RECALL_LINES = process.env.RECALL_LINES || path.join(__dirname, 'recall-lines.jsonl');
const LOCAL_TIMEOUT_MS = Number(process.env.LOCAL_TIMEOUT_MS || 90000);
const LOCAL_TOTAL_MS = Number(process.env.LOCAL_TOTAL_MS || 25000);
const MAX_LOCAL = 2000;
const MAX_LOCAL_QUEUE = 5;
const PASSAGES = 4;

const MIN_SCORE_DEFAULT = 0.60;
const MIN_SCORE = (process.env.LOCAL_MIN_SCORE || '').trim() !== '' && Number.isFinite(Number(process.env.LOCAL_MIN_SCORE))
  ? Number(process.env.LOCAL_MIN_SCORE) : MIN_SCORE_DEFAULT;
const NOT_IN_RECORD = 'Not in the record: no passage in the team record matches this well enough, so the local model was not asked.';

const GATE_ON = process.env.LOCAL_GATE === 'on';
const NOT_IN_PASSAGES = 'Not in the record: the local model found that the closest passages do not answer this, so it gave no answer.';

const SOFT_GATE_ON = !GATE_ON && process.env.LOCAL_SOFT_GATE === 'on';
const SOFT_SHOWN = 3;
const SOFT_EXCERPT = 300;
const NOT_SURE = 'Not sure this answers it: the local model found that the closest passages may not answer this, ' +
  'so it gave no answer. Closest passages from the record:';

const USER = 'owner';

const AGENT_RE = /^[a-z][a-z0-9-]{0,31}$/;
const RESERVED = ['owner', 'all'];
const TEAM = 'all';

function teamRecipients(text, agents) {
  const s = typeof text === 'string' ? text : '';
  if (/^\s*\[priorities from owner\]/i.test(s)) return agents.slice();
  const named = new Set();
  const re = /(^|[^A-Za-z0-9_.@-])@([A-Za-z][A-Za-z0-9-]*)(?![A-Za-z0-9_-])/g;
  let m;
  while ((m = re.exec(s))) {
    const n = currentRoster().idOf(m[2]);
    if (n === 'all') return agents.slice();
    if (agents.includes(n)) named.add(n);
  }
  if (agents.includes('lead')) named.add('lead');
  const out = agents.filter((a) => named.has(a));
  return out.length ? out : agents.slice();
}

const { Roster } = require('./public/roster.js');
const ROSTER_FILE = process.env.ROSTER_FILE || path.join(__dirname, 'team-roster.json');
let rosterNow = null, rosterMtime = -1;
function currentRoster() {
  try {
    const st = fs.statSync(ROSTER_FILE);
    if (st.mtimeMs !== rosterMtime) {
      rosterMtime = st.mtimeMs;
      rosterNow = Roster.fromJSON(JSON.parse(fs.readFileSync(ROSTER_FILE, 'utf8')));
    }
  } catch (e) {
    if (!rosterNow) { console.error(`FATAL: cannot use roster ${ROSTER_FILE}: ${e.message}`); process.exit(2); }
    if (e.code === 'ENOENT') { if (rosterMtime === -3) return rosterNow; rosterMtime = -3; }
    console.error(`roster: keeping the last good roster (${e.message})`);
  }
  return rosterNow;
}
currentRoster();
function parseAgents(raw) {
  if (raw === undefined) return currentRoster().participants();
  const names = raw.split(',');
  const seen = new Set();
  for (const n of names) {
    if (!AGENT_RE.test(n)) throw new Error(`bad agent name ${JSON.stringify(n)} (must match ${AGENT_RE})`);
    if (RESERVED.includes(n)) throw new Error(`agent name "${n}" is reserved`);
    if (seen.has(n)) throw new Error(`duplicate agent name "${n}"`);
    seen.add(n);
  }
  return names;
}
let AGENTS;
try {
  AGENTS = Object.freeze(parseAgents(process.env.AGENTS));
} catch (e) {
  console.error(`FATAL: cannot use AGENTS: ${e.message}`);
  process.exit(2);
}

const PERSONAS = Object.freeze({ press: 'maker' });
for (const [p, owner] of Object.entries(PERSONAS)) {
  if (!AGENT_RE.test(p) || RESERVED.includes(p) || AGENTS.includes(p) || currentRoster().has(p) || !AGENT_RE.test(owner)) {
    console.error(`FATAL: persona "${p}" is not allowed`);
    process.exit(2);
  }
}

function personaOf(agent, name) {
  for (const [p, owner] of Object.entries(PERSONAS)) {
    const rest = name.startsWith(`as-${p}-`) ? name.slice(p.length + 4) : '';
    if (owner === agent && /^[A-Za-z0-9]/.test(rest)) return p;
  }
  return null;
}
const MAX_TEXT = 8000;
const MAX_BODY = 32 * 1024;
const MAX_FILE = 64 * 1024;
const SETTLE_MS = 2000;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

const BACKLOG_NAME_RE = /^backlog-[A-Za-z0-9._-]{1,80}\.json$/;
const MAX_NEED = 500;
const MAX_DEFAULT = 300;
const MAX_ANSWER = 2000;

const NOW_NAME_RE = /^now-[A-Za-z0-9._-]{1,80}\.json$/;
const MAX_TASK = 200;

const MAX_PRIO_ITEMS = 20;
const MAX_PRIO_LEN = 200;
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/roster.js': ['roster.js', 'text/javascript; charset=utf-8'],
  '/avatars/press.svg': ['avatars/press.svg', 'image/svg+xml'],
};
const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; " +
    "img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

function loadPasswordHash() {
  const pw = fs.readFileSync(PASSWORD_FILE, 'utf8').replace(/\r?\n$/, '');
  if (pw.length < 12) throw new Error('password in password file is shorter than 12 characters');
  return crypto.createHash('sha256').update(pw, 'utf8').digest();
}

let VIEWER_HASH = null;
if (fs.existsSync(VIEWER_PASSWORD_FILE)) {
  const vpw = fs.readFileSync(VIEWER_PASSWORD_FILE, 'utf8').replace(/\r?\n$/, '');
  if (vpw.length < 12) { console.error('FATAL: viewer password is shorter than 12 characters'); process.exit(2); }
  VIEWER_HASH = crypto.createHash('sha256').update(vpw, 'utf8').digest();
}
// The owner may sign in with a name of their own as well as 'owner': one line in data/login-name.
let LOGIN = '';
try { LOGIN = fs.readFileSync(path.join(DATA_DIR, 'login-name'), 'utf8').trim(); } catch { /* not set */ }
if (!/^[A-Za-z0-9._-]{1,40}$/.test(LOGIN) || LOGIN === 'viewer') LOGIN = '';
let PW_HASH;
try {
  PW_HASH = loadPasswordHash();
} catch (e) {
  console.error(`FATAL: cannot use password file ${PASSWORD_FILE}: ${e.message}`);
  process.exit(2);
}

const messages = [];
const byId = new Map();
let logFd;
function openLog() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  let raw = '';
  try { raw = fs.readFileSync(LOG_FILE, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let m;
    try { m = JSON.parse(line); } catch { console.error('warning: skipped an unreadable line in messages.jsonl'); continue; }
    if (!m || typeof m.id !== 'string' || byId.has(m.id)) continue;
    messages.push(m);
    byId.set(m.id, m);
  }
  logFd = fs.openSync(LOG_FILE, 'a', 0o600);
  if (raw.length && !raw.endsWith('\n')) fs.writeSync(logFd, '\n');
}
function append(m) {
  const rec = { id: m.id, ts: m.ts || new Date().toISOString(), from: m.from, to: m.to, text: m.text };
  if (m.as) rec.as = m.as;
  if (m.group) rec.group = m.group;
  fs.writeSync(logFd, JSON.stringify(rec) + '\n');
  fs.fsyncSync(logFd);
  messages.push(rec);
  byId.set(rec.id, rec);
  try { if (inbox) inbox.add(rec, AGENTS); } catch (e) { console.error(`owner-inbox: ${String((e && e.message) || e).slice(0, 120)}`); }
  return rec;
}
let inbox = null;

const backlog = new Map();
let backlogFd;
function openBacklog() {
  let raw = '';
  try { raw = fs.readFileSync(BACKLOG_FILE, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let r;
    try { r = JSON.parse(line); } catch { console.error('warning: skipped an unreadable line in backlog.jsonl'); continue; }
    if (!r || typeof r.id !== 'string') continue;
    if (r.kind === 'add' && !backlog.has(r.id)) {
      backlog.set(r.id, { id: r.id, ts: r.ts, from: r.from, need: r.need, default: r.default, closed: null });
    } else if (r.kind === 'close' && backlog.has(r.id) && !backlog.get(r.id).closed) {
      backlog.get(r.id).closed = { ts: r.ts, by: r.by, answer: r.answer };
    }
  }
  backlogFd = fs.openSync(BACKLOG_FILE, 'a', 0o600);
  if (raw.length && !raw.endsWith('\n')) fs.writeSync(backlogFd, '\n');
}
function appendBacklog(rec) {
  fs.writeSync(backlogFd, JSON.stringify(rec) + '\n');
  fs.fsyncSync(backlogFd);
}
function addBacklog(id, from, need, dflt) {
  const rec = { kind: 'add', id, ts: new Date().toISOString(), from, need, default: dflt };
  appendBacklog(rec);
  backlog.set(id, { id, ts: rec.ts, from, need, default: dflt, closed: null });
}
function openItems() {
  return [...backlog.values()].filter((b) => !b.closed).map(({ closed, ...b }) => b);
}

function parseBacklogItem(text) {
  let o;
  try { o = JSON.parse(text); } catch { return { err: 'backlog file is not valid JSON' }; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { err: 'backlog file must be a JSON object' };
  const one = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
  const need = one(o.need);
  const dflt = one(o.default);
  if (!need || need.length > MAX_NEED) return { err: `"need" must be 1-${MAX_NEED} characters` };
  if (!dflt || dflt.length > MAX_DEFAULT) return { err: `"default" must be 1-${MAX_DEFAULT} characters` };
  return { need, dflt };
}

const now = new Map();
const nowTaken = new Set();
let nowFd;
function applyNow(r) {
  nowTaken.add(r.id);
  if (r.kind === 'set') now.set(r.who, { task: r.task, ts: r.ts });
  else now.delete(r.who);
}
function openNow() {
  let raw = '';
  try { raw = fs.readFileSync(NOW_FILE, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let r;
    try { r = JSON.parse(line); } catch { console.error('warning: skipped an unreadable line in now.jsonl'); continue; }
    if (!r || typeof r.id !== 'string' || typeof r.who !== 'string' || nowTaken.has(r.id)) continue;
    if ((r.kind === 'set' && typeof r.task === 'string') || r.kind === 'clear') applyNow(r);
  }
  nowFd = fs.openSync(NOW_FILE, 'a', 0o600);
  if (raw.length && !raw.endsWith('\n')) fs.writeSync(nowFd, '\n');
}

function parseNow(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { err: 'status must be a JSON object' };
  const keys = Object.keys(o);
  if (keys.length === 1 && keys[0] === 'clear' && o.clear === true) return { clear: true };
  if (keys.length !== 1 || keys[0] !== 'task' || typeof o.task !== 'string') {
    return { err: 'status must be exactly {"task": "..."} or {"clear": true}' };
  }
  const task = o.task.replace(/\s+/g, ' ').trim();
  if (!task || task.length > MAX_TASK) return { err: `"task" must be 1-${MAX_TASK} characters` };
  return { task };
}
function setNow(id, who, s) {
  const rec = s.clear ? { kind: 'clear', id, ts: new Date().toISOString(), who }
    : { kind: 'set', id, ts: new Date().toISOString(), who, task: s.task };
  fs.writeSync(nowFd, JSON.stringify(rec) + '\n');
  fs.fsyncSync(nowFd);
  applyNow(rec);
  return rec;
}

function nowList() {
  return [...AGENTS, USER].map((who) => ({ who, task: now.has(who) ? now.get(who).task : null, ts: now.has(who) ? now.get(who).ts : null }));
}

const STATES = ['idle', 'working', 'paused', 'unknown'];
const STATUS_STALE_S = 180;
const LOCAL_USE_FILE = process.env.LOCAL_USE_FILE || path.join(DATA_DIR, 'local-model-use.json');
function localUse() {
  try {
    const r = readRunnerFile(LOCAL_USE_FILE, 'local-model counts');
    if (!r.d) return null;
    const days = Object.keys(r.d).filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k)).sort();
    const day = days[days.length - 1];
    if (!day || !r.d[day] || typeof r.d[day] !== 'object' || Array.isArray(r.d[day])) return null;
    const members = {};
    for (const who of AGENTS) {
      const x = Object.prototype.hasOwnProperty.call(r.d[day], who) ? r.d[day][who] : null;
      const o = {};
      for (const k of ['runs', 'answers', 'lookups']) {
        const v = x && typeof x === 'object' && !Array.isArray(x) ? x[k] : 0;
        o[k] = Number.isInteger(v) && v >= 0 && v <= 99999 ? v : 0;
      }
      members[who] = o;
    }
    return { day, members };
  } catch { return null; }
}
function readRunnerFile(file, what) {
  let raw;
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > MAX_USAGE) return { status: 404, error: `no ${what}` };
    raw = fs.readFileSync(file, 'utf8');
  } catch { return { status: 404, error: `no ${what} yet` }; }
  let d;
  try { d = JSON.parse(raw); } catch { d = null; }
  if (!d || typeof d !== 'object' || Array.isArray(d)) return { status: 503, error: `${what} not readable right now` };
  return { d };
}

const COPY_SECRET_RE = /Authorization|BEGIN [A-Z ]*PRIVATE KEY|token=|password=|secret=|\bsk-[A-Za-z0-9]{16,}|\bgh[pousr]_[A-Za-z0-9]{20,}/i;
let lastCopyLog = '';
function logCopy(msg) {
  if (msg === lastCopyLog) return;
  lastCopyLog = msg;
  try { console.log(`[proposals-copy] path=${PROPOSALS_COPY} ${msg}`); } catch {   }
}
function copyProposals() {
  try {
    const st = fs.lstatSync(PROPOSALS_FILE);
    if (!st.isFile() || st.size > MAX_USAGE) { logCopy('skipped: source not a plain file or too big'); return; }
    const raw = fs.readFileSync(PROPOSALS_FILE, 'utf8');
    if (COPY_SECRET_RE.test(raw)) { fs.rmSync(PROPOSALS_COPY, { force: true }); logCopy('skipped: secret-like text in source, copy removed'); return; }
    if (fs.existsSync(PROPOSALS_COPY) && fs.readFileSync(PROPOSALS_COPY, 'utf8') === raw) { logCopy('ok: copy already identical'); return; }
    const tmp = `${PROPOSALS_COPY}.tmp`;
    fs.rmSync(tmp, { force: true });
    fs.writeFileSync(tmp, raw, { flag: 'wx', mode: 0o444 });
    fs.renameSync(tmp, PROPOSALS_COPY);
    logCopy(`ok: written ${raw.length} bytes`);
  } catch (e) { logCopy(`error: ${e && e.code ? e.code : 'unknown'}`); }
}
logCopy('configured (startup)');

const PROPOSALS_LOG = path.join(DATA_DIR, 'proposals-log.jsonl');
const PROPOSAL_TEXT_KEYS = ['what', 'why', 'done_when', 'source', 'fits', 'answer'];
function logProposals(d) {
  try {
    const seen = new Set();
    try {
      for (const line of fs.readFileSync(PROPOSALS_LOG, 'utf8').split('\n')) {
        if (!line) continue;
        try { const o = JSON.parse(line); seen.add(`${o.id}\t${o.text}`); } catch {   }
      }
    } catch {   }
    let out = '';
    for (const it of Array.isArray(d && d.items) ? d.items : []) {
      if (!it || typeof it !== 'object' || typeof it.id !== 'string' || !PROPOSAL_ID_RE.test(it.id)) continue;
      const text = PROPOSAL_TEXT_KEYS.map((k) => (typeof it[k] === 'string' ? `${k}: ${it[k]}` : '')).filter(Boolean).join('\n').slice(0, 4000);
      if (!text || COPY_SECRET_RE.test(text) || seen.has(`${it.id}\t${text}`)) continue;
      seen.add(`${it.id}\t${text}`);
      out += JSON.stringify({ id: it.id, status: typeof it.status === 'string' ? it.status.slice(0, 20) : '', logged: new Date().toISOString(), text }) + '\n';
    }
    if (out) fs.appendFileSync(PROPOSALS_LOG, out, { mode: 0o644 });
  } catch (e) { try { console.log(`[proposals-log] error: ${e && e.code ? e.code : 'unknown'}`); } catch {   } }
}

const PROPOSAL_ID_RE = /^P\d{3,4}$/;
const PROPOSAL_MAX_ITEMS = 200;
function cleanProposals(d) {
  const cap = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
  const items = [];
  for (const it of Array.isArray(d.items) ? d.items : []) {
    if (!it || typeof it !== 'object' || Array.isArray(it) || typeof it.id !== 'string' || !PROPOSAL_ID_RE.test(it.id)) continue;
    items.push({ id: it.id, status: cap(it.status, 20).toLowerCase() || 'unknown', area: cap(it.area, 60), size: cap(it.size, 20), who: cap(it.who, 60),
      what: cap(it.what, 600), why: cap(it.why, 600), done_when: cap(it.done_when, 600), source: cap(it.source, 200), fits: cap(it.fits, 200),
      answer: cap(it.answer, 300) });
    if (items.length >= PROPOSAL_MAX_ITEMS) break;
  }
  items.sort((a, b) => (a.status === 'open' ? 0 : 1) - (b.status === 'open' ? 0 : 1) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { updated: cap(d.updated, 40), items };
}
function isoOrNull(v) {
  const t = typeof v === 'number' ? v * 1000 : typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}
function roleOf(d, who) {
  const r = d && d.roles && typeof d.roles === 'object' ? d.roles[who] : null;
  return r && typeof r === 'object' && !Array.isArray(r) ? r : null;
}
function statusList() {
  const checked = Date.now();
  const files = [['queue.json', readRunnerFile(QUEUE_FILE, 'queue')], ['usage.json', readRunnerFile(USAGE_FILE, 'usage figures')]];
  const agents = AGENTS.map((who) => {
    const out = { who, state: 'unknown', detail: null, source: null, updated: null, age_s: null, since: null, last_run: null,
      queue_state: null, usage_busy: null, now_task: now.has(who) ? now.get(who).task : null, now_ts: now.has(who) ? now.get(who).ts : null };
    const q = files[0][1].d ? roleOf(files[0][1].d, who) : null;
    const u = files[1][1].d ? roleOf(files[1][1].d, who) : null;
    if (q && typeof q.state === 'string') out.queue_state = q.state.slice(0, 200);
    if (u && typeof u.busy === 'boolean') out.usage_busy = u.busy;
    if (u && typeof u.last === 'string') out.last_run = u.last.slice(0, 40);
    let src = null;
    if (out.queue_state !== null) src = 0; else if (out.usage_busy !== null) src = 1;
    if (src === null) { out.detail = 'no runner status for this agent'; return out; }
    const [name, r] = files[src];
    out.source = name;
    out.updated = isoOrNull(r.d.updated);
    out.age_s = out.updated ? Math.max(0, Math.round((checked - Date.parse(out.updated)) / 1000)) : null;
    if (src === 0) {

      const qs = out.queue_state.trim();
      out.state = /^idle\b/i.test(qs) ? 'idle' : /^paused\b/i.test(qs) ? 'paused' : 'working';
      out.detail = out.queue_state;
      out.since = isoOrNull(q.since);
    } else {
      out.state = out.usage_busy ? 'working' : 'idle';
      out.detail = out.usage_busy ? 'busy (usage.json)' : 'not busy (usage.json)';
    }
    if (out.age_s === null || out.age_s > STATUS_STALE_S) {
      out.detail = `runner file ${name} ${out.updated ? `not updated since ${out.updated}` : 'has no "updated" time'}; was: ${out.state}`;
      out.state = 'unknown';
    }
    return out;
  });
  return { checked: new Date(checked).toISOString(), stale_after_s: STATUS_STALE_S, agents };
}

function statusText(st) {
  const one = (v) => (v === null || v === undefined ? '-' : String(v).replace(/\s+/g, ' '));
  const lines = [`checked ${st.checked} (stale after ${st.stale_after_s} s)`];
  for (const a of st.agents) {
    lines.push(`${a.who}\t${a.state}\tupdated ${one(a.updated)} (${one(a.age_s)} s ago, ${one(a.source)})\tsince ${one(a.since)}` +
      `\tlast run ${one(a.last_run)}\tqueue "${one(a.queue_state)}"\tusage busy ${one(a.usage_busy)}` +
      `\tnote "${one(a.now_task)}" at ${one(a.now_ts)}`);
  }
  return lines.join('\n') + '\n';
}

const SNAPSHOT_JSON = path.join(DATA_DIR, 'sidebar-snapshot.json');
const SNAPSHOT_TXT = path.join(DATA_DIR, 'sidebar-snapshot.txt');
const THREAD_TXT = path.join(DATA_DIR, 'thread-snapshot.txt');
const SNAPSHOT_MIN_MS = Number.isFinite(Number(process.env.SNAPSHOT_MIN_MS)) && process.env.SNAPSHOT_MIN_MS !== '' ? Math.max(0, Number(process.env.SNAPSHOT_MIN_MS)) : 5000;
const SNAPSHOT_EVERY_MS = Math.max(5000, Number(process.env.SNAPSHOT_EVERY_MS) || 60000);
const SNAPSHOT_TZ = process.env.SNAPSHOT_TZ || 'UTC';

let snapshotAt = 0;
function snapLabel(a) { return currentRoster().label(a); }
function snapIsObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function snapNum(v) { return typeof v === 'number' && Number.isFinite(v) ? v : null; }
function snapUsd(v) { return snapNum(v) === null ? '$?' : `$${v.toFixed(2)}`; }
function snapCount(v) { return snapNum(v) === null ? '?' : String(Math.round(v)); }
function snapFmt(t, withDate) {
  const d = new Date(t);
  if (typeof t !== 'string' || Number.isNaN(d.getTime())) return '?';
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: SNAPSHOT_TZ, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(d).map((p) => [p.type, p.value]));
    return (withDate ? `${parts.year}-${parts.month}-${parts.day} ` : '') + `${parts.hour}:${parts.minute}`;
  } catch { return d.toISOString().slice(withDate ? 0 : 11, 16).replace('T', ' ') + 'Z'; }
}
const snapClock = (t) => snapFmt(t, false);
const snapWhen = (t) => snapFmt(t, true);
function snapStatusOf(st, who) {
  const a = snapIsObj(st) && Array.isArray(st.agents) ? st.agents.find((x) => snapIsObj(x) && x.who === who) : null;
  return a && STATES.includes(a.state) ? a : null;
}

const SNAP_ISO_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d/;
function snapQLabel(k) { return String(k).replace(/[_-]+/g, ' ').trim().slice(0, 40); }
function snapQText(v, depth) {
  if (v === null || v === undefined) return '-';
  if (typeof v === 'string') return SNAP_ISO_RE.test(v) ? snapClock(v) : v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.length ? v.slice(0, 3).map((x) => snapQText(x, depth + 1)).join('; ') + (v.length > 3 ? ` (+${v.length - 3})` : '') : 'none';
  if (depth >= 2) return '…';
  const parts = Object.entries(v).slice(0, 8).map(([k, x]) => `${snapQLabel(k)} ${snapQText(x, depth + 1)}`);
  return parts.length ? parts.join(', ') : '-';
}
function snapQueueLines(q) {
  const out = [];
  for (const [k, v] of Object.entries(q)) {
    if (k === 'updated' || k === 'note') continue;
    const label = snapQLabel(k);
    const items = Array.isArray(v) ? v : snapIsObj(v) && Object.values(v).some(snapIsObj) ? Object.entries(v) : null;
    if (!items) { out.push(`${label}: ${snapQText(v, 0)}`); continue; }
    out.push(Array.isArray(v) ? `${label} (${v.length})` : label);
    if (Array.isArray(v) && !v.length) { out.push('none'); continue; }
    for (const it of items.slice(0, 8)) out.push(Array.isArray(v) ? snapQText(it, 1) : `${snapQLabel(it[0])}: ${snapQText(it[1], 1)}`);
    if (items.length > 8) out.push(`… ${items.length - 8} more`);
  }
  const shown = out.slice(0, 40).map((t) => (t.length > 200 ? `${t.slice(0, 199)}…` : t));
  if (out.length > 40) shown.push(`… ${out.length - 40} more lines`);
  return shown;
}
function snapOne(s) { return String(s).replace(/\s+/g, ' ').trim(); }

function sidebarText(s) {
  const lines = [`sidebar snapshot ${s.written} (times below in ${SNAPSHOT_TZ}, like the page), trigger ${s.trigger}`];
  const u = s.usage;
  if (!snapIsObj(u)) lines.push(`Token spend: (box hidden: ${s.usage_error || 'no usage figures'})`);
  else {
    const today = snapIsObj(u.today) ? u.today : {};
    const hour = snapIsObj(u.hour) ? u.hour : {};
    const parts = [`Today ${snapUsd(today.usd)} · ${snapCount(today.runs)} runs · last hour ${snapUsd(hour.usd)}`];
    const r = snapIsObj(u.reading) && snapNum(u.reading.pct) !== null ? u.reading : null;
    if (r) parts.push(`your reading ${snapCount(r.pct)}% at ${snapClock(r.at)}` + (snapNum(r.estimate_pct) !== null ? `, est. now ~${snapCount(r.estimate_pct)}%` : ''));
    const roles = snapIsObj(u.roles) ? u.roles : {};
    for (const name of currentRoster().usageIds()) {
      const x = snapIsObj(roles[name]) ? roles[name] : null;
      if (!x) continue;
      const busy = (snapStatusOf(s.status, name) || {}).state === 'working';
      parts.push(`${busy ? '● ' : ''}${name}: ${snapCount(x.runs)} runs, ${snapUsd(x.usd)}`);
    }
    parts.push(`API-equivalent $, not a bill · updated ${snapClock(u.updated)}` + (typeof u.note === 'string' && u.note.trim() ? ` · ${u.note.trim().slice(0, 200)}` : ''));
    lines.push(`Token spend: ${parts.map(snapOne).join(' | ')}`);
  }
  const pr = s.priorities && Array.isArray(s.priorities.items) ? s.priorities.items : [];
  lines.push(`Priorities: ${pr.length ? pr.map((t, i) => `${i + 1}. ${snapOne(t)}`).join(' | ') + ` | set ${snapWhen(s.priorities.ts)}` : 'Nothing yet.'}`);
  if (!snapIsObj(s.queue)) lines.push(`Team queue: (box hidden: ${s.queue_error || 'no queue'})`);
  else {
    const q = s.queue;
    lines.push(`Team queue: ${[...snapQueueLines(q), `runner facts · updated ${snapClock(q.updated)}` +
      (typeof q.note === 'string' && q.note.trim() ? ` · ${q.note.trim().slice(0, 200)}` : '')].map(snapOne).join(' | ')}`);
  }
  const nowParts = s.now.map((n) => {
    if (AGENTS.includes(n.who)) {
      const a = snapStatusOf(s.status, n.who);
      const state = a ? a.state : 'unknown';
      let t = `${snapLabel(n.who)}: ${a && a.updated ? `${state} · updated ${snapClock(a.updated)}` : `${state} · no runner status`}`;
      if (n.task) t += `, last note: ${n.task}${n.ts ? ` (note set ${snapWhen(n.ts)})` : ''}`;
      return snapOne(t);
    }
    return snapOne(`${snapLabel(n.who)}: ${n.task || '—'}${n.ts ? ` (since ${snapWhen(n.ts)})` : ''}`);
  });
  lines.push(`Now: ${nowParts.join(' | ')}`);
  lines.push(`Waiting on you (${s.backlog.length}): ${s.backlog.length ? s.backlog.map((b) =>
    snapOne(`${snapLabel(b.from)}: ${b.need} (since ${snapWhen(b.ts)}; if no answer: ${b.default})`)).join(' | ') : 'Nothing waiting on you.'}`);
  return lines.join('\n') + '\n';
}
function sidebarData(trigger) {
  const u = readRunnerFile(USAGE_FILE, 'usage figures');
  const q = readRunnerFile(QUEUE_FILE, 'queue');
  return { written: new Date().toISOString(), trigger, tz: SNAPSHOT_TZ,
    status: statusList(), usage: u.d || null, usage_error: u.d ? null : u.error, queue: q.d || null, queue_error: q.d ? null : q.error,
    now: nowList(), priorities: prio, backlog: openItems() };
}
function writeAtomic(file, text) {
  const tmp = `${file}.tmp`;
  fs.rmSync(tmp, { force: true });
  fs.writeFileSync(tmp, text, { flag: 'wx', mode: 0o644 });
  fs.renameSync(tmp, file);
}
function writeSnapshot(trigger, force = false) {
  if (!force && Date.now() - snapshotAt < SNAPSHOT_MIN_MS) return;
  snapshotAt = Date.now();
  try {
    const s = sidebarData(trigger);
    writeAtomic(SNAPSHOT_JSON, JSON.stringify(s, null, 2) + '\n');
    writeAtomic(SNAPSHOT_TXT, sidebarText(s));
    writeAtomic(THREAD_TXT, threadText(30));
  } catch (e) { console.error(`warning: sidebar snapshot not written: ${e.message}`); }
}

let prio = { items: [], ts: null };
let prioFd;
function openPriorities() {
  let raw = '';
  try { raw = fs.readFileSync(PRIO_FILE, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let r;
    try { r = JSON.parse(line); } catch { console.error('warning: skipped an unreadable line in priorities.jsonl'); continue; }
    if (!r || r.kind !== 'set' || !Array.isArray(r.items) || !r.items.every((x) => typeof x === 'string')) continue;
    prio = { items: r.items, ts: r.ts };
  }
  prioFd = fs.openSync(PRIO_FILE, 'a', 0o600);
  if (raw.length && !raw.endsWith('\n')) fs.writeSync(prioFd, '\n');
  if (prio.ts) writePrioCurrent();
}

function parsePriorities(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { err: 'expected a JSON object' };
  const keys = Object.keys(o);
  if (keys.length !== 1 || keys[0] !== 'items' || !Array.isArray(o.items)) return { err: 'expected exactly {"items": [...]}' };
  if (o.items.length > MAX_PRIO_ITEMS) return { err: `at most ${MAX_PRIO_ITEMS} lines` };
  const items = [];
  for (const x of o.items) {
    const t = typeof x === 'string' ? x.replace(/\s+/g, ' ').trim() : '';
    if (!t || t.length > MAX_PRIO_LEN) return { err: `each line must be 1-${MAX_PRIO_LEN} characters` };
    items.push(t);
  }
  return { items };
}
function prioText() {
  const head = `Priorities set by owner at ${prio.ts}`;
  return prio.items.length ? `${head}\n${prio.items.map((t, i) => `${i + 1}. ${t}`).join('\n')}` : `${head}\n(the list is empty)`;
}

function writePrioCurrent() {
  const tmpFile = `${PRIO_CURRENT}.tmp`;
  fs.writeFileSync(tmpFile, prioText() + '\n', { mode: 0o600 });
  fs.renameSync(tmpFile, PRIO_CURRENT);
}
function setPriorities(items) {
  const rec = { kind: 'set', id: `v-${crypto.randomUUID()}`, ts: new Date().toISOString(), by: USER, items };
  fs.writeSync(prioFd, JSON.stringify(rec) + '\n');
  fs.fsyncSync(prioFd);
  prio = { items, ts: rec.ts };
  writePrioCurrent();
  return rec;
}

const likes = new Map();
let likesFd;
function likeKey(id, who, kind) { return `${id}\n${who}\n${kind}`; }
function applyLike(r) {
  if (!r || typeof r.id !== 'string' || typeof r.who !== 'string' || !REACTIONS.includes(r.kind) || typeof r.on !== 'boolean') return;
  const k = likeKey(r.id, r.who, r.kind);
  if (r.on) likes.set(k, { id: r.id, who: r.who, kind: r.kind }); else likes.delete(k);
}
function openLikes() {
  let raw = '';
  try { raw = fs.readFileSync(LIKES_FILE, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let r;
    try { r = JSON.parse(line); } catch { console.error('warning: skipped an unreadable line in likes.jsonl'); continue; }
    applyLike(r);
  }
  likesFd = fs.openSync(LIKES_FILE, 'a', 0o600);
  if (raw.length && !raw.endsWith('\n')) fs.writeSync(likesFd, '\n');
}

function setLike(id, kind, on) {
  if (likes.has(likeKey(id, USER, kind)) === on) return false;
  const rec = { ts: new Date().toISOString(), id, who: USER, kind, on };
  fs.writeSync(likesFd, JSON.stringify(rec) + '\n');
  fs.fsyncSync(likesFd);
  applyLike(rec);
  return true;
}

function likesView() {
  const out = Object.create(null);
  for (const l of likes.values()) {
    const m = out[l.id] || (out[l.id] = Object.create(null));
    (m[l.kind] || (m[l.kind] = [])).push(l.who);
  }
  return out;
}

const LIKED_KINDS = ['thumb', 'heart', 'laugh'];
function speakerOf(m) { const r = relayOf(m); return r ? r.speaker : m.as || m.from; }
function likedData() {
  const view = likesView();
  const index = new Map(messages.map((m, i) => [m.id, i]));
  const liked = []; const not = []; const karma = Object.create(null);
  for (const id of Object.keys(view)) {
    const m = byId.get(id);
    if (!m || !index.has(id)) continue;
    const kinds = REACTIONS.filter((k) => Array.isArray(view[id][k]) && view[id][k].length);
    const who = speakerOf(m);
    const r = relayOf(m);
    const line = String(r ? r.text : m.text).replace(/\s+/g, ' ').trim();
    const e = { n: index.get(id) + 1, id, ts: m.ts, who, to: m.group ? 'all' : m.to, kinds, line: line.length > 120 ? `${line.slice(0, 119)}…` : line };
    const pos = kinds.some((k) => LIKED_KINDS.includes(k));
    if (pos) liked.push(e);
    if (kinds.includes('not')) not.push(e);
    if (who === USER) continue;
    const c = karma[who] || (karma[who] = { liked: 0, not: 0 });
    if (pos) c.liked++;
    if (kinds.includes('not')) c.not++;
  }
  const newest = (a, b) => b.n - a.n;
  return { liked: liked.sort(newest), not: not.sort(newest), karma };
}

function likedText(d, n) {
  const counts = (key) => Object.entries(d.karma).filter(([, c]) => c[key]).sort((a, b) => b[1][key] - a[1][key] || (a[0] < b[0] ? -1 : 1)).map(([w, c]) => `${w} ${c[key]}`).join(', ') || 'none';
  const row = (e) => `#${e.n} ${e.ts} ${e.who} -> ${e.to} [${e.kinds.join(',')}]: ${e.line}`;
  const lines = [`liked messages per agent (read-only, never acts on agents): ${counts('liked')} · not this: ${counts('not')}`];
  lines.push(`liked (${d.liked.length}, newest first):`, ...d.liked.slice(0, n).map(row));
  lines.push(`not this (${d.not.length}, newest first):`, ...d.not.slice(0, n).map(row));
  return lines.join('\n') + '\n';
}

const votes = new Map();
let votesFd;
function applyVote(r) {
  if (!r || typeof r.answer !== 'string' || typeof r.who !== 'string' || !VOTES.includes(r.vote)) return;
  const k = `${r.answer}\n${r.who}`;
  const better = validBetter(r.better);
  if (r.vote === 'none' && !better) votes.delete(k);
  else votes.set(k, better ? { vote: r.vote, better } : { vote: r.vote });
}
function openVotes() {
  let raw = '';
  try { raw = fs.readFileSync(VOTES_FILE, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let r;
    try { r = JSON.parse(line); } catch { console.error('warning: skipped an unreadable line in votes.jsonl'); continue; }
    applyVote(r);
  }
  votesFd = fs.openSync(VOTES_FILE, 'a', 0o600);
  if (raw.length && !raw.endsWith('\n')) fs.writeSync(votesFd, '\n');
}

function validBetter(b) {
  if (!b || typeof b !== 'object') return null;
  if (typeof b.file === 'string' && typeof b.lines === 'string') return { file: b.file, lines: b.lines };
  if (typeof b.text === 'string' && b.text) return { text: b.text };
  return null;
}

const BETTER_REF_RE = /^([\w./-]+):(\d+(?:-\d+)?)$/;
function parseBetter(v) {
  if (v === undefined || v === null) return { ok: true, better: null };
  if (typeof v !== 'string') return { ok: false };
  const t = v.replace(/\s+/g, ' ').trim();
  if (!t) return { ok: true, better: null };
  if (t.length > MAX_BETTER) return { ok: false };
  const m = BETTER_REF_RE.exec(t);
  return { ok: true, better: m ? { file: m[1], lines: m[2] } : { text: t } };
}

function questionOf(re) {
  const m = byId.get(re) || messages.find((x) => x.group === re);
  return m ? String(m.text).slice(0, MAX_VOTE_QUESTION) : '';
}
function setVote(l, vote, better) {
  const k = `${l.id}\n${USER}`;
  const cur = votes.get(k) || { vote: 'none' };
  if (cur.vote === vote && JSON.stringify(cur.better || null) === JSON.stringify(better)) return false;
  const sc = Array.isArray(l.scores) ? l.scores : [];
  const passages = (Array.isArray(l.sources) ? l.sources : []).map((s, i) => ({
    file: s.file, lines: s.lines, rank: i + 1, score: typeof sc[i] === 'number' ? sc[i] : null }));
  const rec = { ts: new Date().toISOString(), who: USER, answer: l.id, re: l.re, vote, question: questionOf(l.re), passages };
  if (better) rec.better = better;
  fs.writeSync(votesFd, JSON.stringify(rec) + '\n');
  fs.fsyncSync(votesFd);
  applyVote(rec);
  return true;
}
function voteOf(answerId) { return votes.get(`${answerId}\n${USER}`) || null; }

function dislikeToVote(replyId) {
  const dm = draftStore && draftStore.get(replyId);
  if (!dm || (dm.mark !== 'used' && dm.mark !== 'corrected')) return null;
  const l = local.find((x) => x.id === dm.answer);
  if (!l || typeof l.text !== 'string' || l.error) return null;
  const cur = voteOf(l.id);
  const changed = setVote(l, 'bad', (cur && cur.better) || null);
  return { answer: l.id, vote: 'bad', changed };
}

const local = [];
const localRe = new Set();
const localQueue = [];
let localFd;
function openLocal() {
  let raw = '';
  try { raw = fs.readFileSync(LOCAL_FILE, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let r;
    try { r = JSON.parse(line); } catch { console.error('warning: skipped an unreadable line in local.jsonl'); continue; }
    if (!r || typeof r.re !== 'string' || localRe.has(r.re)) continue;
    localRe.add(r.re);
    if (!r.none) local.push(r);
  }
  localFd = fs.openSync(LOCAL_FILE, 'a', 0o600);
  if (raw.length && !raw.endsWith('\n')) fs.writeSync(localFd, '\n');
}
function appendLocal(re, fields) {
  const rec = { id: `l-${crypto.randomUUID()}`, ts: new Date().toISOString(), re, model: LOCAL_MODEL, ...fields };
  fs.writeSync(localFd, JSON.stringify(rec) + '\n');
  fs.fsyncSync(localFd);
  localRe.add(re);
  if (!rec.none) local.push(rec);
  return rec;
}

function appendLocalOrNone(re, fields) {
  if (LF.isNoDraft(fields)) { const n = LF.noDraftRecord(`l-${crypto.randomUUID()}`, re, fields && fields.why); fs.writeSync(localFd, JSON.stringify({ ...n, ts: new Date().toISOString(), model: LOCAL_MODEL }) + '\n'); fs.fsyncSync(localFd); localRe.add(re); return null; }
  const rec = appendLocal(re, fields);

  const ids = (typeof re === 'string' && re.startsWith('g-')) ? messages.filter((m) => m.group === re).map((m) => m.id) : [];
  for (const a of LF.aliasRecords(rec, ids, localRe)) { fs.writeSync(localFd, JSON.stringify(a) + '\n'); localRe.add(a.re); local.push(a); }
  fs.fsyncSync(localFd);
  return rec;
}

function localList() {
  const withVote = local.map((l) => { const v = voteOf(l.id); return v ? { ...l, myVote: v } : l; });
  return withVote.concat(localQueue.map((q) => ({ re: q.re, pending: true, model: LOCAL_MODEL })));
}

const ACK_RE = /^(ok(ay)?|k|thanks?( you)?|thx|ty|yes|no|good|great|nice|cool|fine|done|\u{1F44D})[\s.!]*$/iu;
function wantsLocal(text) {
  const t = text.trim();
  return t.length >= 8 && !ACK_RE.test(t);
}
function queueLocal(re, to, text) {
  if (!LOCAL_ON || !wantsLocal(text) || localRe.has(re)) return;
  if (localQueue.length >= MAX_LOCAL_QUEUE) { appendLocal(re, { error: 'skipped: the local model is busy with earlier messages' }); return; }
  localQueue.push({ re, to, text });
  if (localQueue.length === 1) runLocal();
}

async function runLocal() {
  while (localQueue.length) {
    const q = localQueue[0];
    const t0 = Date.now();
    let fields;
    try { fields = await answerLocally(q); }
    catch (e) { fields = { error: `local model not reachable or failed: ${String((e && e.message) || e).slice(0, 200)}` }; }
    fields.ms = Date.now() - t0;
    try { appendLocalOrNone(q.re, fields); } catch (e) { console.error('local.jsonl write failed', e); }
    localQueue.shift();
  }
}

let recallRows = null;
function loadRecall() {
  if (recallRows) return recallRows;
  recallRows = [];
  let raw = '';
  try { raw = fs.readFileSync(RECALL_INDEX, 'utf8'); } catch { return recallRows; }
  for (const line of raw.split('\n')) {
    if (!line) continue;
    try {
      const r = JSON.parse(line);
      if (r && typeof r.file === 'string' && typeof r.text === 'string' && Array.isArray(r.vec)) recallRows.push(r);
    } catch {   }
  }
  console.log(`local answers: ${recallRows.length} recall passages loaded`);
  loadLines(recallRows);
  return recallRows;
}

const linesOf = (t) => t.replace(/<!--[\s\S]*?-->/g, '').split('\n').map((s) => s.trim()).filter((s) => s.length >= 30);

function loadLines(rows) {

  const wanted = new Set();
  for (const r of rows) for (const l of linesOf(r.text)) wanted.add(l);
  const byText = new Map();
  let fd;
  try { fd = fs.openSync(RECALL_LINES, 'r'); } catch { console.log('local answers: no line vectors, whole-passage scoring'); return; }
  try {
    const BLOCK = 4 * 1024 * 1024;
    const buf = Buffer.allocUnsafe(BLOCK);
    let carry = Buffer.alloc(0);
    const take = (b) => {
      if (!b.length) return;
      try {
        const s = b.toString('utf8');

        const x = JSON.parse(s);
        if (x && typeof x.t === 'string' && Array.isArray(x.vec) && wanted.has(x.t)) byText.set(x.t, Float32Array.from(x.vec));
      } catch {   }
    };
    for (;;) {
      const n = fs.readSync(fd, buf, 0, BLOCK, null);
      if (n <= 0) break;
      let chunk = carry.length ? Buffer.concat([carry, buf.subarray(0, n)]) : buf.subarray(0, n);
      let start = 0, nl;
      while ((nl = chunk.indexOf(10, start)) !== -1) { take(chunk.subarray(start, nl)); start = nl + 1; }
      carry = Buffer.from(chunk.subarray(start));
    }
    take(carry);
  } catch {   }
  finally { try { fs.closeSync(fd); } catch {   } }
  let withLines = 0, missing = 0;
  for (const r of rows) {
    const vs = [];
    for (const l of linesOf(r.text)) { const v = byText.get(l); if (v) vs.push(v); else missing++; }
    if (vs.length) { r.lineVecs = vs; withLines++; }
  }
  console.log(`local answers: ${byText.size} line vectors; ${withLines} passages also scored by their best line; ${missing} lines without a vector`);
}
async function ollama(api, body, ms) {
  const r = await fetch(OLLAMA_URL + api, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(ms),
  });
  if (!r.ok) throw new Error(`Ollama ${api}: HTTP ${r.status}`);
  return r.json();
}

async function passagesFor(text, left = () => 30000) {
  const rows = loadRecall();
  if (!rows.length) { const e = []; e.top = e.cos = -Infinity; e.empty = true; return e; }
  const j = await ollama('/api/embed', { model: EMBED_MODEL, input: ['search_query: ' + text.slice(0, 2000)] }, Math.max(500, Math.min(30000, left())));
  const v = j && Array.isArray(j.embeddings) && j.embeddings[0];
  if (!Array.isArray(v)) throw new Error('Ollama /api/embed: no vector');
  let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n) || 1;
  const words = [...new Set(text.toLowerCase().match(/[a-z0-9][a-z0-9._-]{2,}/g) || [])];

  const nums = [...new Set(text.match(/(?<![0-9])[0-9]{3}(?![0-9])/g) || [])];
  const scored = rows.map((r) => {
    let d = 0; for (let i = 0; i < r.vec.length && i < v.length; i++) d += r.vec[i] * v[i];

    let best = d;
    if (r.lineVecs) for (const lv of r.lineVecs) { let e = 0; for (let i = 0; i < lv.length && i < v.length; i++) e += lv[i] * v[i]; if (e > best) best = e; }
    const low = (r.file + ' ' + r.text).toLowerCase();
    const hits = words.filter((w) => low.includes(w)).length;
    const name = path.basename(r.file);
    const numHit = nums.some((x) => new RegExp(`(^|[^0-9])${x}([^0-9]|$)`).test(name)) ? 0.15 : 0;
    const bonus = (words.length ? 0.05 * hits / words.length : 0) + numHit;
    return { r, cos: d / n, score: best / n + bonus, old: d / n + bonus };
  }).sort((a, b) => b.score - a.score);

  const mem = new Map();
  for (const r of rows) if (r.file.startsWith('memory/builder/')) mem.set(r.file.slice(13) + '\n' + r.text, r);
  const per = new Map(), seen = new Set(), out = [];
  out.scores = [];
  for (const s of scored) {
    const base = s.r.file.replace(/^memory\/builder\//, '');
    const key = base + '\n' + s.r.text;
    if (seen.has(key) || (per.get(base) || 0) >= 2) continue;
    seen.add(key); per.set(base, (per.get(base) || 0) + 1);
    out.push(mem.get(key) || s.r);
    out.scores.push(s.score);
    if (out.length >= PASSAGES) break;
  }

  let oldTop = -Infinity, oldCos = -Infinity;
  for (const s of scored) if (s.old > oldTop) { oldTop = s.old; oldCos = s.cos; }
  out.top = oldTop;
  out.cos = oldCos;
  out.rankTop = scored.length ? scored[0].score : -Infinity;
  return out;
}

const recordOn = () => process.env.TEAM_RECORD !== 'off' && MEMORY_URL !== '';
const embedMany = async (texts, ms = 30000) => {
  const j = await ollama('/api/embed', { model: EMBED_MODEL, input: texts }, ms);
  const vs = j && Array.isArray(j.embeddings) ? j.embeddings : [];
  return vs.map((v) => { let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n) || 1; return v.map((x) => x / n); });
};
let recordStore = null;
async function recordFor(text, left = () => 30000) {
  if (!recordOn()) return null;
  recordStore = recordStore || LF.openRecord({ base: MEMORY_URL, embed: (t) => embedMany(t, 60000), log: (m) => console.log('local answers: ' + m) });
  const st = await recordStore.get();
  if (!st) return null;
  const [qv] = await embedMany(['search_query: ' + text.slice(0, 2000)], Math.max(500, Math.min(30000, left())));
  if (!Array.isArray(qv)) return null;
  return LF.rankRecord(text, qv, st.pieces, st.vecs);
}

function citeOf(r) {
  const s = (x) => (typeof x === 'string' && x.trim() ? x.trim().slice(0, 80) : null);
  const c = { file: r.file, lines: s(r.lines) || '' };
  if (s(r.date)) c.date = s(r.date);
  if (s(r.commit)) c.commit = s(r.commit);
  return c;
}

function gatePrompt(text, ps) {
  const ctx = ps.map((r, i) => `[${i + 1}] ${r.file}:${r.lines || ''}\n${LF.passageText(r)}`).join('\n\n');
  return 'Below are passages from a team record and a question. Do the passages contain the answer to the question? ' +
    'Reply with exactly one word: YES or NO.\n\n' + `Passages:\n${ctx}\n\nQuestion:\n${text.slice(0, 2000)}\n\nReply (YES or NO):`;
}

async function gateCheck(text, ps) {
  const j = await ollama('/api/generate', {
    model: LOCAL_MODEL, prompt: gatePrompt(text, ps), stream: false, keep_alive: KEEP_ALIVE, options: { temperature: 0, num_predict: 4, num_ctx: LF.NUM_CTX },
  }, LOCAL_TIMEOUT_MS);
  const raw = j && typeof j.response === 'string' ? j.response.trim() : '';
  const w = (raw.match(/[a-z]+/i) || [''])[0].toLowerCase();
  return { verdict: w === 'yes' ? 'yes' : w === 'no' ? 'no' : 'unclear', raw: raw.replace(/\s+/g, ' ').slice(0, 40) };
}

function scoresOf(ps, n) {
  const sc = Array.isArray(ps.scores) ? ps.scores : [];
  return Array.from({ length: n }, (_, i) => (typeof sc[i] === 'number' && Number.isFinite(sc[i]) ? Math.round(sc[i] * 1e4) / 1e4 : null));
}
function citeText(c) {
  return `${c.file}:${c.lines}` + (c.date ? `, ${c.date}` : '') + (c.commit ? `, commit ${c.commit}` : '');
}

function notSure(ps) {
  const top = ps.slice(0, SOFT_SHOWN);
  const cites = top.map(citeOf);
  const body = top.map((r, i) => {
    const t = r.text.replace(/\s+/g, ' ').trim();
    return `[${i + 1}] ${citeText(cites[i])}\n${t.length > SOFT_EXCERPT ? t.slice(0, SOFT_EXCERPT) + '…' : t}`;
  }).join('\n\n');
  return { text: `${NOT_SURE}\n\n${body}`, sources: cites, scores: scoresOf(ps, top.length), unsure: true, why: 'gate-no' };
}

const USED_QUOTE = 200;
const STOP_WORDS = new Set(('the and for are was were with that this from not but has have had his her its into than then ' +
  'they them their there what when which who whom why how all any can did does done each only also just about after ' +
  'before over under more most some such very will would should could may might one two our out you your yes passage ' +
  'passages record team answer according mentioned says said').split(' '));
function contentWords(t) {
  return new Set((String(t).toLowerCase().match(/[a-z0-9][a-z0-9:._-]*[a-z0-9]/g) || [])
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w)));
}

const NUM_RE = /(?<![\w:/.-])\d+(?:[:/.]\d+)*(?![\w:/-])/g;
function numsOf(t) { return [...new Set(String(t).match(NUM_RE) || [])]; }
function hasNum(x, text) { return new RegExp(`(?<![\\d:/.])${x.replace(/[.]/g, '\\.')}(?![\\d:/])`).test(text); }
function bestPart(passage, aw, nums = []) {
  const parts = String(passage).split(/\n+|(?<=[.!?])\s+/).map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
  let best = null, bestN = 0;
  for (const x of parts) {
    let n = 0; for (const w of contentWords(x)) if (aw.has(w)) n++;
    for (const x2 of nums) if (hasNum(x2, x)) n += 2;
    if (n > bestN) { best = x; bestN = n; }
  }
  return best;
}
function bestSentence(passage, aw, nums) {
  const best = bestPart(passage, aw, nums);
  if (!best) return '(answer words not found in this passage)';
  return '"' + (best.length > USED_QUOTE ? best.slice(0, USED_QUOTE) + '…' : best) + '"';
}

const WEAK_MIN = 0.5;

const KEY_FILLER = new Set(('stated state states file files named called written wrote note notes noted document ' +
  'documents listed shown show shows').split(' '));
function stem(w) { return w.length > 5 ? w.replace(/(ing|ed|es|s)$/, '') : w; }
function stems(t) { return new Set([...contentWords(t)].map(stem)); }
function keyWords(answer, question) {

  const a = String(answer).replace(/\[\d+(?:\s*,\s*\d+)*\]/g, ' ').replace(/\S+\/\S+/g, (m) => (/[a-z]/i.test(m) ? ' ' : m))
    .replace(/\bcommit\s+[0-9a-f]{7,}\b/gi, ' ').replace(/\(mtime\)/g, ' ');
  const q = stems(question);
  const words = [...new Set([...contentWords(a)].filter((w) => !KEY_FILLER.has(w)).map(stem))].filter((w) => !q.has(w) && !/^[0-9:._-]+$/.test(w));

  const nums = numsOf(a).filter((x) => !String(question).includes(x));
  return words.concat(nums.map((x) => '#' + x));
}

function answerNums(answer) {
  return numsOf(String(answer).replace(/\[\d+(?:\s*,\s*\d+)*\]/g, ' ').replace(/\S+\/\S+/g, (m) => (/[a-z]/i.test(m) ? ' ' : m))).filter((x) => x.length >= 2);
}
function hasKey(w, textStems, text) {
  if (w.startsWith('#')) return hasNum(w.slice(1), text);
  if (textStems.has(w)) return true;

  return /\.[a-z0-9]{1,5}$/.test(w) && w.length >= 6 && [...textStems].some((t) => t.endsWith('-' + w) || t.endsWith('_' + w));
}
function weakReason(answer, question, ps, shown) {
  const key = keyWords(answer, question);
  if (!key.length) return 'the answer has no words of its own, only a citation';
  const aw = contentWords(answer), nums = answerNums(answer);
  const qText = shown.map((k) => bestPart(ps[k - 1].text, aw, nums) || '').join('\n');
  const quoted = stems(qText);
  const found = key.filter((w) => hasKey(w, quoted, qText));
  if (found.length / key.length < WEAK_MIN) {
    return `only ${found.length} of ${key.length} answer words are in the quote${shown.length > 1 ? 's' : ''}`;
  }

  const qw = [...stems(question)];
  if (qw.length && !qw.some((w) => quoted.has(w))) return `the quote${shown.length > 1 ? 's share' : ' shares'} no word with the question`;
  const has = ps.map((r) => { const s = stems(r.text); return key.filter((w) => hasKey(w, s, r.text)).length; });
  if (shown.length < ps.length) {
    const best = Math.max(...shown.map((k) => has[k - 1]));
    const other = has.findIndex((n, i) => n > best && !shown.includes(i + 1));
    if (other >= 0) return `the answer's words fit uncited [${other + 1}] ${ps[other].file} better`;
  } else {
    const top = has.indexOf(Math.max(...has));
    const c = citeOf(ps[top]);

    if ((!c.commit || /no commit/.test(c.commit)) && !/^FINDINGS-[\d-]+\.md$/.test(ps[top].file)) return `closest passage is ${ps[top].file}, a workspace file, not archived`;
  }
  return '';
}
function usedBlock(answer, ps, question = '') {
  const cited = [];
  for (const m of String(answer).matchAll(/\[(\d+(?:\s*,\s*\d+)*)\]/g)) {
    for (const x of m[1].split(',')) {
      const n = Number(x.trim());
      if (n >= 1 && n <= ps.length && !cited.includes(n)) cited.push(n);
    }
  }
  cited.sort((a, b) => a - b);
  const ranks = cited.length ? cited : ps.map((_, i) => i + 1);
  const aw = contentWords(answer), nums = answerNums(answer);
  const lines = ranks.map((k) => {
    const r = ps[k - 1], c = citeOf(r);
    const sc = ps.scores && typeof ps.scores[k - 1] === 'number' ? ps.scores[k - 1].toFixed(2) : '?';
    const commit = !c.commit || /no commit/.test(c.commit) ? 'not archived' : 'commit ' + c.commit;
    return `rank ${k} (score ${sc}) ${c.file}:${c.lines}` + (c.date ? ', ' + c.date : '') + `, ${commit}: ` +
      bestSentence(r.text, aw, nums);
  });
  const weak = weakReason(answer, question, ps, ranks);
  const head = weak ? `weak: check the quote (${weak}). ${cited.length ? 'Cited:' : 'Passages seen:'}`
    : cited.length ? 'Used:' : 'Used: no citation in answer, passages seen';
  return head + '\n' + lines.join('\n');
}

const REPO_INDEX = (() => { const e = (process.env.REPO_INDEX || '').trim(); if (e) return e === 'off' ? '' : e; const f = path.join(DATA_DIR, 'repo-index.sqlite'); return fs.existsSync(f) ? f : ''; })();
let kanbanCache = null;
const MEMORY_URL = (process.env.MEMORY_URL === undefined ? 'http://memory:8090' : process.env.MEMORY_URL).trim();
async function tasksRaw() {
  if (process.env.TASKS_PASSAGES === '0') return '';
  try { return fs.readFileSync(path.join(INBOX_DIR, 'TASKS.md'), 'utf8'); } catch { return LF.memoryFile(MEMORY_URL, 'shared/TASKS.md'); }
}

async function stateAnswer(text, raw, left = () => LOCAL_TIMEOUT_MS) {
  const r = await LF.answerState(text, raw, async (req) => {
    const j = await ollama('/api/chat', { model: LOCAL_MODEL, stream: false, keep_alive: KEEP_ALIVE, format: req.format, messages: req.messages, options: { temperature: 0, num_predict: 10, num_ctx: LF.NUM_CTX } }, Math.max(500, Math.min(LOCAL_TIMEOUT_MS, left())));
    return j && j.message && typeof j.message.content === 'string' ? j.message.content : '';
  });
  if (!r) return null;
  const date = new Date().toISOString().slice(0, 10);
  const sources = (r.rows.length ? r.rows : LF.parseTasks(raw).slice(0, 1)).map((x) => citeOf({ file: 'TASKS.md', lines: `${x.n}`, date, commit: 'live file, not archived' }));
  return { text: QUICK_MARK + r.text, sources, state: true };
}
const QUICK_MARK = 'Quick first answer from the task list:\n';

async function answerLocally(q) {
  const t0 = Date.now(), left = () => LOCAL_TOTAL_MS - (Date.now() - t0);
  let timer;
  const late = new Promise((res) => { timer = setTimeout(() => res({ text: '', sources: [], unsure: true, why: 'timeout' }), LOCAL_TOTAL_MS); });
  try { return await Promise.race([answerLocallyWithin(q, left), late]); } finally { clearTimeout(timer); }
}
async function answerLocallyWithin(q, left) {
  if (LF.asksNothing(q.text)) return { text: '', sources: [], refused: true, why: 'nothing-to-say' };
  const raw = await tasksRaw();
  const sa = await stateAnswer(q.text, raw, left); if (sa) return sa;
  let ps = await passagesFor(q.text, left);
  const tp = raw ? LF.tasksPassages(q.text, raw, { date: new Date().toISOString().slice(0, 10) }) : [];
  const mp = LF.collapseMemory(await LF.memoryPassages(MEMORY_URL, q.text, { k: 12, timeoutMs: Math.max(500, Math.min(4000, left() - 1500)) }));
  const rp = LF.repoPassages(q.text, REPO_INDEX);
  if (rp.length) mp.push(...rp.map((x) => ({ ...x, foundBy: 'words' })));
  const lift = tp.length || mp.some((x) => /words/.test(x.foundBy));
  if (lift) { const m = LF.mergePassages(tp, [...mp, ...ps.slice()], 4); m.scores = []; m.top = Math.max(Number(ps.top) || 0, MIN_SCORE); m.empty = false; ps = m; }
  let rec = null; try { rec = await recordFor(q.text, left); } catch (e) { console.error('team record failed', e && e.message); }
  if (rec && rec.length) { const m = LF.mergeRecordByScore(Object.assign(ps.slice(), { scores: ps.scores }), rec, 4); const oldTop = Number(ps.top); m.top = Math.max(Math.max(...rec.slice(0, 2).map((x) => x.cos)), Number.isFinite(oldTop) ? oldTop : -Infinity); m.empty = false; ps = m; }

  if (!ps.empty && !(ps.top >= MIN_SCORE)) return { text: NOT_IN_RECORD, sources: [], refused: true, why: 'below-cutoff' };
  let gateYes = false;
  if (GATE_ON && ps.length) {
    let g = null;
    try { g = await gateCheck(q.text, ps); } catch {   }
    if (g && g.verdict === 'no') return { text: NOT_IN_PASSAGES, sources: [], refused: true, why: 'gate-no' };
    gateYes = !!(g && g.verdict === 'yes');
  }
  if (SOFT_GATE_ON && ps.length) {
    let g = null;
    try { g = await gateCheck(q.text, ps); } catch {   }
    if (g && g.verdict === 'no') return notSure(ps);
    gateYes = !!(g && g.verdict === 'yes');
  }
  const cites = ps.map(citeOf);
  const ctx = ps.map((r, i) => `[${i + 1}] ${citeText(cites[i])}\n${LF.passageText(r)}`).join('\n\n');
  const prompt = LF.buildPrompt(q.to === TEAM ? 'the whole team' : q.to, ctx, q.text);
  const j = await ollama('/api/generate', {
    model: LOCAL_MODEL, prompt, stream: false, keep_alive: KEEP_ALIVE, options: { temperature: 0.2, num_predict: 300, num_ctx: LF.NUM_CTX },
  }, Math.max(500, Math.min(LOCAL_TIMEOUT_MS, left())));
  const reply = j && typeof j.response === 'string' ? j.response.trim().slice(0, MAX_LOCAL) : '';
  if (!reply) return { error: 'the local model gave an empty answer' };
  const text = LF.isNoneAnswer(reply) ? reply : LF.stripTrailingNone(reply);
  if (!text || LF.isNoneAnswer(text)) return { text: '', sources: [], unsure: true, why: 'model-none', seen: cites };

  if (gateYes) return { text: text + '\n\n' + usedBlock(text, ps, q.text), sources: cites, scores: scoresOf(ps, cites.length) };
  return { text, sources: cites, scores: scoresOf(ps, cites.length) };
}

const DECISION_RE = /^(yes|no)\s+(P\d{3,4})(?![A-Za-z0-9])/i;
const MAX_REASON = 300;
const DECISION_DUP_MS = 60 * 1000;
function decisionLine(text) {
  const t = String(text).trim();
  const m = DECISION_RE.exec(t);
  if (!m) return null;
  if (m[1].toLowerCase() === 'yes') return { word: 'yes', id: m[2] };
  const rest = t.slice(m[0].length);
  const r = /^\s*:?\s*([\s\S]*)$/.exec(rest);
  const reason = r ? r[1].trim() : '';
  if (!reason) return { err: `a "no" needs a reason: no ${m[2]} <reason, 1-${MAX_REASON} characters>` };
  if (reason.length > MAX_REASON) return { err: `the reason is longer than ${MAX_REASON} characters` };
  if (/[\r\n]/.test(reason)) return { err: 'the reason must be one line' };
  return { word: 'no', id: m[2], reason };
}
function findRecentDecision(text) {
  const t = String(text).trim(), now = Date.now();
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (now - Date.parse(m.ts) > DECISION_DUP_MS) break;
    if (m.from === USER && m.to === 'lead' && String(m.text).trim() === t) return m;
  }
  return null;
}

const skipped = new Set();

const SKIPPED_FILE = path.join(DATA_DIR, 'skipped-files.jsonl');
const oneLine = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, n);
(function loadSkipped() {
  let raw = '';
  try { raw = fs.readFileSync(SKIPPED_FILE, 'utf8'); } catch { return; }
  for (const l of raw.split('\n')) { try { const r = JSON.parse(l); if (r && typeof r.id === 'string') skipped.add(r.id); } catch {   } }
})();
function recordSkipped(id, why) {
  try { fs.appendFileSync(SKIPPED_FILE, JSON.stringify({ ts: new Date().toISOString(), id: oneLine(id, 200), why: oneLine(why, 120) }) + '\n', { mode: 0o600 }); }
  catch (e) { console.error(`cannot write ${SKIPPED_FILE}: ${e.code || e.message}`); }
}
function skip(id, why) {
  if (!skipped.has(id)) { skipped.add(id); console.error(`skipped ${id}: ${why}`); recordSkipped(id, why); }
}
function readReply(file) {
  const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;
  const fd = fs.openSync(file, flags);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { err: 'not a regular file' };
    if (st.size === 0) return { wait: true };
    if (st.size > MAX_FILE) return { err: `larger than ${MAX_FILE} bytes` };
    const age = Date.now() - st.mtimeMs;
    if (age < SETTLE_MS && age > -SETTLE_MS) return { wait: true };
    const buf = Buffer.alloc(st.size);
    let off = 0;
    while (off < st.size) {
      const n = fs.readSync(fd, buf, off, st.size - off, off);
      if (n === 0) break;
      off += n;
    }
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, off)); }
    catch { return { err: 'not valid UTF-8' }; }
    text = text.trim();
    if (!text) return { err: 'empty after trimming' };
    return { text, mtimeMs: st.mtimeMs };
  } finally {
    fs.closeSync(fd);
  }
}
let draftStore;
function ingest() {
  for (const agent of AGENTS) {
    const dir = path.join(IN_DIR, agent);
    let names;
    try { names = fs.readdirSync(dir); } catch { continue; }
    names.sort();
    for (const name of names) {
      if (!NAME_RE.test(name)) {

        if (!name.startsWith('.')) skip(`${agent}/${name}`, 'bad file name');
        continue;
      }
      const id = `${agent}/${name}`;
      const isBacklog = BACKLOG_NAME_RE.test(name);
      const isNow = NOW_NAME_RE.test(name);
      if (byId.has(id) || backlog.has(id) || nowTaken.has(id) || skipped.has(id)) continue;
      let r;
      try {
        const lst = fs.lstatSync(path.join(dir, name));
        if (lst.isSymbolicLink()) { skip(id, 'symlink'); continue; }
        if (!lst.isFile()) { skip(id, 'not a regular file'); continue; }
        r = readReply(path.join(dir, name));
      } catch (e) { skip(id, e.code || e.message); continue; }
      if (r.wait) continue;
      if (r.err) { skip(id, r.err); continue; }
      if (isBacklog) {

        const b = parseBacklogItem(r.text);
        if (b.err) { skip(id, b.err); continue; }
        addBacklog(id, agent, b.need, b.dflt);
        continue;
      }
      if (isNow) {

        let o;
        try { o = JSON.parse(r.text); } catch { skip(id, 'status file is not valid JSON'); continue; }
        const s = parseNow(o);
        if (s.err) { skip(id, s.err); continue; }
        setNow(id, agent, s);
        continue;
      }

      const dm = draftMarks.parseMark(r.text);
      if (dm && draftStore) {
        const w = draftStore.record({ answer: dm.answer, reply: id, agent, mark: dm.mark });
        if (w.ok && dm.text) r = { ...r, text: dm.text };
      }

      append({ id, from: agent, to: USER, text: r.text, as: personaOf(agent, name), ts: replyTs(r.mtimeMs) });
    }
  }
}

const TS_MAX_BACK_MS = 15 * 60 * 1000;
function replyTs(mtimeMs, now = Date.now()) {
  if (!Number.isFinite(mtimeMs)) return new Date(now).toISOString();
  return new Date(Math.min(now, Math.max(now - TS_MAX_BACK_MS, mtimeMs))).toISOString();
}

const INGEST_EVERY_MS = 5000;
function ingestSafe() { try { ingest(); } catch (e) { console.error('ingest timer: ' + String((e && e.message) || e).slice(0, 200)); } }

let failWindow = Date.now();
let failCount = 0;
function checkAuth(req) {
  const h = req.headers.authorization || '';
  if (!h.startsWith('Basic ')) return null;
  const dec = Buffer.from(h.slice(6).trim(), 'base64').toString('utf8');
  const i = dec.indexOf(':');
  if (i < 0) return null;
  const user = dec.slice(0, i);
  const got = crypto.createHash('sha256').update(dec.slice(i + 1), 'utf8').digest();
  const adminOk = crypto.timingSafeEqual(got, PW_HASH);
  const viewerOk = VIEWER_HASH ? crypto.timingSafeEqual(got, VIEWER_HASH) : false;
  if (adminOk && (user === USER || (LOGIN && user === LOGIN))) return 'admin';
  if (viewerOk && user === 'viewer') return 'viewer';
  return null;
}
function tooManyFailures() {
  if (Date.now() - failWindow > 60000) { failWindow = Date.now(); failCount = 0; }
  return failCount >= 20;
}

function mentionRows() {
  return mentionsLib.compute(messages, { user: USER, agents: AGENTS, relayOf, readIds: mentionsLib.readState(MENTIONS_READ_FILE) });
}
function mentionsSummary() {
  try { return mentionsLib.summary(mentionRows()); } catch (e) { console.error(`mentions: ${e.message}`); return { total: 0, listed: 0, by_thread: {} }; }
}
function send(res, status, body, type = 'application/json; charset=utf-8', extra = {}) {
  if (res.imageLog && body && typeof body === 'object' && !Buffer.isBuffer(body) && typeof body.error === 'string') res.imageLog.why = body.error;
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': type, 'Content-Length': Buffer.byteLength(data), ...extra });
  res.end(data);
}
function readJson(req) {
  return new Promise((resolve, reject) => {
    const tooLarge = () => Object.assign(new Error('body too large'), { status: 413 });
    if (Number(req.headers['content-length'] || 0) > MAX_BODY) { reject(tooLarge()); return; }
    let size = 0;
    let over = false;
    const parts = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) over = true; else parts.push(c);
    });
    req.on('end', () => {
      if (over) { reject(tooLarge()); return; }
      try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8'))); }
      catch { reject(Object.assign(new Error('invalid JSON'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function postAllowed(req) {
  const ct = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (ct !== 'application/json') return [415, 'Content-Type must be application/json'];
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return [403, 'cross-site request refused'];
  const origin = req.headers.origin;
  if (origin && origin !== `http://${req.headers.host}`) return [403, 'cross-origin request refused'];
  return null;
}

function readRaw(req, max) {
  return new Promise((resolve, reject) => {
    const tooLarge = () => Object.assign(new Error(`image larger than ${max / 1024 / 1024} MB`), { status: 413 });
    if (Number(req.headers['content-length'] || 0) > max) { reject(tooLarge()); return; }
    let size = 0;
    let over = false;
    const parts = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > max) over = true; else parts.push(c);
    });
    req.on('end', () => { if (over) reject(tooLarge()); else resolve(Buffer.concat(parts)); });
    req.on('error', reject);
  });
}

function imageKind(buf) {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  return null;
}
const imageTimes = [];

function watchImagePost(req, res) {
  const rec = { why: '', stored: null };
  res.imageLog = rec;
  const clean = (v, n) => String(v).replace(/[^\x20-\x7e]/g, '?').slice(0, n);
  res.on('close', () => {
    const status = res.headersSent ? res.statusCode : 'aborted';
    const ct = req.headers['content-type'] ? clean(req.headers['content-type'], 60) : 'none';
    const size = rec.stored !== null ? `${rec.stored} bytes stored` : `content-length ${req.headers['content-length'] ? clean(req.headers['content-length'], 12) : 'none'}`;
    console.log(`image upload ${new Date().toISOString()}: ${status}, ${size}, type ${ct}${rec.why ? `, ${clean(rec.why, 100)}` : ''}`);
  });
}
function validText(t) {
  return typeof t === 'string' && t.trim().length > 0 && t.length <= MAX_TEXT;
}
function threadAgent(m) {
  return AGENTS.includes(m.from) ? m.from : m.to;
}

const RELAY_ID_RE = /^lead\/[^/]+\.md$/;
const RELAY_HEAD_RE = /^([a-z][a-z0-9-]{0,31}) -> ([a-z][a-z0-9-]{0,31}):[ \t]*\r?\n/;
function relayOf(m) {
  if (!m || m.from !== 'lead' || typeof m.id !== 'string' || !RELAY_ID_RE.test(m.id) || typeof m.text !== 'string') return null;
  const h = RELAY_HEAD_RE.exec(m.text);
  if (h && AGENTS.includes(h[1])) return { speaker: h[1], to: h[2], text: m.text.slice(h[0].length) };
  if (/^runner:\s/.test(m.text)) return { speaker: 'runner', to: null, text: m.text.replace(/^runner:\s*/, '') };
  return null;
}

function shownCount() {
  const groups = new Set();
  let n = 0;
  for (const m of messages) { if (!m.group) n++; else if (!groups.has(m.group)) { groups.add(m.group); n++; } }
  return n;
}

function threadText(n) {
  const firstOf = new Map();
  for (const m of messages) if (m.group && !firstOf.has(m.group)) firstOf.set(m.group, m);
  const shown = [];
  messages.forEach((m, i) => { if (!m.group || firstOf.get(m.group) === m) shown.push([i + 1, m]); });
  const one = (t) => String(t).replace(/\s+/g, ' ').trim();
  const pic = (name) => ((currentRoster().get(name) || {}).avatar && fs.existsSync(path.join(PUBLIC_DIR, 'avatars', `${name}.svg`)) ? ` [picture ${name}.svg]` : '');

  const lines = [`team chat, "All" view, last ${Math.min(n, shown.length)} of ${shown.length} messages (${messages.length} records: a team message is stored once per participant, shown once; written ${new Date().toISOString()})`];
  for (const [num, m] of shown.slice(-n)) {
    const r = relayOf(m);
    const face = r ? r.speaker : m.as || m.from;
    const who = r ? (r.to ? `${r.speaker} -> ${r.to} (relayed by runner)` : 'runner') : m.as ? `${m.as} (via ${m.from}) -> ${m.to}` : `${m.from} -> ${m.group ? 'all' : m.to}`;
    const body = one(r ? r.text : m.text);
    lines.push(`#${num} ${m.ts} ${who}${pic(face)}: ${body.length > 200 ? `${body.slice(0, 199)}…` : body}`);
  }
  return lines.join('\n') + '\n';
}

let localStore = null, localOnline = null;
function localThread() {
  if (localStore) return localStore;
  localStore = LT.open({
    dataDir: DATA_DIR,
    chat: LT.ollamaChat({ url: OLLAMA_URL, model: LOCAL_MODEL, keepAlive: KEEP_ALIVE, timeoutMs: LOCAL_TIMEOUT_MS }),
    embed: (texts) => embedMany(texts, 20000),
    questionsFetch: () => LF.memoryFile(MEMORY_URL, 'shared/knowledge/local-questions.md', { timeoutMs: 3000 }),
    questionsFile: process.env.LOCAL_QUESTIONS_FILE || undefined,
    passages: async (text) => { const ps = await passagesFor(text, () => 4000); return ps.top >= MIN_SCORE ? ps.slice(0, 3) : []; },
    tasks: async () => { const t = await tasksRaw(); return String(t || '').split('\n').filter((l) => /^[-*]\s*\[ \]/.test(l.trim())).join('\n'); },
  });
  localOnline = LT.netProbe();
  return localStore;
}
async function handle(req, res) {
  if (tooManyFailures()) return send(res, 429, { error: 'too many failed logins, wait a minute' });
  const role = checkAuth(req);
  if (!role) {
    failCount++;
    return send(res, 401, { error: 'authentication required' }, undefined,
      { 'WWW-Authenticate': 'Basic realm="team chat", charset="UTF-8"' });
  }

  if (role === 'viewer' && req.method !== 'GET' && req.method !== 'HEAD') return send(res, 403, { error: 'read-only login' });
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;

  if (p.startsWith('/api/local/')) {
    if (role === 'viewer') return send(res, 403, { error: 'read-only login' });
    try {
      const store = localThread();
      if (await LT.route({ req, res, p, store, online: localOnline, guard: postAllowed, readJson, send, headers: SECURITY_HEADERS })) return;
    } catch (e) { console.error('local thread', e); if (!res.headersSent) return send(res, 500, { error: 'local thread failed' }); res.end(); return; }
  }

  const av = req.method === 'GET' ? /^\/avatars\/([a-z][a-z0-9-]{0,31})\.svg$/.exec(p) : null;
  if (av && (currentRoster().get(av[1]) || {}).avatar && fs.existsSync(path.join(PUBLIC_DIR, 'avatars', `${av[1]}.svg`))) {
    return send(res, 200, fs.readFileSync(path.join(PUBLIC_DIR, 'avatars', `${av[1]}.svg`)), 'image/svg+xml');
  }
  if (req.method === 'GET' && STATIC[p]) {
    const [file, type] = STATIC[p];
    return send(res, 200, fs.readFileSync(path.join(PUBLIC_DIR, file)), type);
  }

  const im = req.method === 'GET' ? IMAGE_PATH_RE.exec(p) : null;
  if (im) {
    const file = path.join(IMAGE_DIR, `${im[1]}.${im[2]}`);
    let buf;
    try {
      const st = fs.lstatSync(file);
      if (!st.isFile() || st.size > MAX_IMAGE) return send(res, 404, { error: 'no such image' });
      buf = fs.readFileSync(file);
    } catch { return send(res, 404, { error: 'no such image' }); }
    return send(res, 200, buf, im[2] === 'png' ? 'image/png' : 'image/jpeg',
      { 'Content-Disposition': 'inline', 'Cache-Control': 'private, max-age=86400, immutable' });
  }

  if (req.method === 'POST' && p === '/api/image') {
    const ct = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    const ext = IMAGE_TYPES[ct];
    if (!ext) return send(res, 415, { error: 'Content-Type must be image/png or image/jpeg' });
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') return send(res, 403, { error: 'cross-site request refused' });
    const origin = req.headers.origin;
    if (origin && origin !== `http://${req.headers.host}`) return send(res, 403, { error: 'cross-origin request refused' });
    const t = Date.now();
    while (imageTimes.length && t - imageTimes[0] > 3600000) imageTimes.shift();
    if (imageTimes.length >= MAX_IMAGES_HOUR) return send(res, 429, { error: `at most ${MAX_IMAGES_HOUR} images per hour` });
    const buf = await readRaw(req, MAX_IMAGE);
    if (!buf.length) return send(res, 400, { error: 'empty image' });
    if (imageKind(buf) !== ext) return send(res, 400, { error: `the file is not a ${ext.toUpperCase()} image` });
    const id = crypto.randomUUID();
    fs.mkdirSync(IMAGE_DIR, { recursive: true, mode: 0o755 });
    fs.writeFileSync(path.join(IMAGE_DIR, `${id}.${ext}`), buf, { flag: 'wx', mode: 0o644 });
    imageTimes.push(t);
    if (res.imageLog) res.imageLog.stored = buf.length;
    return send(res, 200, { url: `/images/${id}.${ext}`, bytes: buf.length });
  }
  if (req.method === 'GET' && p === '/api/messages') {
    ingest();

    if (url.searchParams.get('format') === 'text') {
      const n = Math.min(200, Math.max(1, Number.parseInt(url.searchParams.get('n'), 10) || 30));
      return send(res, 200, threadText(n), 'text/plain; charset=utf-8');
    }
    writeSnapshot('page');

    const threadMsgs = url.searchParams.get('all') === '1' ? messages : messages.flatMap((m, i) => (relayOf(m) ? [] : [{ ...m, num: i + 1 }]));
    return send(res, 200, { user: USER, agents: AGENTS, roster: currentRoster().toJSON(), messages: threadMsgs, backlog: openItems(), now: nowList(), priorities: prio, local: localList(), likes: likesView(), mentions: mentionsSummary() });
  }

  if (req.method === 'GET' && (p === '/api/usage' || p === '/api/queue')) {
    const [file, what] = p === '/api/usage' ? [USAGE_FILE, 'usage figures'] : [QUEUE_FILE, 'queue'];
    const r = readRunnerFile(file, what);
    writeSnapshot('page');

    if (r.d && p === '/api/usage') { const l = readRunnerFile(path.join(DATA_DIR, 'limits.json'), 'limits'); r.d.limits = l.d || null; }

    if (r.d && p === '/api/usage') r.d.local_use = localUse();
    return r.d ? send(res, 200, r.d) : send(res, r.status, { error: r.error });
  }

  if (p === '/api/mentions' || p === '/api/mentions/read') {
    if (req.method === 'GET' && p === '/api/mentions') {
      ingest();
      return send(res, 200, mentionsLib.list(mentionRows(), { unreadOnly: url.searchParams.get('unread') === '1', limit: url.searchParams.get('limit') }));
    }
    if (req.method === 'POST' && p === '/api/mentions/read') {
      const refused = postAllowed(req);
      if (refused) return send(res, refused[0], { error: refused[1] });
      const b = await readJson(req);
      ingest();
      const r = mentionsLib.markRead(mentionRows(), MENTIONS_READ_FILE, b, writeAtomic);
      return send(res, r.status, r.body);
    }
  }

  if (p === '/api/owner-inbox' || p === '/api/owner-inbox/read') {
    if (req.method === 'GET' && p === '/api/owner-inbox') {
      ingest();
      const v = inbox.view();
      return send(res, v.error ? 500 : 200, v);
    }
    if (req.method === 'POST' && p === '/api/owner-inbox/read') {
      const refused = postAllowed(req);
      if (refused) return send(res, refused[0], { error: refused[1] });
      const b = await readJson(req);
      const r = inbox.markRead(b && b.upTo);
      return send(res, r.status, r.body);
    }
  }

  if (p === '/api/teamlog' || p === '/api/teamstatus' || p === '/api/teamlog/seen') {
    const all = () => teamlog.merged(teamlog.readFileEntries(TEAMLOG_FILE), teamlog.oldEntries(messages, relayOf));
    if (req.method === 'GET' && p === '/api/teamlog') {
      const r = teamlog.page(all(), teamlog.readSeen(TEAMLOG_SEEN_FILE), { before: url.searchParams.get('before'), limit: url.searchParams.get('limit') });
      return send(res, r.status, r.body);
    }
    if (req.method === 'GET' && p === '/api/teamstatus') {
      const r = teamlog.status(all(), (n) => AGENTS.includes(n));
      return send(res, r.status, r.body);
    }
    if (req.method === 'POST' && p === '/api/teamlog/seen') {
      const refused = postAllowed(req);
      if (refused) return send(res, refused[0], { error: refused[1] });
      const b = await readJson(req);
      const r = teamlog.markSeen(all(), TEAMLOG_SEEN_FILE, b && typeof b === 'object' ? b.id : undefined, writeAtomic);
      return send(res, r.status, r.body);
    }
  }

  if (req.method === 'GET' && p === '/api/proposals') {
    const r = readRunnerFile(PROPOSALS_FILE, 'proposals');
    if (!r.d) return send(res, r.status, { error: r.error });
    copyProposals();
    logProposals(r.d);
    return send(res, 200, cleanProposals(r.d));
  }

  if (req.method === 'GET' && p === '/api/kanban') {
    if (!kanbanCache || Date.now() - kanbanCache.at > 15000) kanbanCache = { at: Date.now(), v: await LF.kanbanLoad(MEMORY_URL) };
    const q = String(url.searchParams.get('q') || '').slice(0, 200).trim();
    const v = kanbanCache.v.ok && q ? { ...kanbanCache.v, q, match: await LF.kanbanSearch(MEMORY_URL, q) } : kanbanCache.v;
    return send(res, v.ok ? 200 : 503, v);
  }
  if (req.method === 'GET' && p === '/api/inbox') {
    return send(res, 200, inboxLib.inboxData([
      { name: 'FOR-OWNER', path: path.join(INBOX_DIR, 'FOR-OWNER.md') },
      { name: 'TASKS', path: path.join(INBOX_DIR, 'TASKS.md') },
    ]));
  }

  if (req.method === 'GET' && p === '/api/liked') {
    const d = likedData();
    if (url.searchParams.get('format') === 'text') {
      const n = Math.min(200, Math.max(1, parseInt(url.searchParams.get('n'), 10) || 30));
      return send(res, 200, likedText(d, n), 'text/plain; charset=utf-8');
    }
    return send(res, 200, d);
  }

  if (req.method === 'GET' && p === '/api/status') {
    const st = statusList();
    writeSnapshot('page');
    if (url.searchParams.get('format') === 'text') return send(res, 200, statusText(st), 'text/plain; charset=utf-8');
    return send(res, 200, st);
  }

  if (req.method === 'POST' && p === '/api/now') {
    const refused = postAllowed(req);
    if (refused) return send(res, refused[0], { error: refused[1] });
    const s = parseNow(await readJson(req));
    if (s.err) return send(res, 400, { error: s.err });
    setNow(`v-${crypto.randomUUID()}`, USER, s);
    return send(res, 200, { now: nowList() });
  }

  if (req.method === 'POST' && p === '/api/priorities') {
    const refused = postAllowed(req);
    if (refused) return send(res, refused[0], { error: refused[1] });
    const pr = parsePriorities(await readJson(req));
    if (pr.err) return send(res, 400, { error: pr.err });
    setPriorities(pr.items);
    const group = `g-${crypto.randomUUID()}`;
    const text = `[priorities from owner]\n${prioText()}`;
    for (const a of AGENTS) append({ id: `v-${crypto.randomUUID()}`, from: USER, to: a, text, group });
    return send(res, 200, { priorities: prio, group });
  }
  if (req.method === 'POST' && (p === '/api/send' || p === '/api/forward')) {
    const refused = postAllowed(req);
    if (refused) return send(res, refused[0], { error: refused[1] });
    const body = await readJson(req);
    if (!body || typeof body !== 'object') return send(res, 400, { error: 'expected a JSON object' });
    const toAll = p === '/api/send' && body.to === TEAM;
    if (!toAll && !AGENTS.includes(body.to)) {
      return send(res, 400, { error: `"to" must be one of: ${AGENTS.join(', ')}${p === '/api/send' ? `, ${TEAM}` : ''}` });
    }

    if (p === '/api/send') {
      if (!validText(body.text)) return send(res, 400, { error: `text must be 1-${MAX_TEXT} characters` });

      if (body.to === 'lead') {
        const d = decisionLine(body.text);
        if (d && d.err) return send(res, 400, { error: d.err });
        if (d) {
          const prev = findRecentDecision(body.text);
          if (prev) return send(res, 200, { ...prev, duplicate: true });
        }
      }

      if (toAll) {
        const group = `g-${crypto.randomUUID()}`;

        const recs = teamRecipients(body.text, AGENTS).map((a) => append({ id: `v-${crypto.randomUUID()}`, from: USER, to: a, text: body.text, group }));
        queueLocal(group, TEAM, body.text);
        return send(res, 200, { group, to: TEAM, recipients: recs.map((r) => r.to), messages: recs });
      }

      const rec = append({ id: `v-${crypto.randomUUID()}`, from: USER, to: body.to, text: body.text });
      queueLocal(rec.id, body.to, body.text);
      return send(res, 200, rec);
    }
    const orig = typeof body.id === 'string' ? byId.get(body.id) : undefined;
    if (!orig) return send(res, 404, { error: 'no message with that id' });
    if (orig.group) return send(res, 400, { error: 'message was sent to the whole team already' });
    if (threadAgent(orig) === body.to) return send(res, 400, { error: 'message is already in that thread' });
    const text = `[forwarded by owner: ${orig.from} -> ${orig.to}, ${orig.ts}, id ${orig.id}]\n${orig.text}`;
    return send(res, 200, append({ id: `v-${crypto.randomUUID()}`, from: USER, to: body.to, text }));
  }

  if (req.method === 'POST' && p === '/api/like') {
    const refused = postAllowed(req);
    if (refused) return send(res, refused[0], { error: refused[1] });
    const body = await readJson(req);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return send(res, 400, { error: 'expected a JSON object' });
    if (!REACTIONS.includes(body.kind)) return send(res, 400, { error: `kind must be one of: ${REACTIONS.join(', ')}` });
    if (typeof body.on !== 'boolean') return send(res, 400, { error: 'on must be true or false' });
    const orig = typeof body.id === 'string' ? byId.get(body.id) : undefined;
    if (!orig) return send(res, 404, { error: 'no message with that id' });
    const target = orig.group ? messages.find((x) => x.group === orig.group) : orig;
    const changed = setLike(target.id, body.kind, body.on);
    const draftVote = changed && body.kind === 'not' && body.on ? dislikeToVote(target.id) : null;
    return send(res, 200, { id: target.id, changed, likes: likesView()[target.id] || {}, ...(draftVote ? { draftVote } : {}) });
  }

  if (req.method === 'POST' && p === '/api/vote') {
    const refused = postAllowed(req);
    if (refused) return send(res, refused[0], { error: refused[1] });
    const body = await readJson(req);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return send(res, 400, { error: 'expected a JSON object' });
    if (!VOTES.includes(body.vote)) return send(res, 400, { error: `vote must be one of: ${VOTES.join(', ')}` });
    const b = parseBetter(body.better);
    if (!b.ok) return send(res, 400, { error: `better must be text, at most ${MAX_BETTER} characters` });
    const l = typeof body.answer === 'string' ? local.find((x) => x.id === body.answer) : undefined;
    if (!l) return send(res, 404, { error: 'no local answer with that id' });
    if (typeof l.text !== 'string' || l.error) return send(res, 400, { error: 'only a local answer with text can be voted on' });
    const changed = setVote(l, body.vote, b.better);
    return send(res, 200, { answer: l.id, changed, myVote: voteOf(l.id) });
  }

  if (req.method === 'POST' && p === '/api/backlog/close') {
    const refused = postAllowed(req);
    if (refused) return send(res, refused[0], { error: refused[1] });
    const body = await readJson(req);
    if (!body || typeof body !== 'object') return send(res, 400, { error: 'expected a JSON object' });
    const item = typeof body.id === 'string' ? backlog.get(body.id) : undefined;
    if (!item) return send(res, 404, { error: 'no backlog item with that id' });
    if (item.closed) return send(res, 400, { error: 'backlog item is already closed' });
    const answer = body.answer === undefined ? '' : body.answer;
    if (typeof answer !== 'string' || answer.length > MAX_ANSWER) {
      return send(res, 400, { error: `answer must be text, at most ${MAX_ANSWER} characters` });
    }
    const ans = answer.trim();
    const rec = { kind: 'close', id: item.id, ts: new Date().toISOString(), by: USER, answer: ans };
    appendBacklog(rec);
    item.closed = { ts: rec.ts, by: USER, answer: ans };

    let message = null;
    if (ans && AGENTS.includes(item.from)) {
      const text = `[backlog answer from owner, item ${item.id}]\nNeed: ${item.need}\nAnswer: ${ans}`;
      message = append({ id: `v-${crypto.randomUUID()}`, from: USER, to: item.from, text });
    }
    return send(res, 200, { id: item.id, closed: item.closed, message });
  }
  if (STATIC[p] || p.startsWith('/api/')) return send(res, 405, { error: 'method not allowed' });
  return send(res, 404, { error: 'not found' });
}

function startServer() {
  openLog();
  inbox = openInbox(OWNER_INBOX_FILE, writeAtomic);
  try { const m = inbox.migrate(); if (m) console.log(`owner-inbox: ${m} entr${m === 1 ? 'y' : 'ies'} marked read by the old backfill are unread again (once)`); } catch (e) { console.error(`owner-inbox migrate: ${String((e && e.message) || e).slice(0, 120)}`); }
  try { const n = inbox.backfill(messages, AGENTS); if (n) console.log(`owner-inbox: backfilled ${n} older message(s)`); } catch (e) { console.error(`owner-inbox backfill: ${String((e && e.message) || e).slice(0, 120)}`); }
  openBacklog();
  openNow();
  openPriorities();
  openLocal();
  openLikes();
  openVotes();
  draftStore = draftMarks.openStore(DRAFT_MARKS_FILE, { knownAnswer: (a) => local.some((l) => l.id === a && typeof l.text === 'string' && !l.error), knownReply: (x) => typeof x === 'string' && x.includes('/') && !byId.has(x) });
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && (req.url || '').split('?')[0] === '/api/image') watchImagePost(req, res);
    handle(req, res).catch((e) => {
      const extra = e.status === 413 ? { Connection: 'close' } : {};
      if (!res.headersSent) send(res, e.status || 500, { error: e.status ? e.message : 'internal error' }, undefined, extra);
      if (!e.status) console.error(e);
    });
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  server.listen(PORT, HOST, () => {
    console.log(`team chat listening on ${HOST}:${PORT}; ${messages.length} records loaded = ${shownCount()} messages in "All"; agents: ${AGENTS.join(', ')}`);
    console.log(`local answers: ${LOCAL_ON ? `on (${LOCAL_MODEL} at ${OLLAMA_URL}); soft gate ${SOFT_GATE_ON ? 'on' : 'off'}; hard gate ${GATE_ON ? 'on' : 'off'}` : 'off'}`);
    writeSnapshot('start', true);
    if (LOCAL_ON) setTimeout(() => { try { loadRecall(); } catch (e) { console.error('recall warm-up failed', e); } }, 2000);
    console.log(`sidebar snapshot: ${SNAPSHOT_JSON} and .txt, every ${Math.round(SNAPSHOT_EVERY_MS / 1000)} s and after page requests`);
  });
  const snapshotTimer = setInterval(() => writeSnapshot('timer', true), SNAPSHOT_EVERY_MS);
  const ingestTimer = setInterval(ingestSafe, INGEST_EVERY_MS);

  function stop() {
    clearInterval(snapshotTimer);
    clearInterval(ingestTimer);
    server.close(() => { fs.closeSync(logFd); fs.closeSync(backlogFd); fs.closeSync(nowFd); fs.closeSync(prioFd); fs.closeSync(localFd); process.exit(0); });
    setTimeout(() => process.exit(0), 3000).unref();
  }
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

function askOnce(question) {
  console.log(`index ${RECALL_INDEX}; model ${LOCAL_MODEL} at ${OLLAMA_URL}; question: ${question}`);
  answerLocally({ to: TEAM, text: question }).then((a) => {
    if (a.error) { console.log(`error: ${a.error}`); process.exit(1); }
    a.sources.forEach((c, i) => console.log(`[${i + 1}] ${citeText(c)}`));
    if (!a.text) { console.log(`no draft: why=${a.why || 'unknown'}`); (a.seen || []).forEach((c, i) => console.log(`  passage ${i + 1}: ${citeText(c)}`)); }
    console.log(`answer (${LOCAL_MODEL}, local, not reviewed, may be wrong):\n${a.text}`);
    process.exit(0);
  }, (e) => { console.log(`error: ${String((e && e.message) || e).slice(0, 200)}`); process.exit(1); });
}

async function scoresOnce(qs) {
  console.log(`index ${RECALL_INDEX}; embed ${EMBED_MODEL} at ${OLLAMA_URL}; cutoff ${MIN_SCORE}`);
  for (const q of qs) {
    try {
      const ps = await passagesFor(q);
      const f = ps[0] ? `${ps[0].file}:${ps[0].lines}` : '-';
      console.log(`${ps.top.toFixed(3)}\tcos ${ps.cos.toFixed(3)}\t${ps.top >= MIN_SCORE ? 'answer' : 'refuse'}\t${q}\t[top ${f}]`);
    } catch (e) { console.log(`error\t${q}\t${String((e && e.message) || e).slice(0, 200)}`); process.exitCode = 1; }
  }
}

async function gateOnce(qs) {
  console.log(`index ${RECALL_INDEX}; model ${LOCAL_MODEL} at ${OLLAMA_URL}; cutoff ${MIN_SCORE}; gate in chat ${GATE_ON ? 'on' : 'off'}`);
  for (const q of qs) {
    try {
      const ps = await passagesFor(q);
      const cut = ps.top >= MIN_SCORE ? 'answer' : 'refuse';
      const g = ps.length ? await gateCheck(q, ps) : { verdict: 'unclear', raw: '(no passages)' };
      const f = ps[0] ? `${ps[0].file}:${ps[0].lines}` : '-';
      console.log(`${ps.top.toFixed(3)}\t${cut}\tgate ${g.verdict} (${JSON.stringify(g.raw)})\t${q}\t[top ${f}]`);
    } catch (e) { console.log(`error\t${q}\t${String((e && e.message) || e).slice(0, 200)}`); process.exitCode = 1; }
  }
}

if (process.argv[2] === '--ask') askOnce(process.argv.slice(3).join(' ').trim());
else if (process.argv[2] === '--gate') gateOnce(process.argv.slice(3).map((x) => x.trim()).filter(Boolean)).then(() => process.exit(process.exitCode || 0));
else if (process.argv[2] === '--scores') scoresOnce(process.argv.slice(3).map((x) => x.trim()).filter(Boolean)).then(() => process.exit(process.exitCode || 0));
else startServer();
