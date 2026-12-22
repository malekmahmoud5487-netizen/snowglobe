// Plays a whole run with the scripted team. No model, no network.
import { readFileSync } from 'node:fs';
import { createWorld, beginTick, submit, endTick, view } from '../engine/world.js';
import { validateScenario } from '../engine/scenario.js';
import { clockwork, clockworkMemory } from '../team/clockwork.js';

export function loadScenario(id) {
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error(`"${id}" is not a scenario id`);
  return validateScenario(JSON.parse(readFileSync(new URL(`../../scenarios/${id}.json`, import.meta.url), 'utf8')));
}

export function playClockwork(scenario, options = {}) {
  const w = createWorld(scenario, options);
  const memory = clockworkMemory(w.scenario);
  while (w.phase !== 'finished') {
    beginTick(w);
    for (const r of w.scenario.roles) for (const a of clockwork(view(w, r.id), memory[r.id])) submit(w, r.id, a);
    endTick(w);
  }
  return w;
}
