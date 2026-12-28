#!/usr/bin/env node
// asks "still want this channel?" about a month in. it posts in the channel itself, pings the creator and the channel
// managers, and has two buttons. keep = stays. archive, or nobody pressing anything for a week = renamed zzz-<name> and
// archived (nothing gets deleted). whoever presses gets named in the message, so you can see who did it.
// if the post fails for some reason it group-dms the creator and managers instead (creator first, max 8).
//
//   SLACK_TOKEN=xoxb-... node lifecycle.mjs --team T... [--apply]            one pass (cron it daily): sends prompts, archives the unanswered
//   SLACK_TOKEN=xoxb-... SLACK_APP_TOKEN=xapp-... node lifecycle.mjs serve   listens for button clicks (socket mode) and does a pass every hour
//
// optional: NEMO_API_URL + NEMO_API_KEY (see nemo.mjs) to find the channel managers, SLACK_ADMIN_TOKEN (admin user token) to
// unarchive when the bot cant. without nemo only the creator is pinged and can press.
// flags: --days 30  --grace 7  --keep-active 20  --state lifecycle-state.json
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { nemo as makeNemo } from './nemo.mjs';

const DAY = 86400;
export const KEEP_ID = 'lifecycle_keep', DROP_ID = 'lifecycle_drop', RESTORE_ID = 'lifecycle_restore';

const uniq = (a) => [...new Set(a.filter(Boolean))];
// a group dm holds at most 8 people besides the bot, so the creator goes first and the managers fill the rest
export const dmUsers = (creator, managers = []) => uniq([creator, ...managers]).slice(0, 8).join(',');
const ping = (users) => users.map((u) => `<@${u}>`).join(' ');
const plain = (text) => [{ type: 'section', text: { type: 'mrkdwn', text } }];

export const promptText = (c, grace, who = []) =>
  `${who.length ? `hey ${ping(who)}, ` : 'hey, '}<#${c.id}> is about a month old now. you still want it?\nif nobody presses anything it gets archived in ${grace} days (renamed \`zzz-${c.name}\`, nothing gets deleted and it can be brought back)`;
export const prompt = (c, grace, who = []) => [
  ...plain(promptText(c, grace, who)),
  { type: 'actions', elements: [
    { type: 'button', style: 'primary', action_id: KEEP_ID, value: c.id, text: { type: 'plain_text', text: ':yesyes: keep it', emoji: true } },
    { type: 'button', style: 'danger', action_id: DROP_ID, value: c.id, text: { type: 'plain_text', text: ':no-no: archive it', emoji: true } },
  ] },
];
export const withRestore = (text, id) => [
  ...plain(text),
  { type: 'actions', elements: [{ type: 'button', style: 'primary', action_id: RESTORE_ID, value: id, text: { type: 'plain_text', text: ':neocat: bring it back', emoji: true } }] },
];
const say = {
  kept: (id, by) => `<@${by}> said keep it, so <#${id}> stays :yesyes:`,
  archivedBy: (name, zzz, by) => `<@${by}> archived #${name}. its called \`${zzz}\` now and nothing got deleted`,
  timedOut: (name, zzz, grace) => `nobody answered in ${grace} days so #${name} got archived (\`${zzz}\` now). nothing got deleted`,
  mothballed: (name, zzz, months) => `hey, i archived #${name} cause nobody said anything in it for ${months} months (its called \`${zzz}\` now, nothing got deleted). if you still want it press the button and its back`,
  restored: (id, by) => `<@${by}> brought <#${id}> back :yesyes:`,
  restoredZzz: (id, by, zzz) => `<@${by}> brought <#${id}> back but i couldnt put the old name back so its still called \`${zzz}\`, rename it urself`,
  cantRestore: (why) => `couldnt bring it back (${why}), ask an admin and they can`,
};

async function archive(api, id, name, team, log) {
  const zzz = ('zzz-' + name).slice(0, 80), t = team ? { team_id: team } : {};
  const rn = await api('conversations.rename', { channel: id, name: zzz, ...t });
  if (!rn.ok) { log(`  rename failed for #${name}: ${rn.error}, leaving it alone`); return null; }
  const ar = await api('conversations.archive', { channel: id, ...t });
  if (!ar.ok) { log(`  archive failed for #${name}: ${ar.error}`); return null; }
  return zzz;
}
const edit = (api, rec, text, blocks) => api('chat.update', { channel: rec.msgChannel, ts: rec.ts, text, blocks: JSON.stringify(blocks || plain(text)) });

// who may press a button: the creator, anyone we already know is a manager, or anyone nemo says is one
async function canAnswer(o, id, rec, user) {
  if (user === rec.creator || rec.managers?.includes(user)) return true;
  try { return (await o.nemo?.isManager?.(id, user)) === true; } catch { return false; }
}

