#!/usr/bin/env node
// SLACK_TOKEN=xoxp-... node activity.mjs [--top 400] [--days 7]
// Counts recent messages (read-only conversations.history) for the biggest public channels plus every
// running program's channel, and writes activity.json: { generatedAt, days, counts: { name: n } } (human messages, n capped at 1000).
import { readFileSync, writeFileSync } from 'node:fs';
const here = new URL('.', import.meta.url);
const arg = (n, d) => { const i = process.argv.indexOf(n); return i < 0 ? d : process.argv[i + 1]; };
const CAP = 1000, TOP = Number(arg('--top', 400)), DAYS = Number(arg('--days', 7));
const token = process.env.SLACK_TOKEN; if (!token) { console.error('SLACK_TOKEN required'); process.exit(1); }
const slack = async (m, p) => { for (let tries = 0; ; ) {
  let r;
  try { r = await fetch('https://slack.com/api/' + m, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: new URLSearchParams(p) }); }
  catch (e) { if (++tries > 6) throw e; await new Promise((s) => setTimeout(s, 1000 * tries)); continue; } // transient network errors
  if (r.status === 429) { await new Promise((s) => setTimeout(s, (Number(r.headers.get('retry-after')) || 5) * 1000)); continue; }
  const j = await r.json(); if (j.error === 'ratelimited') { await new Promise((s) => setTimeout(s, 5000)); continue; } return j; } };

const all = JSON.parse(readFileSync(new URL('all-channels.json', here), 'utf8')); // [name, members]
const events = (await (await fetch('https://hackclub.com/api/v1/events?status=ongoing,upcoming')).json()).data;
const names = new Set(all.slice(0, TOP).map((c) => c[0])); events.forEach((e) => e.slackChannel && names.add(e.slackChannel));
const ids = new Map(); let cursor = '';
do { const j = await slack('conversations.list', { types: 'public_channel', exclude_archived: 'true', limit: '1000', ...(cursor && { cursor }) });
  if (!j.ok) throw new Error(j.error); j.channels.forEach((c) => names.has(c.name) && ids.set(c.name, c.id)); cursor = j.response_metadata?.next_cursor; } while (cursor);

const oldest = String(Date.now() / 1000 - DAYS * 86400), counts = {};
let i = 0;
for (const [name, id] of ids) {
  let n = 0, cur = '', ok = true;
  do { // humans only, paged up to CAP so busy channels still separate
    const j = await slack('conversations.history', { channel: id, oldest, limit: '200', ...(cur && { cursor: cur }) });
    if (!j.ok) { ok = false; break; }
    n += j.messages.filter((m) => !m.bot_id && (!m.subtype || ['thread_broadcast', 'me_message', 'file_share'].includes(m.subtype))).length;
    cur = j.has_more ? j.response_metadata?.next_cursor : '';
  } while (cur && n < CAP);
  if (ok) counts[name] = Math.min(n, CAP);
  if (++i % 50 === 0) console.log(i, '/', ids.size);
}
writeFileSync(new URL('activity.json', here), JSON.stringify({ generatedAt: new Date().toISOString(), days: DAYS, counts }));
console.log('activity.json:', Object.keys(counts).length, 'channels');
