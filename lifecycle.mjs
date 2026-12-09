#!/usr/bin/env node
// asks a channel's creator "still want this?" about a month in, with two buttons. keep = stays.
// archive, or no answer for a week = renamed zzz-<name> and archived (nothing gets deleted).
//
//   SLACK_TOKEN=xoxb-... node lifecycle.mjs --team T... [--apply]            one pass (cron it daily): sends prompts, archives the unanswered
//   SLACK_TOKEN=xoxb-... SLACK_APP_TOKEN=xapp-... node lifecycle.mjs serve   listens for button clicks (socket mode) and does a pass every hour
//
// the archive notices (here and from mothball's --notify) have a bring-it-back button the creator can press; set SLACK_ADMIN_TOKEN if the bot cant unarchive on its own
// flags: --days 30  --grace 7  --keep-active 20  --state lifecycle-state.json
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const DAY = 86400;
export const KEEP_ID = 'lifecycle_keep', DROP_ID = 'lifecycle_drop', RESTORE_ID = 'lifecycle_restore';

export const prompt = (c, grace) => [
  { type: 'section', text: { type: 'mrkdwn', text: `hey, <#${c.id}> is about a month old now. you still want it?\nif you dont press anything it gets archived in ${grace} days (renamed zzz-${c.name}, nothing gets deleted and an admin can bring it back)` } },
  { type: 'actions', elements: [
    { type: 'button', style: 'primary', action_id: KEEP_ID, value: c.id, text: { type: 'plain_text', text: ':yesyes: keep it', emoji: true } },
    { type: 'button', style: 'danger', action_id: DROP_ID, value: c.id, text: { type: 'plain_text', text: ':no-no: archive it', emoji: true } },
  ] },
];
export const withRestore = (text, id) => [
  { type: 'section', text: { type: 'mrkdwn', text } },
  { type: 'actions', elements: [{ type: 'button', style: 'primary', action_id: RESTORE_ID, value: id, text: { type: 'plain_text', text: ':neocat: bring it back', emoji: true } }] },
];
const say = {
  restored: (id) => `its back :yesyes: <#${id}>`,
  restoredZzz: (id, zzz) => `its back <#${id}> but i couldnt put the old name back so its still called ${zzz}, rename it urself or ask an admin`,
  cantRestore: (why) => `couldnt bring it back (${why}), ask an admin and they can`,
  mothballed: (name, zzz, months) => `hey, i archived #${name} cause nobody said anything in it for ${months} months (its called ${zzz} now, nothing got deleted). if you still want it press the button and its back`,
  kept: (id) => `ok keeping <#${id}> :yesyes:`,
  archived: (name, zzz) => `ok, archived #${name}. its called ${zzz} now and nothing got deleted. changed ur mind? press the button`,
  expired: (name, zzz) => `didnt hear back so i archived #${name} (${zzz} now). nothing got deleted, press the button if you want it back`,
};

async function archive(api, id, name, team, log) {
  const zzz = ('zzz-' + name).slice(0, 80), t = team ? { team_id: team } : {};
  const rn = await api('conversations.rename', { channel: id, name: zzz, ...t });
  if (!rn.ok) { log(`  rename failed for #${name}: ${rn.error}, leaving it alone`); return null; }
  const ar = await api('conversations.archive', { channel: id, ...t });
  if (!ar.ok) { log(`  archive failed for #${name}: ${ar.error}`); return null; }
  return zzz;
}

// someone pressed a button on a prompt. returns what happened (or null if it wasn't theirs to press)
export async function answer(api, o, state, { channel, user, choice, now = Date.now() / 1000, log = console.log }) {
  const p = state.prompted?.[channel];
  if (!p || p.creator !== user) return null;
  let text;
  if (choice === 'keep') { state.done[channel] = { name: p.name, result: 'kept', at: now }; text = say.kept(channel); }
  else {
    log(`archive #${p.name} (creator said no)`);
    const zzz = await archive(api, channel, p.name, o.team, log); if (!zzz) return null;
    state.done[channel] = { name: p.name, result: 'archived', at: now }; text = say.archived(p.name, zzz);
  }
  delete state.prompted[channel];
  let blocks = [{ type: 'section', text: { type: 'mrkdwn', text } }];
  if (choice !== 'keep') { state.archived ??= {}; state.archived[channel] = { name: p.name, zzz: ('zzz-' + p.name).slice(0, 80), creator: p.creator, dm: p.dm, ts: p.ts }; blocks = withRestore(text, channel); }
  await api('chat.update', { channel: p.dm, ts: p.ts, text, blocks: JSON.stringify(blocks) });
  return choice;
}

