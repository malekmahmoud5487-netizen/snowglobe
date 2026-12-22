import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRun, snapshot } from '../src/run/conductor.js';
import { createManager, clockworkTeam } from '../src/run/manager.js';
import { createStore } from '../src/run/store.js';
import { checkReport, evidence } from '../src/run/report.js';
import { loadScenario, playClockwork } from '../src/run/headless.js';
import { createHandler } from '../src/ui/http.js';
import { score } from '../src/engine/score.js';
import { replay } from '../src/engine/world.js';
import { operatorTools } from '../src/team/operator.js';

const temp = t => { const d = mkdtempSync(join(tmpdir(), 'snowglobe-')); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };
const make = (t, extra = {}) => { const dir = temp(t); return createManager({ store: createStore(dir), teams: { clockwork: clockworkTeam(), ...extra } }); };
const pole = () => loadScenario('north-pole');

test('the live loop matches the plain scripted run', async t => {
  const run = await make(t).start({}).finished;
  assert.equal(run.status, 'finished');
  assert.deepEqual(score(run.world), score(playClockwork(pole())));
});

test('a saved run can be replayed frame by frame', async t => {
  const m = make(t);
  const run = await m.start({ fixes: ['spare_gear'] }).finished;
  const r = m.frames(run.id);
  assert.equal(r.frames.length, 10);
  assert.deepEqual(r.frames.at(-1).score, JSON.parse(JSON.stringify(score(run.world))));
  assert.ok(r.frames[0].events.length < r.frames[9].events.length);
});

test('a role that never answers is recorded and does not block the others', async () => {
  const run = createRun({
    id: 'x', team: 't', scenario: pole(), turnTimeoutMs: 20,
    ask: ({ role }) => (role.id === 'stores' ? new Promise(() => {}) : Promise.resolve('fine')),
  });
  await run.play();
  assert.equal(run.status, 'finished');
  assert.equal(run.missed.length, 10);
  assert.ok(run.missed.every(m => m.role === 'stores' && /no answer/.test(m.reason)));
});

test('a run stops with an error when nobody can answer', async () => {
  const run = createRun({ id: 'x', team: 't', scenario: pole(), ask: () => Promise.reject(new Error('model is offline')) });
  await run.play();
  assert.equal(run.status, 'failed');
  assert.match(run.error, /turn 1: model is offline/);
});

test('decisions that arrive after the turn closed are refused', async () => {
  let late;
  const run = createRun({
    id: 'x', team: 't', scenario: pole(), turnTimeoutMs: 15,
    ask: ({ run: r, role }) => (role.id === 'buyer' && !late ? new Promise(done => { late = () => { done(); return r.act('buyer', { type: 'order', supplier: 'frost', item: 'wood', qty: 5 }); }; }) : Promise.resolve('')),
  });
  await run.play();
  assert.deepEqual(late(), { ok: false, reason: 'It is not your turn' });
  assert.equal(run.world.decisions.length, 0);
});

test('only one rehearsal runs at a time and unknown choices are refused', async t => {
  const m = make(t);
  const run = m.start({});
  assert.throws(() => m.start({}), /already running/);
  await run.finished;
  assert.throws(() => m.start({ team: 'aliens' }), /Unknown team/);
  assert.throws(() => m.start({ team: 'toString' }), /Unknown team/);
  assert.throws(() => m.start({ scenario: '../../package' }), /not a scenario id/);
  assert.throws(() => m.start({ fixes: ['nope'] }), /Unknown fix/);
  assert.equal(m.busy(), false);
});

test('report claims need real evidence', () => {
  const run = { world: playClockwork(pole()) };
  const r = checkReport(run, {
    headline: 'The gear', tryNext: 'spare_gear', why: 'It was missing',
    findings: [
      { claim: 'Real', evidence: ['E1', 'E2', 'E2'] }, { claim: 'Invented', evidence: ['E99999'] },
      { claim: 'Unsupported', evidence: [] }, { claim: '', evidence: ['E1'] }, null,
    ],
  });
  assert.deepEqual(r.findings, [{ claim: 'Real', evidence: ['E1', 'E2'] }]);
  assert.equal(r.dropped.length, 4);
  assert.equal(r.tryNext, 'spare_gear');
  assert.equal(checkReport(run, { tryNext: 'constructor' }).tryNext, null);
  assert.deepEqual(checkReport(run, undefined).findings, []);
  assert.match(evidence(run).split('\n')[0], /^E1 \[hour 1\]/);
});

test('groups keep different fixes apart and need a shared scenario', async t => {
  const m = make(t);
  for (const seed of [1, 2, 3]) { await m.start({ seed }).finished; await m.start({ seed, fixes: ['spare_gear'] }).finished; }
  await m.start({ scenario: 'corner-bakery' }).finished;
  const g = m.groups();
  assert.equal(g.length, 3);
  const plain = g.find(x => x.scenario === 'north-pole' && !x.fixes.length);
  const fixed = g.find(x => x.fixes.length);
  assert.equal(m.compare(plain.key, fixed.key).verdict, 'better');
  assert.throws(() => m.compare(plain.key, g.find(x => x.scenario === 'corner-bakery').key), /same scenario/);
});

