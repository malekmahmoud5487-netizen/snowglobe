import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { gunzipSync } from 'node:zlib';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findLog, readTurns } from '../src/trace/claude-log.js';
import { buildTrace } from '../src/trace/record.js';
import { toSpans } from '../src/trace/spans.js';

const SESSION = '0c306e77-757d-403e-bfa5-7f06503262bf';
const SECRET = 'owner@example.com';
const T0 = Date.parse('2026-12-22T20:00:00.000Z');
const at = ms => new Date(T0 + ms).toISOString();
const usage = (cacheRead, cacheWrite, output) => ({ input_tokens: 2, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheWrite, output_tokens: output, output_tokens_details: { thinking_tokens: 7 } });
const said = (id, ref, ms, content, u, stop = 'tool_use') => ({ type: 'assistant', requestRef: ref, timestamp: at(ms), message: { id, model: 'claude-opus-5-6', stop_reason: stop, content: [content], usage: u } });
const result = (id, ms, text) => ({ type: 'user', timestamp: at(ms), message: { content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }] }] } });

// One turn as Claude Code logs it: find the tools, act twice, sign off.
const PROMPT = 'Turn 1 of 9. You have 3 action points.';
const LOG = [
  { type: 'api-request-blob', message: { role: 'user', content: `The user's email address is ${SECRET}` } },
  { type: 'user', timestamp: at(0), message: { content: `[Tue 22:00] ${PROMPT}` } },
  { type: 'api-request', id: 'r1', timestamp: at(100) },
  said('m1', 'r1', 1500, { type: 'text', text: 'Loading my tools.' }, usage(0, 4000, 84)),
  said('m1', 'r1', 1600, { type: 'tool_use', id: 't1', name: 'ToolSearch', input: { query: 'select:x' } }, usage(0, 4000, 84)),
  { type: 'user', timestamp: at(1650), message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'tool_reference', tool_name: 'x' }] }] } },
  { type: 'api-request', id: 'r2', timestamp: at(1700) },
  { type: 'call-started', toolUseId: 't2', timestamp: at(3050) },
  said('m2', 'r2', 3000, { type: 'tool_use', id: 't2', name: 'mcp__openclaw__snowglobe_message', input: { to: 'baker', text: 'Hi' } }, usage(4000, 300, 307)),
  result('t2', 3100, '{"ok":true,"pointsLeft":2}'),
  said('m2', 'r2', 4000, { type: 'tool_use', id: 't3', name: 'mcp__openclaw__snowglobe_make', input: { recipe: 'cake', batches: 2 } }, usage(4000, 300, 307)),
  result('t3', 4100, '{"ok":true,"pointsLeft":1}'),
  { type: 'api-request', id: 'r3', timestamp: at(4150) },
  said('m3', 'r3', 5000, { type: 'text', text: 'I baked.' }, usage(4300, 400, 47), 'end_turn'),
].map(l => JSON.stringify(l)).join('\n');

const run = () => ({
  id: 'corner-bakery-1', team: 'openclaw', models: new Set(['anthropic/claude-opus-5-6']),
  clock: { start: T0 - 50, end: T0 + 5200, hours: [{ tick: 1, start: T0 - 40, end: T0 + 5150 }] },
  turns: [{ role: 'baker', agent: 'Teo', tick: 1, prompt: PROMPT, system: 'You are Teo.', start: T0 - 30, end: T0 + 5100, session: SESSION, said: 'I baked.', error: null }],
  world: {
    scenario: { id: 'corner-bakery', title: 'Corner Bakery', unit: 'hour' }, fixes: [], seed: 23,
    events: [
      { id: 'E1', tick: 1, type: 'crisis', who: null, text: 'Oven', data: {} },
      { id: 'E2', tick: 1, type: 'message', who: 'baker', text: 'Hi', data: { to: 'owner' } },
      { id: 'E3', tick: 1, type: 'failed', who: 'baker', text: 'Oven is down, so no cakes were made', data: { blocker: 'station:oven' } },
    ],
  },
});
const trace = () => ({ ...buildTrace(run(), { release: 'snowglobe@test', logFor: () => `${LOG}\n{"type":"assist` }), score: { score: 88.1, ordersMet: 2 } });
const all = node => [node, ...(node.children ?? []).flatMap(all)];

test('a turn is read as its real model requests, not as one lump', () => {
  const [turn, ...rest] = readTurns(LOG);
  assert.equal(rest.length, 0);
  assert.deepEqual(turn.requests.map(r => [r.start - T0, r.end - T0, r.usage.output]), [[100, 1600, 84], [1700, 4000, 307], [4150, 5000, 47]]);
  assert.deepEqual(turn.tools.map(t => [t.name, t.start - T0, t.end - T0]), [['ToolSearch', 1600, 1650], ['snowglobe_message', 3050, 3100], ['snowglobe_make', 4000, 4100]]);
});

