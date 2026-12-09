#!/usr/bin/env node
// node build.mjs                      -> writes index.html (programs pulled live from hackclub.com's Events API, no token)
// SLACK_TOKEN=xoxp-... node build.mjs --refresh   -> also rebuilds all-channels.json (read-only conversations.list)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { renderSection } from './render.mjs';
const here = new URL('.', import.meta.url);
const read = (f) => readFileSync(new URL(f, here), 'utf8');
export const EVENTS_API = 'https://hackclub.com/api/v1/events?status=ongoing,upcoming&sort=startDate&order=desc';

if (process.argv.includes('--refresh')) {
  const token = process.env.SLACK_TOKEN; if (!token) { console.error('SLACK_TOKEN required'); process.exit(1); }
  const all = []; let cursor = '';
  do {
    const p = new URLSearchParams({ types: 'public_channel', exclude_archived: 'true', limit: '1000', ...(cursor && { cursor }) });
    const j = await (await fetch('https://slack.com/api/conversations.list', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: p })).json();
    if (!j.ok) { if (j.error === 'ratelimited') { await new Promise((r) => setTimeout(r, 10000)); continue; } throw new Error(j.error); }
    j.channels.forEach((c) => all.push([c.name, c.num_members || 0])); cursor = j.response_metadata?.next_cursor;
  } while (cursor);
  all.sort((a, b) => b[1] - a[1]);
  writeFileSync(new URL('all-channels.json', here), JSON.stringify(all.filter((c) => c[1] >= 10)));
  console.log('all-channels.json:', all.length, 'public channels,', all.filter((c) => c[1] >= 10).length, 'kept (10+ members)');
}

// programs: running or upcoming, with somewhere to go
const res = await fetch(EVENTS_API); if (!res.ok) throw new Error('events api ' + res.status);
const events = (await res.json()).data;
const activity = existsSync(new URL('activity.json', here)) ? JSON.parse(read('activity.json')) : { counts: {}, days: 7 };
const ACT = activity.counts;
const programs = events.filter((e) => e.slackChannel || e.url).map((e) => ({
  title: e.name, n: e.slackChannel || '', d: (e.description || '').replace(/\s+/g, ' ').trim(), url: e.url || '',
  tag: e.status === 'upcoming' ? 'upcoming' : '', pinned: !!e.pinned, act: ACT[e.slackChannel],
}));
// pinned first, then busiest this week, then the API's order (newest start first)
programs.sort((a, b) => b.pinned - a.pinned || (b.act ?? -1) - (a.act ?? -1));

const curated = JSON.parse(read('channels.json'));
const allFile = existsSync(new URL('all-channels.json', here)) ? JSON.parse(read('all-channels.json')) : []; // not committed: it is served behind hca login, make it with --refresh
const known = new Set(allFile.map((c) => c[0]));
if (known.size) for (const s of curated) for (const c of s.items) if (!known.has(c.n)) console.warn('not in all-channels.json (renamed/archived/small?):', c.n);

const members = new Map(allFile);
const talking = Object.entries(ACT).filter(([n]) => !n.startsWith('zzz-')).sort((a, b) => b[1] - a[1] || (members.get(b[0]) || 0) - (members.get(a[0]) || 0)).slice(0, 15)
  .map(([n, c]) => ({ n, members: members.get(n), act: c, d: '' }));
const sections = [curated[0], { key: 'running', title: 'running programs', note: 'read live from the same events api hackclub.com/programs uses, so only stuff thats running or about to start shows up. each one links to its channel.', items: programs }, ...(talking.length ? [{ key: 'talking', title: 'where people are talking this week', note: `the busiest public channels by human messages in the last ${activity.days} days (stops counting at 1000). this is activity, not size, a channel can be huge and dead.`, items: talking }] : []), ...curated.slice(1)]
  .map((s) => ({ ...s, items: s.items.map((it) => ({ ...it, sec: s.title })) }));

const json = (o) => JSON.stringify(o).replace(/</g, '\\u003c');
const page = read('template.html')
  .replace('<!--SECTIONS-->', sections.map(renderSection).join('\n\n'))
  .replace('/*SECTIONS_JSON*/[]', json(sections))
  .replace('/*RENDER*/', read('render.mjs').replace(/^export /gm, ''))
  .replace('/*ACT_JSON*/{}', json(ACT))
  .replace('<!--DATE-->', new Date().toISOString().slice(0, 10))
  .replace('<!--COUNT-->', String(programs.length));
writeFileSync(new URL('index.html', here), page);
console.log('wrote index.html:', programs.length, 'running/upcoming programs,', sections.reduce((a, s) => a + s.items.length, 0), 'entries');
