// Prints how the scripted team does in every scenario, crisis and fix.
import { readdirSync } from 'node:fs';
import { loadScenario, playClockwork } from '../src/run/headless.js';
import { score } from '../src/engine/score.js';

const seeds = [1, 2, 3, 4, 5];
const mean = (s, o) => Math.round(seeds.reduce((n, seed) => n + score(playClockwork(s, { ...o, seed })).score, 0) / seeds.length);
for (const f of readdirSync(new URL('../scenarios/', import.meta.url))) {
  const s = loadScenario(f.replace('.json', ''));
  console.log(`\n${s.title}: calm ${mean(s, { storm: [] })}, default storm ${mean(s, {})}`);
  console.log('  each crisis alone at hour 3:', Object.keys(s.crises).map(c => `${c} ${mean(s, { storm: [{ at: 3, crisis: c }] })}`).join(', '));
  console.log('  default storm with fix:', Object.keys(s.fixes).map(x => `${x} ${mean(s, { fixes: [x] })}`).join(', '));
}
