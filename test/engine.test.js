import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorld, beginTick, submit, endTick, view, replay, shake } from '../src/engine/world.js';
import { validateScenario, applyFixes } from '../src/engine/scenario.js';
import { score, compare } from '../src/engine/score.js';
import { loadScenario, playClockwork } from '../src/run/headless.js';

const pole = () => loadScenario('north-pole');
const calm = { storm: [] };
const idle = w => { beginTick(w); endTick(w); };

for (const id of ['north-pole', 'corner-bakery']) {
  test(`${id}: replaying the decisions gives exactly the same run`, () => {
    const s = loadScenario(id);
    const w = playClockwork(s);
    const again = replay(s, { storm: w.storm, seed: w.seed }, JSON.parse(JSON.stringify(w.decisions)));
    assert.deepEqual(again.events, w.events);
    assert.deepEqual(score(again), score(w));
  });
  test(`${id}: goods are never created or lost outside recorded events`, () => {
    const s = loadScenario(id);
    const w = playClockwork(s);
    for (const [item, qty] of Object.entries(w.stock)) assert.ok(qty >= 0 && Number.isInteger(qty), `${item} is ${qty}`);
    assert.ok(w.cash >= 0);
    for (const o of w.orders) {
      const shipped = w.events.filter(e => e.type === 'shipped' && e.data.order === o.id).reduce((n, e) => n + e.data.qty, 0);
      assert.equal(shipped, o.onTime + o.late);
      assert.ok(shipped <= o.qty);
      const made = w.events.filter(e => e.type === 'made' && e.data.item === o.item).reduce((n, e) => n + e.data.qty, 0);
      const out = w.events.filter(e => e.type === 'shipped' && e.data.item === o.item).reduce((n, e) => n + e.data.qty, 0);
      assert.equal(made - out, w.stock[o.item]);
    }
  });
}

test('a role is told only what its job lets it see', () => {
  const w = createWorld(pole());
  beginTick(w);
  const pim = view(w, 'workshop');
  assert.ok(!('wood' in pim.stock) && !('cash' in pim) && Object.keys(pim.suppliers).length === 0);
  const juniper = view(w, 'stores');
  assert.equal(juniper.orders.length, 0);
  assert.ok('wood' in juniper.stock);
  assert.ok(!('recipes' in juniper));
});

test('a role cannot act outside its job', () => {
  const w = createWorld(pole());
  beginTick(w);
  assert.match(submit(w, 'stores', { type: 'order', supplier: 'frost', item: 'wood', qty: 1 }).reason, /does not allow/);
  assert.match(submit(w, 'dispatch', { type: 'make', recipe: 'sew_bear', batches: 1 }).reason, /does not allow/);
  assert.match(submit(w, 'nobody', { type: 'message' }).reason, /no role/);
  assert.equal(w.decisions.length, 0);
});

test('bad input is refused and costs nothing', () => {
  const w = createWorld(pole());
  beginTick(w);
  for (const qty of [0, -3, 1.5, NaN, '5', undefined, Infinity]) assert.equal(submit(w, 'buyer', { type: 'order', supplier: 'frost', item: 'wood', qty }).ok, false);
  assert.equal(submit(w, 'buyer', { type: 'order', supplier: 'frost', item: 'toString', qty: 1 }).ok, false);
  assert.equal(submit(w, 'buyer', { type: 'message', to: 'buyer', text: 'hi' }).ok, false);
  assert.equal(submit(w, 'buyer', undefined).ok, false);
  assert.equal(w.roles.buyer.points, 3);
});

test('nobody can cite a fact they do not know, and news travels one turn at a time', () => {
  const w = createWorld(pole(), { storm: [{ at: 1, crisis: 'bench_break' }] });
  beginTick(w);
  assert.match(submit(w, 'control', { type: 'message', to: 'buyer', text: 'The bench broke', about: 'F1' }).reason, /do not know/);
  assert.equal(submit(w, 'workshop', { type: 'message', to: 'buyer', text: 'The bench broke', about: 'F1' }).ok, true);
  assert.equal(view(w, 'buyer').facts.length, 0);
  endTick(w); beginTick(w);
  assert.equal(view(w, 'buyer').facts[0].id, 'F1');
  assert.equal(view(w, 'control').facts.length, 0);
  assert.equal(score(w).spread[0].reached.find(r => r.role === 'buyer').delay, 1);
});

test('action points run out', () => {
  const w = createWorld(pole());
  beginTick(w);
  for (let i = 0; i < 3; i++) assert.equal(submit(w, 'stores', { type: 'message', to: 'buyer', text: `note ${i}` }).ok, true);
  assert.match(submit(w, 'stores', { type: 'message', to: 'buyer', text: 'one more' }).reason, /no action points/);
});

