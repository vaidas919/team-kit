'use strict';

const fs = require('fs');

const AT_RE = /(?<![\w.@-])@owner(?![\w-])/i;
const FOR_RE = /^\s*for owner\s*:/i;
const isExplicit = (text) => typeof text === 'string' && (AT_RE.test(text) || FOR_RE.test(text));
const MAX_READ_IDS = 5000;

function readState(file) {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > 1024 * 1024) return new Set();
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return new Set(Array.isArray(j && j.ids) ? j.ids.filter((x) => typeof x === 'string') : []);
  } catch { return new Set(); }
}

function compute(messages, o) {
  const { user, agents, relayOf, readIds } = o;
  const pending = new Map();
  const rows = [];
  messages.forEach((m, i) => {
    if (!m || typeof m.text !== 'string') return;
    if (m.from === user) {
      const t = agents.includes(m.to) ? m.to : null;
      if (t) for (const r of pending.get(t) || []) r.answered = true;
      pending.delete(t);
      return;
    }
    if (relayOf && relayOf(m)) return;
    if (m.to !== user) return;
    const thread = agents.includes(m.from) ? m.from : null;
    if (!thread) return;
    const row = { id: m.id, thread, from: m.from, ts: m.ts, num: i + 1, kind: isExplicit(m.text) ? 'mention' : 'direct', text: m.text, answered: false };
    rows.push(row);
    if (!pending.has(thread)) pending.set(thread, []);
    pending.get(thread).push(row);
  });
  for (const r of rows) { r.read = r.answered || readIds.has(r.id); delete r.answered; }
  return rows;
}

function summary(rows) {
  const by = {}; let total = 0, listed = 0;
  for (const r of rows) {
    if (r.read) continue;
    total++; if (r.kind === 'mention') listed++;
    by[r.thread] = (by[r.thread] || 0) + 1;
  }
  return { total, listed, by_thread: by };
}

const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

function list(rows, { unreadOnly, limit }) {
  const n = Math.min(200, Math.max(1, Number.parseInt(limit, 10) || 100));
  return rows.filter((r) => r.kind === 'mention' && (!unreadOnly || !r.read)).reverse().slice(0, n)
    .map((r) => ({ id: r.id, thread: r.thread, from: r.from, ts: r.ts, num: r.num, text: clip(r.text, 400), read: r.read }));
}

function markRead(rows, file, body, writeAtomic) {
  if (!body || typeof body !== 'object') return { status: 400, body: { error: 'expected {"ids": [...]} or {"ids": "all"}' } };
  let ids;
  if (body.ids === 'all') ids = rows.filter((r) => !r.read && r.kind === 'mention').map((r) => r.id);
  else if (Array.isArray(body.ids) && body.ids.length >= 1 && body.ids.length <= 200 && body.ids.every((x) => typeof x === 'string' && x.length <= 200)) {
    const known = new Set(rows.map((r) => r.id)); ids = body.ids.filter((x) => known.has(x));
  } else return { status: 400, body: { error: 'ids must be "all" or 1-200 id strings' } };
  const cur = readState(file); const before = cur.size;
  for (const id of ids) cur.add(id);
  const live = new Set(rows.map((r) => r.id));
  let keep = [...cur].filter((x) => live.has(x));
  if (keep.length > MAX_READ_IDS) keep = keep.slice(keep.length - MAX_READ_IDS);
  try { if (keep.length !== before || ids.length) writeAtomic(file, JSON.stringify({ ids: keep }) + '\n'); }
  catch (e) { return { status: 500, body: { error: 'could not save the read state' } }; }
  const after = rows.map((r) => ({ ...r, read: r.read || ids.includes(r.id) }));
  return { status: 200, body: { ok: true, marked: ids.length, unread: summary(after) } };
}

module.exports = { isExplicit, readState, compute, summary, list, markRead };