// bring a channel back: unarchive (bot first, then the admin token if there is one), put the old name back
export async function restore(api, o, state, { channel, user, now = Date.now() / 1000, log = console.log }) {
  const a = state.archived?.[channel];
  if (!a || a.creator !== user) return null;
  const t = o.team ? { team_id: o.team } : {};
  const edit = (text, blocks) => api('chat.update', { channel: a.dm, ts: a.ts, text, blocks: JSON.stringify(blocks || [{ type: 'section', text: { type: 'mrkdwn', text } }]) });
  let u = await api('conversations.unarchive', { channel, ...t });
  if (!u.ok && o.adminApi) u = await o.adminApi('admin.conversations.unarchive', { channel_id: channel });
  if (!u.ok) { log(`restore #${a.name} failed: ${u.error}`); await edit(say.cantRestore(u.error), withRestore(say.cantRestore(u.error), channel)); return null; }
  const rn = await api('conversations.rename', { channel, name: a.name, ...t });
  log(`restored #${a.name}` + (rn.ok ? '' : ` (rename failed: ${rn.error})`));
  await edit(rn.ok ? say.restored(channel) : say.restoredZzz(channel, a.zzz));
  delete state.archived[channel]; state.done ??= {}; state.done[channel] = { name: a.name, result: 'restored', at: now };
  return 'restore';
}

// tell a creator their channel got archived, with a bring-it-back button (used by mothball too)
export async function notifyArchived(api, o, state, { id, name, zzz, creator, months }) {
  const t = o.team ? { team_id: o.team } : {};
  const dm = await api('conversations.open', { users: creator, ...t }); if (!dm.ok) return false;
  const text = say.mothballed(name, zzz, months);
  const m = await api('chat.postMessage', { channel: dm.channel.id, text, blocks: JSON.stringify(withRestore(text, id)) }); if (!m.ok) return false;
  state.archived ??= {}; state.archived[id] = { name, zzz, creator, dm: dm.channel.id, ts: m.ts };
  return true;
}
export const loadState = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {});
export const saveState = (file, s) => writeFileSync(file, JSON.stringify(s, null, 1));

export async function lifecycle(api, o, state, now = Date.now() / 1000, log = console.log) {
  const { days = 30, grace = 7, keepActive = 20, apply = false, team } = o;
  const t = team ? { team_id: team } : {};
  state.prompted ??= {}; state.done ??= {};
  const out = { prompted: [], kept: [], archived: [], skipped: [] };

  // 1. anything we asked a while ago that nobody answered
  for (const [id, p] of Object.entries(state.prompted)) {
    if (now - p.promptedAt < grace * DAY) continue;
    if (keepActive > 0) { // no answer, but if people are clearly using it, leave it be
      const h = await api('conversations.history', { channel: id, oldest: String(now - 14 * DAY), limit: '200' });
      const real = (h.messages || []).filter((m) => !m.subtype);
      if (real.length >= keepActive) {
        log(`keep   #${p.name} (no answer, but ${real.length} messages in 14 days)`);
        state.done[id] = { name: p.name, result: 'kept-active', at: now }; delete state.prompted[id]; out.kept.push(p.name); continue;
      }
    }
    log(`archive #${p.name} (no answer in ${grace} days)`);
    if (apply) {
      const zzz = await archive(api, id, p.name, team, log); if (!zzz) { out.skipped.push(p.name); continue; }
      state.done[id] = { name: p.name, result: 'archived', at: now }; delete state.prompted[id];
      const t = say.expired(p.name, zzz);
      const m = await api('chat.postMessage', { channel: p.dm, text: t, blocks: JSON.stringify(withRestore(t, id)) });
      state.archived ??= {}; state.archived[id] = { name: p.name, zzz, creator: p.creator, dm: p.dm, ts: m.ts };
    }
    out.archived.push(p.name);
  }

  // 2. ask about channels that just turned `days` old. only recent ones, the old backlog is mothball's job
  let cursor = '';
  do {
    const j = await api('conversations.list', { types: 'public_channel', exclude_archived: 'true', limit: '1000', ...(cursor && { cursor }), ...t });
    if (!j.ok) throw new Error('conversations.list: ' + j.error);
    for (const c of j.channels) {
      const age = now - c.created;
      if (c.is_general || age < days * DAY || age >= (days + 14) * DAY || state.prompted[c.id] || state.done[c.id] || !c.creator) continue;
      log(`prompt #${c.name} -> ${c.creator} (${Math.floor(age / DAY)} days old)`);
      if (apply) {
        const dm = await api('conversations.open', { users: c.creator, ...t });
        if (!dm.ok) { log('  cant dm the creator: ' + dm.error); out.skipped.push(c.name); continue; }
        const blocks = prompt(c, grace);
        const msg = await api('chat.postMessage', { channel: dm.channel.id, text: `is <#${c.id}> still wanted? (a month old now)`, blocks: JSON.stringify(blocks) });
        if (!msg.ok) { log('  dm failed: ' + msg.error); out.skipped.push(c.name); continue; }
        state.prompted[c.id] = { name: c.name, creator: c.creator, dm: dm.channel.id, ts: msg.ts, promptedAt: now };
      }
      out.prompted.push(c.name);
    }
    cursor = j.response_metadata?.next_cursor;
  } while (cursor);
  return out;
}

