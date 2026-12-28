import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lifecycle, answer, prompt, promptText, handleEnvelope, restore, notifyArchived, withRestore, KEEP_ID, DROP_ID, RESTORE_ID } from '../lifecycle.mjs';
import { nemo as makeNemo } from '../nemo.mjs';
const DAY = 86400, NOW = 2_000_000_000, quiet = () => {};

function fake({ channels = [], history = {}, failRename = false, failUnarchive = false, failArchive = false, failPost = false, restricted = false } = {}) {
  const calls = [];
  const api = async (m, p) => { calls.push([m, p]);
    if (m === 'conversations.info') return { ok: true, channel: { properties: restricted ? { posting_restricted_to: { type: ['admin'], user: ['U9'] }, threads_restricted_to: { type: ['ra'] } } : {} } };
    if (m === 'conversations.list') return { ok: true, channels };
    if (m === 'conversations.open') return { ok: true, channel: { id: 'D' + p.users } };
    if (m === 'chat.postMessage') return failPost && p.channel.startsWith('C') ? { ok: false, error: 'restricted_action' } : { ok: true, ts: '111.1' };
    if (m === 'conversations.history') return { ok: true, messages: history[p.channel] || [] };
    if (m === 'conversations.rename' && failRename) return { ok: false, error: 'name_taken' };
    if (m === 'conversations.archive' && failArchive) return { ok: false, error: 'cant' };
    if (m === 'conversations.unarchive' && failUnarchive) return { ok: false, error: 'method_not_supported_for_channel_type' };
    return { ok: true }; };
  return { api, did: (m) => calls.filter((c) => c[0] === m), calls };
}
const ch = (id, name, ageDays) => ({ id, name, creator: 'U1', created: NOW - ageDays * DAY });
// a prompt posted in the channel itself (default) or in the creators dm
const asked = (ageDays = 1, extra = {}) => ({ prompted: { C2: { name: 'ripe', creator: 'U1', managers: ['U5'], msgChannel: 'C2', ts: '1', promptedAt: NOW - ageDays * DAY, ...extra } }, done: {} });
const nemoStub = (managers, isMgr = []) => ({ managers: async () => managers, isManager: async (c, u) => isMgr.includes(u) });