// archive in the right order. a message in a channel cant be edited once the channel is archived, so for those we edit first
// and put the prompt back if the archive then fails. the "bring it back" button goes to a DM, since buttons in an archived channel are dead
async function archiveFlow(api, o, state, id, p, { by, text, now, log }) {
  const inChannel = p.msgChannel === id, zzz = ('zzz-' + p.name).slice(0, 80);
  const finalText = text(zzz);
  if (inChannel) await edit(api, p, finalText);
  if (!(await archive(api, id, p.name, o.team, log))) {
    if (inChannel) await edit(api, p, promptText({ id, name: p.name }, o.grace ?? 7, [p.creator, ...(p.managers || [])]), prompt({ id, name: p.name }, o.grace ?? 7, uniq([p.creator, ...(p.managers || [])])));
    return null;
  }
  state.done[id] = { name: p.name, result: 'archived', by: by || 'timeout', at: now }; delete state.prompted[id];
  state.archived ??= {};
  if (inChannel) await notifyArchived(api, o, state, { id, name: p.name, zzz, creator: p.creator, managers: p.managers, to: dmUsers(p.creator, [by, ...(p.managers || [])]), text: (by ? say.archivedBy(p.name, zzz, by) : say.timedOut(p.name, zzz, o.grace ?? 7)) + '. press the button if you want it back' });
  else { state.archived[id] = { name: p.name, zzz, creator: p.creator, managers: p.managers, msgChannel: p.msgChannel, ts: p.ts }; await edit(api, p, finalText, withRestore(finalText, id)); }
  return zzz;
}

// someone pressed a button on a prompt. returns what happened (null if it wasnt theirs to press, or it failed)
export async function answer(api, o, state, { channel, user, choice, now = Date.now() / 1000, log = console.log }) {
  const p = state.prompted?.[channel];
  if (!p || !(await canAnswer(o, channel, p, user))) return null;
  if (choice === 'keep') {
    state.done[channel] = { name: p.name, result: 'kept', by: user, at: now }; delete state.prompted[channel];
    await edit(api, p, say.kept(channel, user)); return 'keep';
  }
  log(`archive #${p.name} (${user} said archive)`);
  return (await archiveFlow(api, o, state, channel, p, { by: user, text: (zzz) => say.archivedBy(p.name, zzz, user), now, log })) ? 'drop' : null;
}

// bring a channel back: unarchive (bot first, then the admin token if there is one), put the old name back, say who did it
export async function restore(api, o, state, { channel, user, now = Date.now() / 1000, log = console.log }) {
  const a = state.archived?.[channel];
  if (!a || !(await canAnswer(o, channel, a, user))) return null;
  const t = o.team ? { team_id: o.team } : {};
  let u = await api('conversations.unarchive', { channel, ...t });
  if (!u.ok && o.adminApi) u = await o.adminApi('admin.conversations.unarchive', { channel_id: channel });
  if (!u.ok) { log(`restore #${a.name} failed: ${u.error}`); const m = say.cantRestore(u.error); await edit(api, a, m, withRestore(m, channel)); return null; }
  const rn = await api('conversations.rename', { channel, name: a.name, ...t });
  log(`restored #${a.name}` + (rn.ok ? '' : ` (rename failed: ${rn.error})`));
  const text = rn.ok ? say.restored(channel, user) : say.restoredZzz(channel, user, a.zzz);
  await edit(api, a, text);
  await api('chat.postMessage', { channel, text }); // in the channel itself, so everyone can see who brought it back
  delete state.archived[channel]; state.done ??= {}; state.done[channel] = { name: a.name, result: 'restored', by: user, at: now };
  return 'restore';
}

// dm someone that a channel got archived, with a bring-it-back button (mothball.mjs --notify uses this too)
export async function notifyArchived(api, o, state, { id, name, zzz, creator, managers = [], months, to = creator, text }) {
  const t = o.team ? { team_id: o.team } : {};
  const dm = await api('conversations.open', { users: to, ...t }); if (!dm.ok) return false;
  const msg = text || say.mothballed(name, zzz, months);
  const m = await api('chat.postMessage', { channel: dm.channel.id, text: msg, blocks: JSON.stringify(withRestore(msg, id)) }); if (!m.ok) return false;
  state.archived ??= {}; state.archived[id] = { name, zzz, creator, managers, msgChannel: dm.channel.id, ts: m.ts };
  return true;
}
// someone pressed keep or "bring it back" on it, so nothing automatic should archive it again
export const keptByPerson = (state, id) => ['kept', 'restored'].includes(state.done?.[id]?.result);
export const loadState = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {});
export const saveState = (file, s) => writeFileSync(file, JSON.stringify(s, null, 1));

// ask in the channel (pinging creator + managers); if it cant post there, dm the creator
async function ask(api, o, state, c, now, log) {
  const t = o.team ? { team_id: o.team } : {};
  const managers = uniq((await o.nemo?.managers?.(c.id).catch?.(() => null)) || []);
  const who = uniq([c.creator, ...managers]);
  const rec = { name: c.name, creator: c.creator, managers, promptedAt: now };
  // posting restrictions dont apply to the bot, so it always posts in the channel. it only dms if the post itself fails
  await api('conversations.join', { channel: c.id, ...t }); // the bot has to be in a channel to post there
  const post = await api('chat.postMessage', { channel: c.id, text: promptText(c, o.grace ?? 7, who), blocks: JSON.stringify(prompt(c, o.grace ?? 7, who)) });
  if (post.ok) return Object.assign(rec, { msgChannel: c.id, ts: post.ts });
  log(`  cant post in #${c.name} (${post.error}), dming them instead`);
  const dm = await api('conversations.open', { users: dmUsers(c.creator, managers), ...t });
  if (!dm.ok) { log('  cant dm them: ' + dm.error); return null; }
  const m = await api('chat.postMessage', { channel: dm.channel.id, text: promptText(c, o.grace ?? 7, who), blocks: JSON.stringify(prompt(c, o.grace ?? 7, who)) });
  if (!m.ok) { log('  dm failed: ' + m.error); return null; }
  return Object.assign(rec, { msgChannel: dm.channel.id, ts: m.ts });
}

