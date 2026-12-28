#!/usr/bin/env node
import { notifyArchived, loadState, saveState, keptByPerson } from './lifecycle.mjs';
// mothball: renames dead channels zzz-<name> and archives them. Barely-used ones are only deleted with --allow-delete (admin.conversations.delete).
// Usage: SLACK_TOKEN=xoxp-... node mothball.mjs [--apply] [--only prefix] [--include-new] [--allow-delete] [--join] [--notify] [--months 18] [--team T...]
// Dry run unless --apply is given.
const args = process.argv.slice(2);
const flag = (n, d) => { const i = args.indexOf(n); return i < 0 ? d : args[i + 1]; };
const APPLY = args.includes('--apply');
const MONTHS = Number(flag('--months', 18));
const TEAM = flag('--team', undefined);
const ONLY = flag('--only', '');
const NOTIFY = args.includes('--notify'); // dm each creator a bring-it-back button (needs lifecycle.mjs serve running to answer it)
const STATE = flag('--state', 'lifecycle-state.json');
const JOIN = args.includes('--join'); // bots can only read channels they're in; joining is a visible side effect, so it's opt-in (always on with --apply)
const ALLOW_DELETE = args.includes('--allow-delete'); // default: archive everything dead, never delete
const MIN_MESSAGES = 10; // fewer than this ...
const MIN_DAYS = 3; // ... and fewer than this many active days => "barely used"
const TOKEN = process.env.SLACK_TOKEN;
if (!TOKEN) { console.error('SLACK_TOKEN required'); process.exit(1); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, params = {}, token = TOKEN) {
  for (;;) {
    const body = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]));
    const res = await fetch(`https://slack.com/api/${method}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    if (res.status === 429) { await sleep((Number(res.headers.get('retry-after')) || 5) * 1000); continue; }
    const j = await res.json();
    if (!j.ok && j.error === 'ratelimited') { await sleep(5000); continue; }
    return j;
  }
}

const cutoff = Date.now() / 1000 - MONTHS * 30.44 * 86400;

async function listChannels() {
  const out = []; let cursor;
  do {
    const j = await api('conversations.list', { types: 'public_channel', exclude_archived: true, limit: 200, cursor, team_id: TEAM });
    if (!j.ok) throw new Error('conversations.list: ' + j.error);
    out.push(...j.channels); cursor = j.response_metadata?.next_cursor;
  } while (cursor);
  return out;
}

// Returns {count, days, latest} using real messages only (join/leave etc. subtypes excluded).
async function stats(id) {
  let count = 0, latest = 0; const days = new Set(); let cursor;
  do {
    const j = await api('conversations.history', { channel: id, limit: 999, cursor });
    if (!j.ok) return { error: j.error };
    for (const m of j.messages) {
      if (m.subtype && !['bot_message', 'thread_broadcast', 'me_message', 'file_share'].includes(m.subtype)) continue;
      count++; const ts = Number(m.ts); latest = Math.max(latest, ts);
      days.add(new Date(ts * 1000).toISOString().slice(0, 10));
    }
    cursor = j.response_metadata?.next_cursor;
  } while (cursor && count < 1000);
  return { count, days: days.size, latest };
}

const kept = loadState(STATE); // answers given to lifecycle.mjs's prompts
const channels = await listChannels();
console.log(`${channels.length} public channels; cutoff ${new Date(cutoff * 1000).toISOString().slice(0, 10)}; ${APPLY ? 'APPLY' : 'DRY RUN'}`);
const plan = [];
for (const c of channels) {
  if (c.is_general || (ONLY && !c.name.startsWith(ONLY))) continue;
  if (keptByPerson(kept, c.id)) { plan.push({ c, action: 'keep', why: 'someone said keep it' }); continue; }
  if (c.created > cutoff && !args.includes('--include-new')) { plan.push({ c, action: 'keep', why: 'created within window' }); continue; }
  let s = await stats(c.id), joined = false;
  if (s.error === 'not_in_channel' && (JOIN || APPLY)) {
    const jn = await api('conversations.join', { channel: c.id, team_id: TEAM });
    if (jn.ok) { joined = true; s = await stats(c.id); }
  }
  // leave again unless we're about to archive it anyway
  if (joined && (s.error || s.latest > cutoff)) await api('conversations.leave', { channel: c.id, team_id: TEAM });
  if (s.error) { plan.push({ c, action: 'skip', why: s.error === 'not_in_channel' ? 'bot is not a member (use --join to let it read)' : s.error }); continue; }
  if (s.latest > cutoff) { plan.push({ c, action: 'keep', why: 'active', s }); continue; }
  const barely = s.count < MIN_MESSAGES && s.days < MIN_DAYS;
  plan.push({ c, action: barely && ALLOW_DELETE ? 'delete' : 'archive', barely, why: `${s.count} msgs/${s.days} days, last ${s.latest ? new Date(s.latest * 1000).toISOString().slice(0, 10) : 'never'}`, s });
}
for (const p of plan) console.log(p.action.padEnd(8), '#' + p.c.name.padEnd(30), p.why);

if (!APPLY) process.exit(0);
for (const p of plan) {
  const { c } = p;
  if (p.action === 'delete') {
    const j = await api('admin.conversations.delete', { channel_id: c.id }, process.env.SLACK_ADMIN_TOKEN || TOKEN);
    console.log('deleted', c.name, j.ok ? 'ok' : j.error);
  } else if (p.action === 'archive') {
    const name = `zzz-${c.name}`.slice(0, 80);
    const r = await api('conversations.rename', { channel: c.id, name, team_id: TEAM });
    // a failed rename (name taken, etc.) must not leave a half-done channel: skip archiving it
    if (!r.ok) { console.log('skipped ', c.name, 'rename failed:', r.error); continue; }
    const a = await api('conversations.archive', { channel: c.id, team_id: TEAM });
    console.log('archived', c.name, '->', name, a.ok ? 'ok' : 'archive failed: ' + a.error);
    if (a.ok && NOTIFY && c.creator) { const st = loadState(STATE); st.archived ??= {}; const ok = await notifyArchived(api, { team: TEAM }, st, { id: c.id, name: c.name, zzz: name, creator: c.creator, months: MONTHS }); saveState(STATE, st); console.log('  ', ok ? 'told the creator' : 'couldnt dm the creator'); }
  }
}