test('an action that was accepted and then failed is an error with the real reason', () => {
  const tools = all(toSpans(trace())).filter(s => s.op === 'gen_ai.execute_tool');
  assert.deepEqual(tools.map(t => t.error), [null, null, 'Oven is down, so no cakes were made']);
  assert.equal(tools[2].attributes['error.type'], 'accepted_then_failed:station:oven');
  assert.equal(tools[2].attributes['snowglobe.event'], 'E3');
});

test('outcomes are left out when they cannot be matched for certain', () => {
  const r = run();
  r.world.events.pop();
  const t = buildTrace(r, { logFor: () => LOG });
  assert.ok(t.turns[0].tools.every(x => !x.outcome));
});

test('token totals follow the rules Sentry gives', () => {
  const chats = all(toSpans(trace())).filter(s => s.op === 'gen_ai.chat');
  assert.deepEqual(chats.map(c => c.attributes['gen_ai.usage.input_tokens']), [4002, 4302, 4702]);
  assert.deepEqual(chats.map(c => c.attributes['snowglobe.request.purpose']), ['find tools', 'act', 'closing sentence']);
  for (const c of chats) assert.ok(c.attributes['gen_ai.usage.cache_read.input_tokens'] <= c.attributes['gen_ai.usage.input_tokens']);
});

test('every span sits inside its parent and uses plain attribute values', () => {
  const check = node => {
    for (const v of Object.values(node.attributes)) assert.ok(['string', 'number', 'boolean'].includes(typeof v), `${node.name}: ${v}`);
    for (const c of node.children ?? []) { assert.ok(c.start >= node.start && c.end <= node.end && c.end >= c.start, `${c.name} in ${node.name}`); check(c); }
  };
  check(toSpans(trace(), { content: true }));
});

test('nothing the agents read or wrote is sent unless asked, and the account never is', () => {
  const quiet = JSON.stringify(toSpans(trace()));
  for (const private_ of [PROMPT, 'You are Teo', 'I baked', '"to":']) assert.ok(!quiet.includes(private_), private_);
  assert.ok(JSON.stringify(toSpans(trace(), { content: true })).includes(PROMPT));
  assert.ok(!JSON.stringify(trace()).includes(SECRET));
});

test('a run without a readable log still gives a trace', () => {
  const t = buildTrace(run(), { logFor: () => null });
  assert.equal(all(toSpans(t)).filter(s => s.op === 'gen_ai.invoke_agent').length, 1);
});

test('a session log is found by its id only', () => {
  const home = mkdtempSync(join(tmpdir(), 'snowglobe-home-'));
  mkdirSync(join(home, 'projects', 'p'), { recursive: true });
  writeFileSync(join(home, 'projects', 'p', `${SESSION}.jsonl`), LOG);
  assert.equal(findLog(SESSION, home), LOG);
  assert.equal(findLog('../../etc/passwd', home), null);
});

test('the sender delivers every span through the official SDK', async t => {
  const got = [];
  const server = createServer((req, res) => {
    const parts = [];
    req.on('data', c => parts.push(c)).on('end', () => {
      const body = Buffer.concat(parts);
      got.push((req.headers['content-encoding'] === 'gzip' ? gunzipSync(body) : body).toString());
      res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { send } = await import('../src/trace/send.js');
  const file = join(mkdtempSync(join(tmpdir(), 'snowglobe-trace-')), 'trace.json');
  writeFileSync(file, JSON.stringify(trace()));
  const id = await send(file, { dsn: `http://public@127.0.0.1:${server.address().port}/1`, content: true });
  assert.match(id, /^[0-9a-f]{32}$/);
  const spans = got.flatMap(e => e.split('\n').filter(Boolean).map(l => JSON.parse(l))).flatMap(x => x.items ?? []);
  assert.equal(spans.length, all(toSpans(trace())).length);
  assert.deepEqual([...new Set(spans.map(s => s.trace_id))], [id]);
  assert.equal(spans.filter(s => s.status === 'error').length, 1);
  assert.ok(!got.join().includes(SECRET));
});

test('the published traces are complete, private and show the fixes', () => {
  const dir = new URL('../examples/traces/', import.meta.url);
  const files = readdirSync(dir);
  assert.equal(files.length, 6);
  for (const f of files) {
    const text = readFileSync(new URL(f, dir), 'utf8');
    const personal = /[\w.+-]+@[\w.-]+\.[a-z]{2,}|[A-Z]:\\\\|\/Users\/|accountUuid|sentryDsn|viewerKey/i;
    assert.ok(personal.test('someone@example.com') && personal.test('"C:\\\\Users"'));
    assert.ok(!personal.test(text), f);
    const t = JSON.parse(text);
    assert.ok(t.turns.every(x => x.requests.length && !x.error), f);
    const failed = all(toSpans(t)).filter(s => s.op === 'gen_ai.execute_tool' && s.error).length;
    assert.equal(failed > 0, t.release === 'snowglobe@0.1.0', f);
  }
});
