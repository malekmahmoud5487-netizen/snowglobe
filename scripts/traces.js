// Sums up saved traces, one column per version:
// node scripts/traces.js <folder with traces>
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { toSpans } from '../src/trace/spans.js';

// Claude Opus 5.6 list prices in dollars per million tokens. Claude Code writes
// its cache with a one-hour lifetime, which costs twice the input price.
const PRICE = { fresh: 4, cacheRead: 0.2, cacheWrite: 8, output: 20 };
const cost = u => Object.entries(PRICE).reduce((sum, [k, p]) => sum + u[k] * p, 0) / 1e6;
const all = node => [node, ...(node.children ?? []).flatMap(all)];

export function summary(trace) {
  const spans = all(toSpans(trace));
  const requests = trace.turns.flatMap(t => t.requests);
  const chats = spans.filter(s => s.op === 'gen_ai.chat');
  const purpose = p => chats.filter(c => c.attributes['snowglobe.request.purpose'] === p).length;
  const failed = spans.filter(s => s.op === 'gen_ai.execute_tool' && s.error);
  const director = trace.turns.find(t => t.role === 'director');
  const opening = trace.turns.filter(t => t.tick === 1 && t.requests.length);
  const total = f => requests.reduce((a, r) => a + f(r.usage), 0);
  return {
    'model requests': requests.length,
    'requests to find tools': purpose('find tools'),
    'accepted, then failed': failed.length,
    'of these, station was down': failed.filter(s => s.attributes['error.type'].includes('station:')).length,
    'first request, tokens in': opening.reduce((a, t) => { const u = t.requests[0].usage; return a + u.fresh + u.cacheRead + u.cacheWrite; }, 0) / opening.length,
    'tokens in': total(u => u.fresh + u.cacheRead + u.cacheWrite),
    'tokens out': total(u => u.output),
    'Director, tokens out after the report': director?.requests.at(-1)?.usage.output ?? 0,
    'cost in dollars at list price': requests.reduce((a, r) => a + cost(r.usage), 0),
    'seconds, hours only': trace.hours.reduce((a, h) => a + h.end - h.start, 0) / 1000,
    'seconds, hours 2 and later': trace.hours.filter(h => h.tick > 1).reduce((a, h) => a + h.end - h.start, 0) / 1000,
    'seconds, Director': director ? (director.end - director.start) / 1000 : 0,
    score: trace.score.score,
  };
}

const dir = process.argv[2];
if (!dir) { console.error('Usage: node scripts/traces.js <folder with traces>'); process.exit(2); }
const groups = {};
for (const f of readdirSync(dir).filter(x => x.endsWith('.json')).sort()) {
  const trace = JSON.parse(readFileSync(join(dir, f), 'utf8'));
  (groups[`${trace.scenario} ${trace.release}${trace.fixes.length ? ` +${trace.fixes}` : ''}`] ??= []).push(summary(trace));
}
const show = n => (Math.abs(n) >= 100 ? Math.round(n) : Math.round(n * 100) / 100);
for (const [name, runs] of Object.entries(groups)) {
  console.log(`\n${name}, ${runs.length} run${runs.length === 1 ? '' : 's'}: mean (lowest to highest)`);
  for (const key of Object.keys(runs[0])) {
    const v = runs.map(r => r[key]);
    console.log(`  ${key.padEnd(40)} ${show(v.reduce((a, b) => a + b) / v.length)} (${show(Math.min(...v))} to ${show(Math.max(...v))})`);
  }
}
