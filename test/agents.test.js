import test from 'node:test';
import assert from 'node:assert/strict';
import { createManager } from '../src/run/manager.js';
import { createOpenClawTeam } from '../src/team/openclaw.js';
import { rolePrompt, turnNotes } from '../src/team/prompts.js';
import { createWorld, beginTick, view } from '../src/engine/world.js';
import { loadScenario } from '../src/run/headless.js';

// A stand-in for OpenClaw's session runtime. `play` acts as the model.
function fakeOpenClaw(play) {
  let n = 0;
  const results = new Map();
  return {
    requests: [],
    async run(request) {
      this.requests.push(request);
      const runId = `r${n += 1}`;
      results.set(runId, Promise.resolve().then(() => play(request)).then(() => ({ status: 'ok' }), e => ({ status: 'error', error: e.message })));
      return { runId, runtime: { harness: 'claude-cli', provider: 'anthropic', model: 'test-model' } };
    },
    waitForRun: ({ runId }) => results.get(runId),
    getSessionMessages: async () => ({ messages: [{ role: 'user', content: 'x' }, { role: 'assistant', content: [{ type: 'text', text: 'Did my part.' }] }] }),
  };
}
const store = { save() {}, list: () => [] };
function build(play) {
  let agents;
  const subagent = fakeOpenClaw(r => play(r, agents));
  agents = createOpenClawTeam({ subagent, agentId: 'snowglobe', turnTimeoutMs: 5000 });
  return { agents, subagent, manager: createManager({ store, teams: { openclaw: agents } }) };
}
const toolsOf = (agents, key) => Object.fromEntries(agents.toolsFor(key).map(t => [t.name, t]));

test('each role gets its own session and only the tools of its job', async () => {
  const seen = {};
  const { manager, subagent } = build((r, agents) => { seen[r.sessionKey.split('-').at(-1)] = Object.keys(toolsOf(agents, r.sessionKey)); });
  await manager.start({ team: 'openclaw' }).finished;
  assert.deepEqual(seen.stores, ['snowglobe_message']);
  assert.deepEqual(seen.buyer, ['snowglobe_message', 'snowglobe_order']);
  assert.deepEqual(seen.workshop, ['snowglobe_message', 'snowglobe_make', 'snowglobe_repair']);
  assert.deepEqual(seen.director, ['snowglobe_report']);
  assert.equal(new Set(subagent.requests.map(r => r.sessionKey)).size, 6);
  assert.deepEqual(manager.state().models, ['anthropic/test-model']);
  assert.ok(subagent.requests.every(r => r.sessionKey.startsWith('agent:snowglobe:subagent:')));
});

test('naming another role or action in the arguments changes nothing', async () => {
  const { manager } = build(async (r, agents) => {
    if (r.sessionKey.endsWith('-stores')) await toolsOf(agents, r.sessionKey).snowglobe_message.execute('c', { to: 'buyer', text: 'hi', type: 'order', role: 'control', supplier: 'frost', item: 'wood', qty: 1 });
  });
  const run = await manager.start({ team: 'openclaw' }).finished;
  assert.equal(run.world.decisions.length, 10);
  assert.ok(run.world.decisions.every(d => d.role === 'stores' && d.action.type === 'message'));
  assert.equal(run.world.cash, 400);
});

test('unknown sessions and closed runs get no tools', async () => {
  let key;
  const { manager, agents } = build(r => { key = r.sessionKey; });
  assert.deepEqual(agents.toolsFor('agent:main:main'), []);
  await manager.start({ team: 'openclaw' }).finished;
  assert.deepEqual(agents.toolsFor(key), []);
});

test('the Director sends the report and hears which findings were rejected', async () => {
  let reply;
  const { manager } = build(async (r, agents) => {
    const report = toolsOf(agents, r.sessionKey).snowglobe_report;
    if (report) reply = await report.execute('c', { headline: 'H', findings: [{ claim: 'ok', evidence: ['E1'] }, { claim: 'bad', evidence: ['E999'] }], tryNext: 'spare_gear', why: 'w' });
  });
  const run = await manager.start({ team: 'openclaw' }).finished;
  assert.equal(reply.details.accepted, 1);
  assert.match(reply.details.rejected[0].why, /E999/);
  assert.equal(run.report.findings.length, 1);
  assert.equal(run.report.tryNext, 'spare_gear');
});

test('a model error becomes a visible silent turn', async () => {
  const { manager } = build(r => { if (r.sessionKey.endsWith('-buyer')) throw new Error('usage limit reached'); });
  const run = await manager.start({ team: 'openclaw' }).finished;
  assert.equal(run.missed.filter(m => m.role === 'buyer' && /usage limit/.test(m.reason)).length, 10);
});

test('turn notes contain nothing the role cannot see', () => {
  const s = loadScenario('north-pole');
  const w = createWorld(s, { storm: [{ at: 1, crisis: 'bench_break' }] });
  beginTick(w);
  const notes = Object.fromEntries(s.roles.map(r => [r.id, turnNotes(view(w, r.id))]));
  assert.match(notes.workshop, /F1: The toy bench has stopped/);
  assert.doesNotMatch(notes.control, /bench has stopped|F1/);
  assert.doesNotMatch(notes.workshop, /34 cloth|Money left/);
  assert.doesNotMatch(notes.stores, /Lapland|Frost/);
  for (const r of s.roles) assert.doesNotMatch(rolePrompt(s, r), /bench_break|spare_gear|storm|crisis/i);
});

test('a role that can repair is told how long it takes', () => {
  // Traces showed bakers repairing the oven and baking in it in the same hour.
  const w = createWorld(loadScenario('corner-bakery'));
  beginTick(w);
  assert.match(turnNotes(view(w, 'baker')), /oven: Oven, .*a repair uses 1 element and takes 1 hour, and nothing can be made there until it is done/);
  assert.doesNotMatch(turnNotes(view(w, 'driver')), /repair/);
});

test('a player is given its own instructions and nobody else gets them', async () => {
  const prompts = {};
  const { manager, agents } = build((r, a) => { prompts[r.sessionKey.split('-').at(-1)] = [a.promptFor(r.sessionKey), r.extraSystemPrompt]; });
  await manager.start({ team: 'openclaw' }).finished;
  for (const [own, sent] of Object.values(prompts)) assert.equal(own, sent);
  assert.match(prompts.director[0], /You are the Director/);
  assert.equal(agents.promptFor('agent:main:main'), undefined);
});
