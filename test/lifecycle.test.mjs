import test from 'node:test';
import assert from 'node:assert/strict';
import { lifecycle, KEEP, DROP } from '../lifecycle.mjs';
const DAY = 86400, NOW = 2_000_000_000;

function fake({ channels = [], reactions = {}, history = {} } = {}) {
  const calls = [];
  const api = async (m, p) => { calls.push([m, p]);
    if (m === 'conversations.list') return { ok: true, channels };
    if (m === 'conversations.open') return { ok: true, channel: { id: 'D' + p.users } };
    if (m === 'chat.postMessage') return { ok: true, ts: '111.1' };
    if (m === 'reactions.get') return { ok: true, message: { reactions: reactions[p.channel] || [] } };
    if (m === 'conversations.history') return { ok: true, messages: history[p.channel] || [] };
    return { ok: true }; };
  return { api, calls, did: (m) => calls.filter((c) => c[0] === m) };
}
const ch = (id, name, ageDays, extra = {}) => ({ id, name, creator: 'U1', created: NOW - ageDays * DAY, ...extra });
const quiet = () => {};

test('prompts a 31-day-old channel, not a 5-day-old or a 200-day-old one', async () => {
  const f = fake({ channels: [ch('C1', 'new', 5), ch('C2', 'ripe', 31), ch('C3', 'legacy', 200)] });
  const st = {}; const r = await lifecycle(f.api, { apply: true }, st, NOW, quiet);
  assert.deepEqual(r.prompted, ['ripe']); assert.equal(f.did('chat.postMessage').length, 1); assert.ok(st.prompted.C2);
});
test('dry run sends and records nothing', async () => {
  const f = fake({ channels: [ch('C2', 'ripe', 31)] }); const st = {};
  const r = await lifecycle(f.api, {}, st, NOW, quiet);
  assert.deepEqual(r.prompted, ['ripe']); assert.equal(f.did('chat.postMessage').length, 0); assert.deepEqual(st.prompted, {});
});
test('never prompts twice', async () => {
  const f = fake({ channels: [ch('C2', 'ripe', 31)] }); const st = { prompted: { C2: { name: 'ripe', creator: 'U1', dm: 'D1', ts: '1', promptedAt: NOW - DAY } } };
  const r = await lifecycle(f.api, { apply: true }, st, NOW, quiet); assert.deepEqual(r.prompted, []);
});
test('creator reacts yes: kept, never archived', async () => {
  const f = fake({ reactions: { D1: [{ name: KEEP, users: ['U1'] }] } });
  const st = { prompted: { C2: { name: 'ripe', creator: 'U1', dm: 'D1', ts: '1', promptedAt: NOW - 10 * DAY } } };
  const r = await lifecycle(f.api, { apply: true }, st, NOW, quiet);
  assert.deepEqual(r.kept, ['ripe']); assert.equal(f.did('conversations.archive').length, 0); assert.equal(st.done.C2.result, 'kept');
});
test('creator reacts no: archived immediately as zzz-', async () => {
  const f = fake({ reactions: { D1: [{ name: DROP, users: ['U1'] }] } });
  const st = { prompted: { C2: { name: 'ripe', creator: 'U1', dm: 'D1', ts: '1', promptedAt: NOW - DAY } } };
  const r = await lifecycle(f.api, { apply: true }, st, NOW, quiet);
  assert.deepEqual(r.archived, ['ripe']); assert.equal(f.did('conversations.rename')[0][1].name, 'zzz-ripe'); assert.equal(f.did('conversations.archive').length, 1);
});
test('no answer inside the grace period: still waiting', async () => {
  const f = fake(); const st = { prompted: { C2: { name: 'ripe', creator: 'U1', dm: 'D1', ts: '1', promptedAt: NOW - 3 * DAY } } };
  const r = await lifecycle(f.api, { apply: true }, st, NOW, quiet); assert.deepEqual(r.archived, []); assert.ok(st.prompted.C2);
});
test('no answer after grace: archived', async () => {
  const f = fake(); const st = { prompted: { C2: { name: 'ripe', creator: 'U1', dm: 'D1', ts: '1', promptedAt: NOW - 8 * DAY } } };
  const r = await lifecycle(f.api, { apply: true, keepActive: 20 }, st, NOW, quiet); assert.deepEqual(r.archived, ['ripe']);
});
test('no answer but the channel is busy: kept (keep-active)', async () => {
  const msgs = Array.from({ length: 25 }, (_, i) => ({ ts: String(i) }));
  const f = fake({ history: { C2: msgs } }); const st = { prompted: { C2: { name: 'ripe', creator: 'U1', dm: 'D1', ts: '1', promptedAt: NOW - 8 * DAY } } };
  const r = await lifecycle(f.api, { apply: true, keepActive: 20 }, st, NOW, quiet);
  assert.deepEqual(r.kept, ['ripe']); assert.equal(f.did('conversations.archive').length, 0); assert.equal(st.done.C2.result, 'kept-active');
});
test('standard ✅ and ❌ are accepted too', async () => {
  for (const [name, expect] of [['white_check_mark', 'kept'], ['x', 'archived']]) {
    const f = fake({ reactions: { D1: [{ name, users: ['U1'] }] } });
    const st = { prompted: { C2: { name: 'ripe', creator: 'U1', dm: 'D1', ts: '1', promptedAt: NOW - DAY } } };
    const r = await lifecycle(f.api, { apply: true }, st, NOW, quiet);
    assert.equal(r[expect === 'kept' ? 'kept' : 'archived'].length, 1, name);
  }
});
test('the DM asks for :yesyes: and :no-no:', async () => {
  const f = fake({ channels: [ch('C2', 'ripe', 31)] });
  await lifecycle(f.api, { apply: true }, {}, NOW, quiet);
  const text = f.did('chat.postMessage')[0][1].text; assert.ok(text.includes(':yesyes:') && text.includes(':no-no:'));
});
test('a no beats a yes if both are there', async () => {
  const f = fake({ reactions: { D1: [{ name: KEEP, users: ['U1'] }, { name: DROP, users: ['U1'] }] } });
  const st = { prompted: { C2: { name: 'ripe', creator: 'U1', dm: 'D1', ts: '1', promptedAt: NOW - DAY } } };
  const r = await lifecycle(f.api, { apply: true }, st, NOW, quiet); assert.deepEqual(r.archived, ['ripe']);
});
test("someone else's ❌ does not count", async () => {
  const f = fake({ reactions: { D1: [{ name: DROP, users: ['U9'] }] } });
  const st = { prompted: { C2: { name: 'ripe', creator: 'U1', dm: 'D1', ts: '1', promptedAt: NOW - DAY } } };
  const r = await lifecycle(f.api, { apply: true }, st, NOW, quiet); assert.deepEqual(r.archived, []);
});