test('asks about a 31-day-old channel, not a 5-day-old or a 200-day-old one', async () => {
  const f = fake({ channels: [ch('C1', 'new', 5), ch('C2', 'ripe', 31), ch('C3', 'legacy', 200)] });
  const st = {}; const r = await lifecycle(f.api, { apply: true }, st, NOW, quiet);
  assert.deepEqual(r.prompted, ['ripe']); assert.equal(f.did('chat.postMessage').length, 1); assert.ok(st.prompted.C2);
});
test('posts in the channel, pinging the creator and the managers, with two buttons', async () => {
  const f = fake({ channels: [ch('C2', 'ripe', 31)] }); const st = {};
  await lifecycle(f.api, { apply: true, nemo: nemoStub(['U5', 'U1', 'U6']) }, st, NOW, quiet);
  const post = f.did('chat.postMessage')[0][1];
  assert.equal(post.channel, 'C2'); assert.equal(f.did('conversations.join')[0][1].channel, 'C2');
  assert.ok(post.text.includes('<@U1>') && post.text.includes('<@U5>') && post.text.includes('<@U6>'));
  assert.equal(post.text.match(/<@U1>/g).length, 1, 'creator not pinged twice');
  const blocks = JSON.parse(post.blocks), btns = blocks.find((b) => b.type === 'actions').elements;
  assert.deepEqual(btns.map((b) => b.action_id), [KEEP_ID, DROP_ID]); assert.ok(btns.every((b) => b.value === 'C2'));
  assert.ok(blocks[0].text.text.includes('zzz-ripe') && JSON.stringify(blocks).includes(':yesyes:') && JSON.stringify(blocks).includes(':no-no:'));
  assert.ok(!/[!]|please|kindly|we noticed/i.test(blocks[0].text.text), 'no corporate tone');
  assert.deepEqual(st.prompted.C2.managers, ['U5', 'U1', 'U6']); assert.equal(st.prompted.C2.msgChannel, 'C2');
});
test('no nemo: just the creator gets pinged', async () => {
  const f = fake({ channels: [ch('C2', 'ripe', 31)] });
  await lifecycle(f.api, { apply: true }, {}, NOW, quiet);
  assert.match(f.did('chat.postMessage')[0][1].text, /^hey <@U1>, /);
});
test('cant post in the channel: dms the creator instead', async () => {
  const f = fake({ channels: [ch('C2', 'ripe', 31)], failPost: true }); const st = {};
  await lifecycle(f.api, { apply: true }, st, NOW, quiet);
  assert.equal(st.prompted.C2.msgChannel, 'DU1'); assert.equal(f.did('chat.postMessage').at(-1)[1].channel, 'DU1');
  assert.ok(f.did('chat.postMessage').at(-1)[1].text.includes('<@U1>'));
});
test('the fallback dm is a group dm: creator first, managers after, capped at 8', async () => {
  const mgrs = ['U5', 'U1', ...Array.from({ length: 12 }, (_, i) => 'M' + i)];
  const f = fake({ channels: [ch('C2', 'ripe', 31)], failPost: true });
  await lifecycle(f.api, { apply: true, nemo: nemoStub(mgrs) }, {}, NOW, quiet);
  const users = f.did('conversations.open')[0][1].users.split(',');
  assert.equal(users.length, 8); assert.equal(users[0], 'U1'); assert.equal(users[1], 'U5'); assert.equal(new Set(users).size, 8);
});
test('timeout notice goes to the same group dm', async () => {
  const f = fake(); await lifecycle(f.api, { apply: true }, asked(8), NOW, quiet);
  assert.equal(f.did('conversations.open')[0][1].users, 'U1,U5');
});
test('posting restrictions are ignored: the bot posts in a restricted channel anyway', async () => {
  const f = fake({ channels: [ch('C2', 'ripe', 31)], restricted: true }); const st = {};
  await lifecycle(f.api, { apply: true }, st, NOW, quiet);
  assert.equal(f.did('conversations.info').length, 0, 'never even looks'); assert.equal(st.prompted.C2.msgChannel, 'C2'); assert.equal(f.did('chat.postMessage')[0][1].channel, 'C2');
});
test('a normal channel gets the channel post', async () => {
  const f = fake({ channels: [ch('C2', 'ripe', 31)] }); const st = {};
  await lifecycle(f.api, { apply: true }, st, NOW, quiet); assert.equal(st.prompted.C2.msgChannel, 'C2');
});
test('dry run sends and records nothing', async () => {
  const f = fake({ channels: [ch('C2', 'ripe', 31)] }); const st = {};
  const r = await lifecycle(f.api, {}, st, NOW, quiet);
  assert.deepEqual(r.prompted, ['ripe']); assert.equal(f.did('chat.postMessage').length, 0); assert.deepEqual(st.prompted, {});
});
test('never asks twice, never re-asks one that was answered', async () => {
  const f = fake({ channels: [ch('C2', 'ripe', 31)] });
  assert.deepEqual((await lifecycle(f.api, { apply: true }, asked(), NOW, quiet)).prompted, []);
  assert.deepEqual((await lifecycle(f.api, { apply: true }, { prompted: {}, done: { C2: { result: 'kept' } } }, NOW, quiet)).prompted, []);
});
test('keep: the message is edited to say who did it', async () => {
  const f = fake(); const st = asked();
  assert.equal(await answer(f.api, {}, st, { channel: 'C2', user: 'U1', choice: 'keep', now: NOW, log: quiet }), 'keep');
  assert.equal(f.did('conversations.archive').length, 0); assert.equal(st.done.C2.result, 'kept'); assert.equal(st.done.C2.by, 'U1'); assert.ok(!st.prompted.C2);
  const u = f.did('chat.update')[0][1]; assert.equal(u.channel, 'C2'); assert.equal(u.ts, '1'); assert.match(u.text, /<@U1> said keep it/);
  assert.ok(!u.blocks.includes('actions'), 'buttons are gone');
});
test('a manager can press the buttons too, and is the one named', async () => {
  const f = fake(); const st = asked();
  assert.equal(await answer(f.api, {}, st, { channel: 'C2', user: 'U5', choice: 'keep', now: NOW, log: quiet }), 'keep');
  assert.match(f.did('chat.update')[0][1].text, /<@U5>/); assert.equal(st.done.C2.by, 'U5');
});
test('a manager nemo knows about but we didnt store can press, a stranger cant', async () => {
  const f = fake(); const o = { nemo: nemoStub([], ['U7']) };
  assert.equal(await answer(f.api, o, asked(), { channel: 'C2', user: 'U7', choice: 'keep', now: NOW, log: quiet }), 'keep');
  const st = asked(); assert.equal(await answer(f.api, o, st, { channel: 'C2', user: 'U9', choice: 'drop', now: NOW, log: quiet }), null);
  assert.ok(st.prompted.C2 && f.did('conversations.archive').length === 0);
});
test('archive button in the channel: edits first (cant after), renames, archives, group-dms creator + managers a restore button', async () => {
  const f = fake(); const st = asked();
  assert.equal(await answer(f.api, {}, st, { channel: 'C2', user: 'U5', choice: 'drop', now: NOW, log: quiet }), 'drop');
  const order = f.calls.map((c) => c[0]);
  assert.ok(order.indexOf('chat.update') < order.indexOf('conversations.archive'), 'edit happens before the channel is archived');
  assert.equal(f.did('conversations.rename')[0][1].name, 'zzz-ripe'); assert.match(f.did('chat.update')[0][1].text, /<@U5> archived #ripe/);
  const dm = f.did('chat.postMessage')[0][1]; assert.equal(dm.channel, 'DU1,U5'); assert.match(dm.text, /<@U5> archived #ripe/); assert.ok(dm.blocks.includes(RESTORE_ID));
  assert.equal(st.archived.C2.msgChannel, 'DU1,U5'); assert.equal(st.done.C2.by, 'U5');
});
test('if the archive fails after the edit, the prompt is put back', async () => {
  const f = fake({ failArchive: true }); const st = asked();
  assert.equal(await answer(f.api, {}, st, { channel: 'C2', user: 'U1', choice: 'drop', now: NOW, log: quiet }), null);
  assert.ok(st.prompted.C2); const last = f.did('chat.update').at(-1)[1]; assert.ok(last.blocks.includes(DROP_ID));
});
test('archive button on a dm prompt: edit puts the restore button right there', async () => {
  const f = fake(); const st = asked(1, { msgChannel: 'D1' });
  await answer(f.api, {}, st, { channel: 'C2', user: 'U1', choice: 'drop', now: NOW, log: quiet });
  assert.ok(f.did('chat.update')[0][1].blocks.includes(RESTORE_ID)); assert.equal(st.archived.C2.msgChannel, 'D1'); assert.equal(f.did('chat.postMessage').length, 0);
});
test('a failed rename leaves the channel alone and still pending', async () => {
  const f = fake({ failRename: true }); const st = asked();
  assert.equal(await answer(f.api, {}, st, { channel: 'C2', user: 'U1', choice: 'drop', now: NOW, log: quiet }), null);
  assert.equal(f.did('conversations.archive').length, 0); assert.ok(st.prompted.C2);
});
test('no answer inside the grace period: still waiting', async () => {
  const f = fake(); const st = asked(3);
  assert.deepEqual((await lifecycle(f.api, { apply: true }, st, NOW, quiet)).archived, []); assert.ok(st.prompted.C2);
});
test('no answer after the grace period: archived, message says nobody answered, creator dmd', async () => {
  const f = fake(); const st = asked(8);
  const r = await lifecycle(f.api, { apply: true }, st, NOW, quiet);
  assert.deepEqual(r.archived, ['ripe']); assert.match(f.did('chat.update')[0][1].text, /nobody answered in 7 days/);
  const dm = f.did('chat.postMessage')[0][1]; assert.equal(dm.channel, 'DU1,U5'); assert.ok(dm.blocks.includes(RESTORE_ID)); assert.doesNotMatch(dm.text, /you archived/);
  assert.equal(st.done.C2.by, 'timeout'); assert.ok(st.archived.C2);
});
test('no answer but the channel is busy: kept', async () => {
  const f = fake({ history: { C2: Array.from({ length: 25 }, (_, i) => ({ ts: String(i + 5) })) } }); const st = asked(8);
  const r = await lifecycle(f.api, { apply: true, keepActive: 20 }, st, NOW, quiet);
  assert.deepEqual(r.kept, ['ripe']); assert.equal(f.did('conversations.archive').length, 0); assert.equal(st.done.C2.result, 'kept-active');
});
test('the prompt message itself is not counted as activity', async () => {
  const f = fake({ history: { C2: [{ ts: '1' }, ...Array.from({ length: 5 }, (_, i) => ({ ts: String(i + 5) }))] } }); const st = asked(8);
  assert.deepEqual((await lifecycle(f.api, { apply: true, keepActive: 6 }, st, NOW, quiet)).kept, []);
});
test('prompt() is plain data', () => { assert.equal(prompt({ id: 'C1', name: 'x' }, 7, ['U1']).length, 2); assert.match(promptText({ id: 'C1', name: 'x' }, 7, ['U1', 'U2']), /<@U1> <@U2>/); });

test('socket message: acks, then a click from the creator archives and saves state', async () => {
  const f = fake(); const sent = []; let saved = null; const st = asked();
  const env = { envelope_id: 'e1', type: 'interactive', payload: { type: 'block_actions', user: { id: 'U1' }, actions: [{ action_id: DROP_ID, value: 'C2' }] } };
  await handleEnvelope(env, (x) => sent.push(x), () => {}, f.api, {}, () => st, (s) => { saved = s; });
  assert.deepEqual(sent, [{ envelope_id: 'e1' }]); assert.equal(f.did('conversations.archive').length, 1); assert.equal(saved.done.C2.result, 'archived');
});
test('socket message: ignores other actions and other peoples clicks, still acks', async () => {
  const f = fake(); const sent = []; let saved = null; const st = asked();
  const other = { envelope_id: 'e2', type: 'interactive', payload: { type: 'block_actions', user: { id: 'U1' }, actions: [{ action_id: 'something_else', value: 'C2' }] } };
  const stranger = { envelope_id: 'e3', type: 'interactive', payload: { type: 'block_actions', user: { id: 'U9' }, actions: [{ action_id: KEEP_ID, value: 'C2' }] } };
  await handleEnvelope(other, (x) => sent.push(x), () => {}, f.api, {}, () => st, (s) => { saved = s; });
  await handleEnvelope(stranger, (x) => sent.push(x), () => {}, f.api, {}, () => st, (s) => { saved = s; });
  assert.equal(sent.length, 2); assert.equal(saved, null); assert.ok(st.prompted.C2);
});
test('socket message: disconnect closes', async () => {
  let closed = false; await handleEnvelope({ type: 'disconnect' }, () => {}, () => { closed = true; }, fake().api, {}, () => ({}), () => {}); assert.ok(closed);
});

const gone = () => ({ prompted: {}, done: {}, archived: { C2: { name: 'ripe', zzz: 'zzz-ripe', creator: 'U1', managers: ['U5'], msgChannel: 'D1', ts: '1' } } });
test('the creator can bring it back: unarchived, old name restored, who did it is named in the dm and the channel', async () => {
  const f = fake(); const st = gone();
  assert.equal(await restore(f.api, {}, st, { channel: 'C2', user: 'U1', now: NOW, log: quiet }), 'restore');
  assert.equal(f.did('conversations.rename')[0][1].name, 'ripe'); assert.match(f.did('chat.update')[0][1].text, /<@U1> brought <#C2> back/);
  assert.equal(f.did('chat.postMessage')[0][1].channel, 'C2', 'announced in the channel');
  assert.equal(st.done.C2.result, 'restored'); assert.equal(st.done.C2.by, 'U1'); assert.ok(!st.archived.C2);
});
test('a manager can bring it back, a stranger cant', async () => {
  const f = fake(); const st = gone();
  assert.equal(await restore(f.api, {}, st, { channel: 'C2', user: 'U9', log: quiet }), null); assert.equal(f.did('conversations.unarchive').length, 0); assert.ok(st.archived.C2);
  assert.equal(await restore(f.api, {}, st, { channel: 'C2', user: 'U5', log: quiet }), 'restore');
});
test('if the bot cant unarchive it falls back to the admin token', async () => {
  const f = fake({ failUnarchive: true }); const adminCalls = [];
  const adminApi = async (m, p) => { adminCalls.push([m, p]); return { ok: true }; };
  assert.equal(await restore(f.api, { adminApi }, gone(), { channel: 'C2', user: 'U1', log: quiet }), 'restore');
  assert.deepEqual(adminCalls, [['admin.conversations.unarchive', { channel_id: 'C2' }]]);
});
test('no admin token and the bot cant: says so, keeps the button', async () => {
  const f = fake({ failUnarchive: true }); const st = gone();
  assert.equal(await restore(f.api, {}, st, { channel: 'C2', user: 'U1', log: quiet }), null);
  assert.match(f.did('chat.update')[0][1].text, /couldnt bring it back/); assert.ok(f.did('chat.update')[0][1].blocks.includes(RESTORE_ID)); assert.ok(st.archived.C2);
});
test('name taken on the way back: still restored, told its still zzz-', async () => {
  const f = fake({ failRename: true }); const st = gone();
  assert.equal(await restore(f.api, {}, st, { channel: 'C2', user: 'U1', log: quiet }), 'restore'); assert.match(f.did('chat.update')[0][1].text, /still called `zzz-ripe`/);
});
test('mothball notice: dms the creator with the button and records it', async () => {
  const f = fake(); const st = {};
  assert.equal(await notifyArchived(f.api, {}, st, { id: 'C5', name: 'old', zzz: 'zzz-old', creator: 'U4', months: 18 }), true);
  const sent = f.did('chat.postMessage')[0][1]; assert.ok(sent.text.includes('18 months') && sent.blocks.includes(RESTORE_ID)); assert.equal(st.archived.C5.creator, 'U4');
});
test('socket message: restore click from the creator', async () => {
  const f = fake(); const st = gone(); let saved = null;
  const env = { envelope_id: 'e9', type: 'interactive', payload: { type: 'block_actions', user: { id: 'U1' }, actions: [{ action_id: RESTORE_ID, value: 'C2' }] } };
  await handleEnvelope(env, () => {}, () => {}, f.api, {}, () => st, (s) => { saved = s; });
  assert.equal(saved.done.C2.result, 'restored');
});
test('withRestore is a section plus one button', () => { assert.equal(withRestore('x', 'C1')[1].elements.length, 1); });

test('nemo client: no config is null, parses managers in a few shapes, errors mean "dont know"', async () => {
  assert.equal(makeNemo('', ''), null);
  const mk = (body, ok = true) => makeNemo('https://n.test/', 'nemo_live_x', async (u, i) => { mk.seen = [u, i.headers.Authorization]; return { ok, json: async () => body }; });
  assert.deepEqual(await mk(['U1', 'U2']).managers('C1'), ['U1', 'U2']);
  assert.deepEqual(await mk({ managers: [{ user_id: 'U3' }, { slack_id: 'U4' }, 'U5'] }).managers('C1'), ['U3', 'U4', 'U5']);
  assert.equal(await mk({ nope: 1 }).managers('C1'), null); assert.equal(await mk({}, false).managers('C1'), null);
  assert.equal(await mk({ is_manager: true }).isManager('C1', 'U1'), true); assert.equal(mk.seen[0], 'https://n.test/api/v1/channels/C1/managers/U1'); assert.equal(mk.seen[1], 'Bearer nemo_live_x');
  assert.equal(await makeNemo('https://n.test', 'k', async () => { throw new Error('down'); }).isManager('C1', 'U1'), null);
});

test('a pending channel archived by someone else is dropped, not retried forever', async () => {
  for (const [info, msgChannel] of [[{ ok: true, channel: { is_archived: true } }, 'C2'], [{ ok: false, error: 'channel_not_found' }, 'D1']]) {
    const f = fake(); const st = asked(8, { msgChannel });
    const api = async (m, p) => (m === 'conversations.info' ? info : f.api(m, p));
    const r = await lifecycle(api, { apply: true }, st, NOW, quiet);
    assert.deepEqual(r.archived, []); assert.deepEqual(r.skipped, []);
    assert.ok(!st.prompted.C2); assert.equal(st.done.C2.result, 'archived-elsewhere');
    assert.equal(f.did('conversations.rename').length, 0);
    assert.equal(f.did('chat.update').length, msgChannel === 'D1' ? 1 : 0);
  }
});

test('the old-channel sweep leaves channels someone chose to keep', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mothball-')), state = join(dir, 'state.json');
  writeFileSync(state, JSON.stringify({ done: { C1: { result: 'kept' }, C2: { result: 'restored' }, C3: { result: 'kept-active' } } }));
  const stub = `globalThis.fetch = async (url) => ({ status: 200, headers: new Map(), json: async () => String(url).endsWith('conversations.list')
    ? { ok: true, channels: ['1', '2', '3', '4'].map((n) => ({ id: 'C' + n, name: 'c' + n, created: 1 })) } : { ok: true, messages: [] } });`;
  const run = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(stub), fileURLToPath(new URL('../mothball.mjs', import.meta.url)), '--state', state],
    { env: { ...process.env, SLACK_TOKEN: 'x' }, encoding: 'utf8' });
  rmSync(dir, { recursive: true, force: true });
  assert.equal(run.status, 0, run.stderr);
  const action = (name) => run.stdout.split('\n').find((l) => l.includes('#' + name + ' '))?.split(' ')[0];
  assert.deepEqual(['c1', 'c2', 'c3', 'c4'].map(action), ['keep', 'keep', 'archive', 'archive']);
});
