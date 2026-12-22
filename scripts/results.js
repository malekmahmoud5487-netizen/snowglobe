// Summarises saved rehearsals: node scripts/results.js <runs folder>
import { createStore } from '../src/run/store.js';
import { createManager } from '../src/run/manager.js';

const store = createStore(process.argv[2] ?? 'runs');
const manager = createManager({ store, teams: {} });
const groups = manager.groups();
for (const g of groups) console.log(`${g.scenario} | ${g.team} | ${g.fixes.join(', ') || 'as is'} | ${g.runs.map(r => `seed ${r.seed}: ${r.score} (${r.ordersMet}/${r.ordersTotal})`).join(', ')}`);
for (const a of groups.filter(g => !g.fixes.length)) for (const b of groups.filter(g => g.fixes.length)) {
  try { const c = manager.compare(a.key, b.key); console.log(`${a.scenario}, ${a.team}: ${c.before.mean} (${c.before.low} to ${c.before.high}) -> with ${b.fixes.join(', ')}: ${c.after.mean} (${c.after.low} to ${c.after.high}): ${c.verdict}`); } catch { /* different scenarios */ }
}
