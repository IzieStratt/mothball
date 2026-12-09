#!/usr/bin/env node
// "Do you still want this channel?" For channels about a month old, DM the creator. ✅ keeps it;
// ❌ or no answer after the grace period renames it zzz-<name> and archives it (nothing is deleted).
// Stateless server-side: the answer is the creator's reaction on the DM, read on the next run.
//   SLACK_TOKEN=xoxb-... node lifecycle.mjs --team T... [--apply] [--days 30] [--grace 7] [--keep-active 20] [--yes-emoji yesyes] [--no-emoji no-no]
// Dry run unless --apply. State lives in lifecycle-state.json (--state to change).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const DAY = 86400;
// the DM asks for these (workspace custom emoji); the standard ones are accepted too, so it works anywhere
export const KEEP = 'yesyes', DROP = 'no-no';
const KEEP_ALSO = ['white_check_mark', '+1', 'heavy_check_mark'], DROP_ALSO = ['x', '-1', 'negative_squared_cross_mark'];

export async function lifecycle(api, o, state, now = Date.now() / 1000, log = console.log) {
  const { days = 30, grace = 7, keepActive = 20, apply = false, team, yes = KEEP, no = DROP } = o;
  const yesSet = new Set([yes, KEEP, ...KEEP_ALSO]), noSet = new Set([no, DROP, ...DROP_ALSO]);
  const t = team ? { team_id: team } : {};
  state.prompted ??= {}; state.done ??= {};
  const out = { prompted: [], kept: [], archived: [], skipped: [] };

  // 1. sweep earlier prompts
  for (const [id, p] of Object.entries(state.prompted)) {
    const r = await api('reactions.get', { channel: p.dm, timestamp: p.ts, full: 'true' });
    const mine = (r.message?.reactions || []).filter((x) => x.users?.includes(p.creator)).map((x) => x.name);
    const said = mine.some((n) => noSet.has(n)) ? 'drop' : mine.some((n) => yesSet.has(n)) ? 'keep' : null; // a no beats a yes if someone does both
    const expired = now - p.promptedAt >= grace * DAY;
    if (said !== 'drop' && !(expired && !said)) { if (said === 'keep') { state.done[id] = { name: p.name, result: 'kept', at: now }; delete state.prompted[id]; out.kept.push(p.name); log('keep   #' + p.name + ' (creator said yes)'); } continue; }
    if (said !== 'drop' && keepActive > 0) { // silent creator, but the channel is clearly alive: leave it
      const h = await api('conversations.history', { channel: id, oldest: String(now - 14 * DAY), limit: '200' });
      const real = (h.messages || []).filter((m) => !m.subtype);
      if (real.length >= keepActive) { state.done[id] = { name: p.name, result: 'kept-active', at: now }; delete state.prompted[id]; out.kept.push(p.name); log(`keep   #${p.name} (no answer, but ${real.length} messages in 14 days)`); continue; }
    }
    const name = ('zzz-' + p.name).slice(0, 80);
    log(`archive #${p.name} -> ${name} (${said === 'drop' ? 'creator said no' : 'no answer in ' + grace + ' days'})`);
    if (apply) {
      const rn = await api('conversations.rename', { channel: id, name, ...t });
      if (!rn.ok) { log('  rename failed: ' + rn.error + ', skipping'); out.skipped.push(p.name); continue; }
      const ar = await api('conversations.archive', { channel: id, ...t });
      if (!ar.ok) { log('  archive failed: ' + ar.error); out.skipped.push(p.name); continue; }
      state.done[id] = { name: p.name, result: 'archived', at: now }; delete state.prompted[id];
      await api('chat.postMessage', { channel: p.dm, text: `Archived #${p.name} (renamed ${name}). Nothing was deleted; an admin can unarchive it any time.` });
    }
    out.archived.push(p.name);
  }

  // 2. prompt channels that just turned `days` old (only recent ones; the age window keeps this off the legacy backlog)
  let cursor = '';
  do {
    const j = await api('conversations.list', { types: 'public_channel', exclude_archived: 'true', limit: '1000', ...(cursor && { cursor }), ...t });
    if (!j.ok) throw new Error('conversations.list: ' + j.error);
    for (const c of j.channels) {
      const age = now - c.created;
      if (c.is_general || age < days * DAY || age >= (days + 14) * DAY || state.prompted[c.id] || state.done[c.id] || !c.creator) continue;
      log(`prompt #${c.name} -> creator ${c.creator} (${Math.floor(age / DAY)} days old)`);
      if (apply) {
        const dm = await api('conversations.open', { users: c.creator, ...t });
        if (!dm.ok) { log('  cannot DM creator: ' + dm.error); out.skipped.push(c.name); continue; }
        const msg = await api('chat.postMessage', { channel: dm.channel.id, text:
          `Hi! <#${c.id}> is about a month old. Do you still want it?\n• React :${yes}: to keep it\n• React :${no}: or ignore this to let it be archived in ${grace} days (it gets renamed zzz-${c.name}; nothing is deleted)` });
        if (!msg.ok) { log('  DM failed: ' + msg.error); out.skipped.push(c.name); continue; }
        state.prompted[c.id] = { name: c.name, creator: c.creator, dm: dm.channel.id, ts: msg.ts, promptedAt: now };
      }
      out.prompted.push(c.name);
    }
    cursor = j.response_metadata?.next_cursor;
  } while (cursor);
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const a = process.argv.slice(2), flag = (n, d) => { const i = a.indexOf(n); return i < 0 ? d : a[i + 1]; };
  const token = process.env.SLACK_TOKEN; if (!token) { console.error('SLACK_TOKEN required'); process.exit(1); }
  const api = async (m, p) => { for (;;) {
    const r = await fetch('https://slack.com/api/' + m, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: new URLSearchParams(p) });
    if (r.status === 429) { await new Promise((s) => setTimeout(s, (Number(r.headers.get('retry-after')) || 5) * 1000)); continue; }
    return r.json(); } };
  const file = flag('--state', 'lifecycle-state.json');
  const state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const apply = a.includes('--apply');
  console.log(apply ? 'APPLY' : 'DRY RUN');
  const r = await lifecycle(api, { apply, team: flag('--team'), days: +flag('--days', 30), grace: +flag('--grace', 7), keepActive: +flag('--keep-active', 20), yes: flag('--yes-emoji', KEEP), no: flag('--no-emoji', DROP) }, state);
  if (apply) writeFileSync(file, JSON.stringify(state, null, 1));
  console.log(`prompted ${r.prompted.length}, kept ${r.kept.length}, archived ${r.archived.length}, skipped ${r.skipped.length}`);
}