export async function lifecycle(api, o, state, now = Date.now() / 1000, log = console.log) {
  const { days = 30, grace = 7, keepActive = 20, apply = false, team } = o;
  o = { ...o, grace };
  const t = team ? { team_id: team } : {};
  state.prompted ??= {}; state.done ??= {};
  const out = { prompted: [], kept: [], archived: [], skipped: [] };

  // 1. anything we asked a while ago that nobody answered
  for (const [id, p] of Object.entries(state.prompted)) {
    if (now - p.promptedAt < grace * DAY) continue;
    // someone else may have archived (or removed) it meanwhile: stop tracking it, or every pass retries and fails
    const info = await api('conversations.info', { channel: id });
    if (info.ok ? info.channel?.is_archived : info.error === 'channel_not_found') {
      log(`drop   #${p.name} (already ${info.ok ? 'archived' : 'gone'})`);
      if (apply) {
        state.done[id] = { name: p.name, result: 'archived-elsewhere', at: now }; delete state.prompted[id];
        if (p.msgChannel !== id) await edit(api, p, `#${p.name} was already archived, nothing to do`);
      }
      continue;
    }
    if (keepActive > 0) { // nobody answered, but if people are clearly using it, leave it be
      const h = await api('conversations.history', { channel: id, oldest: String(now - 14 * DAY), limit: '200' });
      const real = (h.messages || []).filter((m) => !m.subtype && m.ts !== p.ts);
      if (real.length >= keepActive) {
        log(`keep   #${p.name} (nobody answered, but ${real.length} messages in 14 days)`);
        state.done[id] = { name: p.name, result: 'kept-active', at: now }; delete state.prompted[id]; out.kept.push(p.name);
        if (apply) await edit(api, p, `nobody answered but people are using <#${id}>, so it stays`);
        continue;
      }
    }
    log(`archive #${p.name} (nobody answered in ${grace} days)`);
    if (apply) {
      if (!(await archiveFlow(api, o, state, id, p, { by: null, text: (zzz) => say.timedOut(p.name, zzz, grace), now, log }))) { out.skipped.push(p.name); continue; }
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
      log(`prompt #${c.name} (${Math.floor(age / DAY)} days old, made by ${c.creator})`);
      if (apply) {
        const rec = await ask(api, o, state, c, now, log);
        if (!rec) { out.skipped.push(c.name); continue; }
        state.prompted[c.id] = rec;
      }
      out.prompted.push(c.name);
    }
    cursor = j.response_metadata?.next_cursor;
  } while (cursor);
  return out;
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

// ---- cli ----
const flagOf = (a) => (n, d) => { const i = a.indexOf(n); return i < 0 ? d : a[i + 1]; };
function makeApi(token) {
  return async (m, p) => { for (;;) {
    const r = await fetch('https://slack.com/api/' + m, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: new URLSearchParams(p) });
    if (r.status === 429) { await new Promise((s) => setTimeout(s, (Number(r.headers.get('retry-after')) || 5) * 1000)); continue; }
    return r.json(); } };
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const a = process.argv.slice(2), flag = flagOf(a);
  const token = process.env.SLACK_TOKEN; if (!token) { console.error('SLACK_TOKEN required'); process.exit(1); }
  const api = makeApi(token), file = flag('--state', 'lifecycle-state.json');
  const load = () => loadState(file), save = (s) => saveState(file, s);
  const o = { team: flag('--team'), days: +flag('--days', 30), grace: +flag('--grace', 7), keepActive: +flag('--keep-active', 20),
    nemo: makeNemo(process.env.NEMO_API_URL, process.env.NEMO_API_KEY), adminApi: process.env.SLACK_ADMIN_TOKEN ? makeApi(process.env.SLACK_ADMIN_TOKEN) : undefined };
  if (a.includes('serve')) {
    const app = process.env.SLACK_APP_TOKEN; if (!app) { console.error('SLACK_APP_TOKEN (xapp-, connections:write) required for serve'); process.exit(1); }
    await serve(api, o, load, save, app);
  } else {
    const apply = a.includes('--apply'), st = load();
    console.log(apply ? 'APPLY' : 'DRY RUN');
    const r = await lifecycle(api, { ...o, apply }, st);
    if (apply) save(st);
    console.log(`prompted ${r.prompted.length}, kept ${r.kept.length}, archived ${r.archived.length}, skipped ${r.skipped.length}`);
  }
}
