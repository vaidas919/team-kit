'use strict';

const fs = require('node:fs');

const READ_CAP = 8 * 1024 * 1024;
const LINE_CAP = 4 * 1024 * 1024;
const TEXT_CAP = 20000;
const NAME = '[a-z][a-z0-9-]{0,31}';
const HEAD_RE = new RegExp(`^(${NAME}) -> (${NAME}):[ \\t]*\\r?\\n`, 'i');
const RUNNER_RE = /^runner:\s/i;
const ARCHITECT_RE = /^architect\b/i;
const TEAM_ACTIVE_MIN = Number(process.env.TEAM_ACTIVE_MIN) > 0 ? Number(process.env.TEAM_ACTIVE_MIN) : 15;

function classify(text) {
  const t = typeof text === 'string' ? text : '';
  const h = HEAD_RE.exec(t);
  if (h) {
    const from = h[1].toLowerCase(); const to = h[2].toLowerCase();
    let kind = 'relay';
    if (from === 'architect') kind = 'architect';
    else if (to === 'lead') kind = 'agent-to-lead';
    else if (from === 'lead') kind = 'lead-to-agent';
    return { kind, from, to, to_owner: from === 'architect' && to === 'owner' };
  }
  if (RUNNER_RE.test(t)) return { kind: 'runner', from: 'runner', to: null, to_owner: false };
  if (ARCHITECT_RE.test(t)) return { kind: 'architect', from: 'architect', to: null, to_owner: false };
  return { kind: 'log', from: null, to: null, to_owner: false };
}

function tsOk(ts) { return typeof ts === 'string' && ts.length <= 40 && Number.isFinite(Date.parse(ts)); }

function entry(id, ts, text, extra) {
  const c = classify(text);
  const cut = text.length > TEXT_CAP;
  return { id, ts, kind: c.kind, from: c.from, to: c.to, to_owner: c.to_owner, text: cut ? text.slice(0, TEXT_CAP) : text, cut, ...extra };
}

function readFileEntries(file) {
  let fd;
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile()) return [];
    const start = Math.max(0, st.size - READ_CAP);
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(st.size - start);
    let got = 0;
    while (got < buf.length) { const n = fs.readSync(fd, buf, got, buf.length - got, start + got); if (n <= 0) break; got += n; }
    let from = 0;
    if (start > 0) { const nl = buf.indexOf(10); from = nl < 0 ? got : nl + 1; }
    const out = [];
    while (from < got) {
      let nl = buf.indexOf(10, from);
      if (nl < 0 || nl > got) nl = got;
      if (nl - from <= LINE_CAP && nl > from) {
        let o = null;
        try { o = JSON.parse(buf.toString('utf8', from, nl)); } catch { o = null; }
        if (o && typeof o === 'object' && !Array.isArray(o) && tsOk(o.ts) && typeof o.text === 'string' && o.text.trim()) {
          out.push(entry(`t${start + from}`, o.ts, o.text, { old: false }));
        }
      }
      from = nl + 1;
    }
    return out;
  } catch { return []; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {   } }
}

function oldEntries(messages, relayOf) {
  const out = [];
  for (const m of messages) {
    if (!relayOf(m) || !tsOk(m.ts) || typeof m.text !== 'string') continue;
    out.push(entry(`m${m.id}`, m.ts, m.text, { old: true }));
  }
  return out;
}

const DUP_MS = 10 * 60 * 1000;

function merged(fileEntries, old) {
  const byText = new Map();
  for (const e of fileEntries) { const l = byText.get(e.text) || []; l.push(Date.parse(e.ts)); byText.set(e.text, l); }
  const keep = old.filter((e) => !(byText.get(e.text) || []).some((t) => Math.abs(t - Date.parse(e.ts)) <= DUP_MS));
  const all = fileEntries.concat(keep);
  all.sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts) || (a.id < b.id ? 1 : -1));
  return all;
}

function readSeen(seenFile) {
  try {
    const st = fs.lstatSync(seenFile);
    if (!st.isFile() || st.size > 1000) return null;
    const o = JSON.parse(fs.readFileSync(seenFile, 'utf8'));
    return o && tsOk(o.ts) && typeof o.id === 'string' ? { id: o.id, ts: o.ts } : null;
  } catch { return null; }
}

function page(all, seen, query) {
  let limit = 50;
  if (query.limit !== undefined && query.limit !== null && query.limit !== '') {
    limit = Number(query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return { status: 400, body: { error: 'limit must be 1..100' } };
  }
  let startAt = 0;
  if (query.before !== undefined && query.before !== null && query.before !== '') {
    const i = all.findIndex((e) => e.id === query.before);
    if (i < 0) return { status: 400, body: { error: 'unknown before id' } };
    startAt = i + 1;
  }
  const items = all.slice(startAt, startAt + limit);
  const seenMs = seen ? Date.parse(seen.ts) : -Infinity;
  const hasNew = all.some((e) => Date.parse(e.ts) > seenMs);
  return { status: 200, body: { items, has_more: startAt + limit < all.length, has_new: hasNew, last_seen_id: seen ? seen.id : null } };
}

function markSeen(all, seenFile, id, writeAtomic) {
  if (typeof id !== 'string') return { status: 400, body: { error: 'id must be a string' } };
  const e = all.find((x) => x.id === id);
  if (!e) return { status: 400, body: { error: 'unknown id' } };
  const cur = readSeen(seenFile);
  if (!cur || Date.parse(e.ts) > Date.parse(cur.ts)) { writeAtomic(seenFile, `${JSON.stringify({ id: e.id, ts: e.ts })}\n`); return { status: 200, body: { last_seen_id: e.id, moved: true } }; }
  return { status: 200, body: { last_seen_id: cur.id, moved: false } };
}

function status(all, isAgent, now) {
  if (!all.length) return { status: 404, body: { error: 'no team log yet' } };
  const mine = all.filter((e) => e.from && isAgent(e.from));
  const last = mine.length ? mine[0].ts : null;
  const edge = (now === undefined ? Date.now() : now) - TEAM_ACTIVE_MIN * 60000;
  const agents = [...new Set(mine.filter((e) => Date.parse(e.ts) > edge).map((e) => e.from))];
  return { status: 200, body: { state: agents.length ? 'working' : 'idle', agents, last_activity_ts: last, active_minutes: TEAM_ACTIVE_MIN } };
}

module.exports = { classify, readFileEntries, oldEntries, merged, readSeen, page, markSeen, status, TEAM_ACTIVE_MIN };
