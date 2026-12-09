#!/usr/bin/env node
// node build.mjs            -> writes index.html from channels.json
// SLACK_TOKEN=xoxp-... node build.mjs --refresh   -> re-resolves IDs/member counts first (read-only conversations.list)
import { readFileSync, writeFileSync } from 'node:fs';
const here = new URL('.', import.meta.url);
const sections = JSON.parse(readFileSync(new URL('channels.json', here), 'utf8'));
const WS = 'https://hackclub.slack.com';

if (process.argv.includes('--refresh')) {
  const token = process.env.SLACK_TOKEN; if (!token) { console.error('SLACK_TOKEN required'); process.exit(1); }
  const live = new Map(); let cursor = '';
  do {
    const p = new URLSearchParams({ types: 'public_channel', exclude_archived: 'true', limit: '1000', ...(cursor && { cursor }) });
    const j = await (await fetch('https://slack.com/api/conversations.list', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: p })).json();
    if (!j.ok) { if (j.error === 'ratelimited') { await new Promise(r => setTimeout(r, 10000)); continue; } throw new Error(j.error); }
    j.channels.forEach(c => live.set(c.name, c)); cursor = j.response_metadata?.next_cursor;
  } while (cursor);
  for (const s of sections) s.channels = s.channels.filter(c => {
    const l = live.get(c.name); if (!l) { console.warn('gone/archived/renamed, dropping:', c.name); return false; }
    c.id = l.id; c.members = l.num_members; return true;
  });
  writeFileSync(new URL('channels.json', here), JSON.stringify(sections, null, 1));
}

const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = n => n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1).replace(/\.0$/, '') + 'k' : String(n);
const body = sections.map((s, i) => `<h2>${i + 1}. ${esc(s.title)}</h2>\n<p>${esc(s.note)}</p>\n<ul>\n` +
  s.channels.map(c => `  <li><a href="${WS}/archives/${c.id}">#${esc(c.name)}</a> <span class="dim">(${fmt(c.members)})</span>: ${esc(c.desc)}</li>`).join('\n') + '\n</ul>').join('\n\n');
const tpl = readFileSync(new URL('template.html', here), 'utf8');
writeFileSync(new URL('index.html', here), tpl.replace('<!--SECTIONS-->', body).replace('<!--DATE-->', new Date().toISOString().slice(0, 10)));
console.log('wrote index.html,', sections.reduce((a, s) => a + s.channels.length, 0), 'channels');
