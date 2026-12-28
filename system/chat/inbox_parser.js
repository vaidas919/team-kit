'use strict';

const fs = require('fs');
const MAX_ITEMS = 500, MAX_FILE = 262144, MAX_FIELD = 400;
const LINE = /^- \[(open|done)\] ([^|]+?) \| ([^|]*?) \| (.*) \| ([^|]*?) \| ([^|]*?)\s*$/;
const SINCE = /^\d{4}-\d{2}-\d{2}$/;
const clip = s => (s.length > MAX_FIELD ? s.slice(0, MAX_FIELD - 1) + '…' : s);

const CHECKBOX = /^- \[[ xXbB]\](\s|$)/;
function parseText(text, source) {
  const items = []; let bad = 0, other = 0;
  for (let raw of String(text).replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!raw.startsWith('- [')) continue;
    if (CHECKBOX.test(raw)) { other++; continue; }
    raw = raw.replace(/^- \[(OPEN|DONE|Open|Done)\]/, (m, w) => '- [' + w.toLowerCase() + ']');
    const m = LINE.exec(raw);
    if (!m) { bad++; continue; }
    items.push({ status: m[1], id: m[2].trim(), owner: m[3].trim() || 'unknown', title: clip(m[4].trim()),
      since: SINCE.test(m[5].trim()) ? m[5].trim() : null, link: clip(m[6].trim()), source });
  }
  return { items, bad, other };
}

function merge(sources) {
  const seen = new Set(), open = []; let bad = 0, done = 0, other = 0; const missing = [];
  for (const s of sources) {
    if (s.text == null) { missing.push(s.name); continue; }
    const r = parseText(s.text.slice(0, MAX_FILE), s.name); bad += r.bad; other += r.other;
    for (const it of r.items) {
      const key = it.id; if (seen.has(key)) continue; seen.add(key);
      if (it.status === 'done') done++; else open.push(it);
    }
  }
  open.sort((a, b) => (a.since === b.since ? 0 : a.since === null ? 1 : b.since === null ? -1 : a.since < b.since ? -1 : 1));
  return { items: open.slice(0, MAX_ITEMS), count: open.length, done, bad, other, missing, truncated: open.length > MAX_ITEMS };
}

function readSources(defs) {
  return defs.map(d => { let text = null; try { text = fs.readFileSync(d.path, 'utf8'); } catch (e) {} return { name: d.name, text }; });
}

function readSection(name, file) {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile()) return { name, ok: false, error: 'not a plain file', items: [] };
    if (st.size > MAX_FILE) return { name, ok: false, error: 'file too big', items: [] };
    const r = parseText(fs.readFileSync(file, 'utf8'), name);
    return { name, ok: true, items: r.items.filter(i => i.status === 'open'), done: r.items.filter(i => i.status === 'done').length, bad: r.bad, other: r.other };
  } catch (e) {
    return { name, ok: false, error: e && e.code === 'ENOENT' ? 'no file yet' : 'unreadable', items: [] };
  }
}
function inboxData(defs) {
  const sections = defs.map(d => { try { return readSection(d.name, d.path); } catch (e) { return { name: d.name, ok: false, error: 'unreadable', items: [] }; } });
  return { sections, count: sections.reduce((n, s) => n + s.items.length, 0), updated: new Date().toISOString() };
}
module.exports = { parseText, merge, readSources, readSection, inboxData, LINE };