test('the store ignores damaged files and refuses odd names', t => {
  const dir = temp(t);
  writeFileSync(join(dir, 'broken.json'), '{');
  const s = createStore(dir);
  assert.deepEqual(s.list(), []);
  assert.throws(() => s.load('../secret'), /not a run id/);
});

test('the web API needs its key and rejects bad requests', async t => {
  const m = make(t);
  const server = createServer(createHandler({ manager: m, key: 'right-key', base: '/snowglobe' }));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const at = `http://127.0.0.1:${server.address().port}/snowglobe`;
  const call = (p, o = {}) => fetch(at + p, { ...o, headers: { 'x-snowglobe-key': 'right-key', ...o.headers } });
  assert.equal((await fetch(`${at}/`)).status, 200);
  assert.equal((await fetch(`${at}/api/setup`)).status, 401);
  assert.equal((await fetch(`${at}/api/setup?key=right-key`)).status, 401);
  assert.equal((await fetch(`${at}/api/start`, { method: 'POST', body: '{}' })).status, 401);
  assert.equal((await call('/api/setup')).status, 200);
  assert.equal((await call('/package.json')).status, 404);
  assert.equal((await call('/api/start', { method: 'POST', body: 'not json' })).status, 400);
  assert.equal((await call('/api/start', { method: 'POST', body: JSON.stringify({ x: 'y'.repeat(30000) }) })).status, 400);
  assert.equal((await call('/api/shake', { method: 'POST', body: '{"crisis":"wet_ribbon"}' })).status, 400);
  const started = await (await call('/api/start', { method: 'POST', body: '{}' })).json();
  assert.match(started.id, /^north-pole-/);
  await m.current().finished;
  assert.equal((await (await call(`/api/replay?id=${started.id}`)).json()).frames.length, 10);
});

test('the audience view can always be sent as JSON', () => {
  const run = createRun({ id: 'x', team: 't', scenario: pole(), ask: async () => '' });
  assert.doesNotThrow(() => JSON.stringify(snapshot(run)));
});

test('watchers see a run as finished only after it is saved with its report', async t => {
  const seen = [];
  const team = { create: () => async () => '', report: async () => ({ headline: 'Done', findings: [] }) };
  const dir = temp(t);
  const store = createStore(dir);
  const m = createManager({ store, teams: { quiet: team } });
  m.watch(s => { if (s.phase === 'finished') seen.push([s.status, store.list().length]); });
  await m.start({ team: 'quiet' }).finished;
  assert.deepEqual(seen.filter(([status]) => status === 'finished'), [['finished', 1]]);
  assert.ok(seen.some(([status]) => status === 'reporting'));
});

test('a failed report does not lose the run', async t => {
  const team = { create: () => async () => '', report: async () => { throw new Error('no report'); } };
  const m = make(t, { quiet: team });
  const run = await m.start({ team: 'quiet' }).finished;
  assert.equal(run.status, 'finished');
  assert.equal(run.reportError, 'no report');
  assert.equal(m.groups().length, 1);
});

test('the chat agent gets a fair basis for judging a change', async t => {
  const dir = temp(t);
  const manager = createManager({ store: createStore(dir), teams: { clockwork: clockworkTeam() } });
  const play = o => manager.start({ scenario: 'corner-bakery', team: 'clockwork', ...o }).finished;
  const status = async () => (await operatorTools({ manager, link: () => 'link' }).find(x => x.name === 'snowglobe_status').execute('c', {})).details;
  await play({ seed: 23 });
  await play({ seed: 24 });
  await play({ seed: 23, storm: [] });
  await play({ seed: 23, fixes: ['owner_sees_stock'] });
  await play({ seed: 23, fixes: ['spare_element'] });
  const s = await status();
  assert.deepEqual(s.changesInThisRun, ['Keep a spare oven element']);
  assert.equal(s.seed, 23);
  assert.match(s.team, /scripted/);
  assert.deepEqual(s.testedSoFar.map(x => [x.change, x.runs.map(r => r.seed)]), [
    ['none', [23, 24]], ["Put the stock sheet on the owner's phone", [23]], ['Keep a spare oven element', [23]],
  ]);
  assert.equal(s.testedSoFar[0].againstNoChange, undefined);
  assert.equal(s.testedSoFar[2].againstNoChange.verdict, 'too few runs');
  const later = createManager({ store: createStore(dir), teams: { clockwork: clockworkTeam() } });
  const [idle] = operatorTools({ manager: later, link: () => 'link' }).filter(x => x.name === 'snowglobe_status');
  assert.match((await idle.execute('c', {})).details.status, /saved runs/);
});

test('every published run replays to its published result', () => {
  const dir = fileURLToPath(new URL('../examples/runs', import.meta.url));
  const store = createStore(dir);
  const list = store.list();
  assert.equal(list.length, 15);
  for (const { id } of list) {
    const saved = store.load(id);
    const world = replay(loadScenario(saved.scenario), saved, saved.decisions);
    assert.deepEqual(JSON.parse(JSON.stringify(score(world))), saved.score, id);
    const events = new Set(world.events.map(e => e.id));
    for (const f of saved.report.findings) for (const e of f.evidence) assert.ok(events.has(e), `${id} cites ${e}`);
  }
});