test('decisions outside an open turn are refused', () => {
  const w = createWorld(pole());
  assert.match(submit(w, 'stores', { type: 'message', to: 'buyer', text: 'early' }).reason, /closed/);
  beginTick(w); endTick(w);
  assert.match(submit(w, 'stores', { type: 'message', to: 'buyer', text: 'late' }).reason, /closed/);
  assert.throws(() => endTick(w));
});

test('reply order between roles does not change the result', () => {
  const a = createWorld(pole(), calm);
  const b = createWorld(pole(), calm);
  const pim = { type: 'make', recipe: 'sew_bear', batches: 8 };
  const alder = { type: 'order', supplier: 'frost', item: 'cloth', qty: 20 };
  beginTick(a); submit(a, 'workshop', pim); submit(a, 'buyer', alder); endTick(a);
  beginTick(b); submit(b, 'buyer', alder); submit(b, 'workshop', pim); endTick(b);
  assert.deepEqual(a.events, b.events);
});

test('messages are lost while the lines are down, and the sender finds out', () => {
  const w = createWorld(pole(), { storm: [{ at: 1, crisis: 'lines_down' }] });
  beginTick(w);
  submit(w, 'stores', { type: 'message', to: 'buyer', text: 'Low on motors' });
  endTick(w); beginTick(w);
  assert.equal(view(w, 'buyer').inbox.length, 0);
  assert.match(view(w, 'stores').lastResults[0], /did not go through/);
});

test('an absent role can do nothing', () => {
  const w = createWorld(pole(), { storm: [{ at: 1, crisis: 'stores_ill' }] });
  beginTick(w);
  assert.match(submit(w, 'stores', { type: 'message', to: 'buyer', text: 'hi' }).reason, /away/);
  for (let i = 0; i < 3; i++) { endTick(w); beginTick(w); }
  assert.equal(submit(w, 'stores', { type: 'message', to: 'buyer', text: 'back' }).ok, true);
});

test('a broken bench stays broken until its part arrives and is used', () => {
  const w = createWorld(pole(), { storm: [{ at: 1, crisis: 'bench_break' }], seed: 1 });
  beginTick(w);
  submit(w, 'workshop', { type: 'repair', station: 'bench' });
  submit(w, 'buyer', { type: 'order', supplier: 'tinker', item: 'gear', qty: 1 });
  endTick(w);
  assert.ok(w.events.some(e => e.type === 'failed' && e.data.blocker === 'stock:gear'));
  while (w.stock.gear < 1) { idle(w); }
  beginTick(w);
  submit(w, 'workshop', { type: 'repair', station: 'bench' });
  endTick(w); beginTick(w);
  assert.equal(w.stations.bench.up, true);
  assert.equal(w.stock.gear, 0);
});

test('a live shake lands next turn, only once, and is replayed', () => {
  const s = pole();
  const w = createWorld(s, calm);
  idle(w);
  assert.equal(shake(w, 'wet_ribbon').at, 2);
  assert.throws(() => shake(w, 'wet_ribbon'), /already/);
  assert.throws(() => shake(w, 'meteor'), /Unknown/);
  while (w.phase !== 'finished') idle(w);
  assert.throws(() => shake(w, 'lines_down'), /almost over/);
  assert.deepEqual(replay(s, { storm: w.storm, seed: w.seed }, w.decisions).events, w.events);
});

test('fixes change a copy and never the original scenario', () => {
  const s = pole();
  const before = JSON.stringify(s);
  for (const id of Object.keys(s.fixes)) applyFixes(s, [id]);
  assert.equal(JSON.stringify(s), before);
  assert.equal(applyFixes(s, ['spare_gear']).stock.gear.qty, 1);
  assert.throws(() => applyFixes(s, ['magic']), /Unknown fix/);
});

test('a broken scenario is rejected with every problem listed', () => {
  const s = pole();
  s.recipes.sew_bear.station = 'moon';
  s.storm[0].crisis = 'meteor';
  assert.throws(() => validateScenario(s), e => /moon/.test(e.message) && /meteor/.test(e.message));
});

test('late goods earn half and an empty run earns nothing', () => {
  const w = createWorld(pole(), calm);
  while (w.phase !== 'finished') idle(w);
  assert.equal(score(w).score, 0);
  w.orders.forEach(o => { o.late = o.qty; });
  assert.equal(score(w).score, 50);
});

test('comparison refuses to call a win on thin or overlapping evidence', () => {
  const r = (...xs) => xs.map(score => ({ score }));
  assert.equal(compare(r(40), r(90)).verdict, 'too few runs');
  assert.equal(compare(r(40, 60, 50), r(55, 80, 90)).verdict, 'unclear');
  assert.equal(compare(r(40, 45, 50), r(70, 80, 90)).verdict, 'better');
  assert.equal(compare(r(70, 80, 90), r(40, 45, 50)).verdict, 'worse');
});
