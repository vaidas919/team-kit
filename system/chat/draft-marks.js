'use strict';

const fs = require('node:fs');

const MARKS = ['used', 'corrected', 'ignored'];
const MARK_RE = /^\[draft (l-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}): (used|corrected|ignored)\]$/;

function parseMark(text) {
  if (typeof text !== 'string') return null;
  const lines = text.replace(/\s+$/, '').split('\n');
  const m = MARK_RE.exec(lines[lines.length - 1].trim());
  if (!m) return null;
  return { answer: m[1], mark: m[2], text: lines.slice(0, -1).join('\n').replace(/\s+$/, '') };
}

function openStore(file, { knownAnswer, knownReply }) {
  const byReply = new Map();
  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let r;
    try { r = JSON.parse(line); } catch { console.error('warning: skipped an unreadable line in draft-marks.jsonl'); continue; }
    if (r && typeof r.reply === 'string' && typeof r.answer === 'string' && MARKS.includes(r.mark)) byReply.set(r.reply, r);
  }
  const fd = fs.openSync(file, 'a', 0o600);
  if (raw.length && !raw.endsWith('\n')) fs.writeSync(fd, '\n');
  return {

    record({ answer, reply, agent, mark }) {
      if (!MARKS.includes(mark)) return { ok: false, why: 'bad mark' };
      if (typeof agent !== 'string' || !agent) return { ok: false, why: 'no agent' };
      if (!knownAnswer(answer)) return { ok: false, why: 'unknown answer id' };
      if (!knownReply(reply)) return { ok: false, why: 'unknown reply id' };
      const old = byReply.get(reply);
      if (old && old.answer === answer && old.mark === mark) return { ok: true, changed: false };
      const rec = { ts: new Date().toISOString(), answer, reply, agent, mark };
      fs.writeSync(fd, JSON.stringify(rec) + '\n');
      fs.fsyncSync(fd);
      byReply.set(reply, rec);
      return { ok: true, changed: true };
    },
    get: (reply) => byReply.get(reply),
    size: () => byReply.size,
    close() { fs.closeSync(fd); },
  };
}
module.exports = { parseMark, openStore, MARKS };