// ---- cli ----
const flagOf = (a) => (n, d) => { const i = a.indexOf(n); return i < 0 ? d : a[i + 1]; };
function makeApi(token) {
  return async (m, p) => { for (;;) {
    const r = await fetch('https://slack.com/api/' + m, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: new URLSearchParams(p) });
    if (r.status === 429) { await new Promise((s) => setTimeout(s, (Number(r.headers.get('retry-after')) || 5) * 1000)); continue; }
    return r.json(); } };
}

// one socket mode message. acks first (slack wants it fast), then acts on button clicks
export async function handleEnvelope(m, send, close, api, o, load, save) {
  if (m.envelope_id) send({ envelope_id: m.envelope_id });
  if (m.type === 'disconnect') return close();
  const pl = m.payload;
  if (m.type !== 'interactive' || pl?.type !== 'block_actions') return;
  const a = pl.actions?.[0]; if (![KEEP_ID, DROP_ID, RESTORE_ID].includes(a?.action_id)) return;
  const st = load(), who = { channel: a.value, user: pl.user.id };
  const r = a.action_id === RESTORE_ID ? await restore(api, o, st, who) : await answer(api, o, st, { ...who, choice: a.action_id === KEEP_ID ? 'keep' : 'drop' });
  if (r) save(st);
}

// socket mode with no dependencies (node has WebSocket built in)
async function serve(api, o, load, save, appToken) {
  const open = async () => (await (await fetch('https://slack.com/api/apps.connections.open', { method: 'POST', headers: { Authorization: `Bearer ${appToken}` } })).json());
  const pass = async () => { const st = load(); try { await lifecycle(api, { ...o, apply: true }, st); } catch (e) { console.error('pass failed:', e.message); } save(st); };
  await pass(); setInterval(pass, 3600 * 1000);
  for (let tries = 0; ; ) {
    const c = await open();
    if (!c.ok) { console.error('apps.connections.open:', c.error); await new Promise((s) => setTimeout(s, Math.min(60000, 2000 * ++tries))); continue; }
    tries = 0;
    await new Promise((done) => {
      const ws = new WebSocket(c.url);
      ws.onopen = () => console.log('listening for button clicks');
      ws.onmessage = (ev) => handleEnvelope(JSON.parse(ev.data), (x) => ws.send(JSON.stringify(x)), () => ws.close(), api, o, load, save);
      ws.onclose = done; ws.onerror = () => {};
    });
    console.log('socket closed, reconnecting'); await new Promise((s) => setTimeout(s, 1000));
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const a = process.argv.slice(2), flag = flagOf(a);
  const token = process.env.SLACK_TOKEN; if (!token) { console.error('SLACK_TOKEN required'); process.exit(1); }
  const api = makeApi(token), file = flag('--state', 'lifecycle-state.json');
  const load = () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {});
  const save = (s) => writeFileSync(file, JSON.stringify(s, null, 1));
  const o = { team: flag('--team'), days: +flag('--days', 30), grace: +flag('--grace', 7), keepActive: +flag('--keep-active', 20) };
  if (a.includes('serve')) {
    const app = process.env.SLACK_APP_TOKEN; if (!app) { console.error('SLACK_APP_TOKEN (xapp-, connections:write) required for serve'); process.exit(1); }
    await serve(api, process.env.SLACK_ADMIN_TOKEN ? { ...o, adminApi: makeApi(process.env.SLACK_ADMIN_TOKEN) } : o, load, save, app);
  } else {
    const apply = a.includes('--apply'), st = load();
    console.log(apply ? 'APPLY' : 'DRY RUN');
    const r = await lifecycle(api, { ...o, apply }, st);
    if (apply) save(st);
    console.log(`prompted ${r.prompted.length}, kept ${r.kept.length}, archived ${r.archived.length}, skipped ${r.skipped.length}`);
  }
}
