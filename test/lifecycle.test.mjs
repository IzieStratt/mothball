import test from 'node:test';
import assert from 'node:assert/strict';
import { lifecycle, answer, prompt, handleEnvelope, KEEP_ID, DROP_ID } from '../lifecycle.mjs';
const DAY = 86400, NOW = 2_000_000_000, quiet = () => {};

function fake({ channels = [], history = {}, failRename = false } = {}) {
  const calls = [];
  const api = async (m, p) => { calls.push([m, p]);
    if (m === 'conversations.list') return { ok: true, channels };
    if (m === 'conversations.open') return { ok: true, channel: { id: 'D' + p.users } };
    if (m === 'chat.postMessage') return { ok: true, ts: '111.1' };
    if (m === 'conversations.history') return { ok: true, messages: history[p.channel] || [] };
    if (m === 'conversations.rename' && failRename) return { ok: false, error: 'name_taken' };
    return { ok: true }; };
  return { api, did: (m) => calls.filter((c) => c[0] === m) };
}
const ch = (id, name, ageDays) => ({ id, name, creator: 'U1', created: NOW - ageDays * DAY });
const asked = (ageDays = 1) => ({ prompted: { C2: { name: 'ripe', creator: 'U1', dm: 'D1', ts: '1', promptedAt: NOW - ageDays * DAY } }, done: {} });

test('asks about a 31-day-old channel, not a 5-day-old or a 200-day-old one', async () => {
  const f = fake({ channels: [ch('C1', 'new', 5), ch('C2', 'ripe', 31), ch('C3', 'legacy', 200)] });
  const st = {}; const r = await lifecycle(f.api, { apply: true }, st, NOW, quiet);
  assert.deepEqual(r.prompted, ['ripe']); assert.equal(f.did('chat.postMessage').length, 1); assert.ok(st.prompted.C2);
});
test('the dm has two buttons carrying the channel id, and sounds like a person', async () => {
  const f = fake({ channels: [ch('C2', 'ripe', 31)] });
  await lifecycle(f.api, { apply: true }, {}, NOW, quiet);
  const blocks = JSON.parse(f.did('chat.postMessage')[0][1].blocks);
  const btns = blocks.find((b) => b.type === 'actions').elements;
  assert.deepEqual(btns.map((b) => b.action_id), [KEEP_ID, DROP_ID]); assert.ok(btns.every((b) => b.value === 'C2'));
  const txt = JSON.stringify(blocks); assert.ok(txt.includes(':yesyes:') && txt.includes(':no-no:') && txt.includes('zzz-ripe'));
  assert.ok(!/[!]|please|kindly|we noticed/i.test(blocks[0].text.text), 'no corporate tone');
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
test('keep button: stays, message updated, not archived', async () => {
  const f = fake(); const st = asked();
  const r = await answer(f.api, {}, st, { channel: 'C2', user: 'U1', choice: 'keep', now: NOW, log: quiet });
  assert.equal(r, 'keep'); assert.equal(f.did('conversations.archive').length, 0); assert.equal(st.done.C2.result, 'kept'); assert.ok(!st.prompted.C2);
  assert.match(f.did('chat.update')[0][1].text, /keeping/);
});
test('archive button: renamed zzz- and archived right away', async () => {
  const f = fake(); const st = asked();
  await answer(f.api, {}, st, { channel: 'C2', user: 'U1', choice: 'drop', now: NOW, log: quiet });
  assert.equal(f.did('conversations.rename')[0][1].name, 'zzz-ripe'); assert.equal(f.did('conversations.archive').length, 1); assert.equal(st.done.C2.result, 'archived');
});
test("someone else pressing the button does nothing", async () => {
  const f = fake(); const st = asked();
  assert.equal(await answer(f.api, {}, st, { channel: 'C2', user: 'U9', choice: 'drop', now: NOW, log: quiet }), null);
  assert.equal(f.did('conversations.archive').length, 0); assert.ok(st.prompted.C2);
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
test('no answer after the grace period: archived, and the creator is told', async () => {
  const f = fake(); const st = asked(8);
  const r = await lifecycle(f.api, { apply: true }, st, NOW, quiet);
  assert.deepEqual(r.archived, ['ripe']); assert.match(f.did('chat.postMessage')[0][1].text, /didnt hear back/);
});
test('no answer but the channel is busy: kept', async () => {
  const f = fake({ history: { C2: Array.from({ length: 25 }, (_, i) => ({ ts: String(i) })) } }); const st = asked(8);
  const r = await lifecycle(f.api, { apply: true, keepActive: 20 }, st, NOW, quiet);
  assert.deepEqual(r.kept, ['ripe']); assert.equal(f.did('conversations.archive').length, 0); assert.equal(st.done.C2.result, 'kept-active');
});
test('prompt() is plain data', () => { assert.equal(prompt({ id: 'C1', name: 'x' }, 7).length, 2); });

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
