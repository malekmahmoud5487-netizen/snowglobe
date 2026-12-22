// Owns the current run, the saved runs and everyone watching.
import { createRun, record, snapshot } from './conductor.js';
import { checkReport } from './report.js';
import { loadScenario } from './headless.js';
import { replay } from '../engine/world.js';
import { compare, score } from '../engine/score.js';
import { buildTrace } from '../trace/record.js';
import { clockwork, clockworkMemory } from '../team/clockwork.js';

const wait = ms => new Promise(r => setTimeout(r, ms));

// The scripted team, asked through the same door as the agents.
export function clockworkTeam({ delayMs = 0 } = {}) {
  return {
    create(run) {
      const memory = clockworkMemory(run.world.scenario);
      return async ({ role, view }) => {
        if (delayMs) await wait(delayMs * (0.6 + 0.8 * ((role.id.length * 7 + view.tick * 3) % 10) / 10));
        for (const a of clockwork(view, memory[role.id])) run.act(role.id, a);
        return '';
      };
    },
  };
}

// Runs belong together when only luck and decisions differ between them. A
// different model is a different team.
const groupKey = r => JSON.stringify([r.scenario, r.team, [...(r.models ?? [])].sort(), [...r.fixes].sort(), [...r.storm].sort((a, b) => a.at - b.at || a.crisis.localeCompare(b.crisis))]);

export function createManager({ store, teams, turnTimeoutMs, onTrace, release, onError = () => {} }) {
  let current = null;
  let counter = 0;
  const watchers = new Set();
  const tell = () => { for (const w of watchers) w(state()); };
  const state = () => (current ? snapshot(current) : null);
  const busy = () => Boolean(current && ['waiting', 'running', 'reporting'].includes(current.status));

  function start({ scenario: scenarioId = 'north-pole', team = 'clockwork', fixes = [], seed, storm } = {}) {
    if (busy()) throw new Error('A rehearsal is already running');
    if (!Object.hasOwn(teams, team)) throw new Error(`Unknown team "${team}". Choose from: ${Object.keys(teams).join(', ')}`);
    const scenario = loadScenario(scenarioId);
    const options = { fixes, seed: Number.isInteger(seed) ? seed : scenario.seed, storm: storm ?? scenario.storm };
    counter += 1;
    const id = `${scenarioId}-${new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14)}-${counter}`;
    let ask;
    const run = createRun({ id, scenario, options, team, turnTimeoutMs, ask: x => ask(x), onChange: (_run, kind) => { if (kind !== 'end') tell(); } });
    ask = teams[team].create(run);
    current = run;
    run.finished = run.play().then(async () => {
      // Watchers hear that a run is over only once it is saved, report included.
      const ending = run.status;
      if (ending === 'finished' && teams[team].report) {
        run.status = 'reporting';
        tell();
        try { run.report = checkReport(run, await teams[team].report(run)); } catch (e) { run.reportError = e.message; onError(e); }
      }
      run.status = ending;
      store.save(record(run));
      if (run.turns.length) {
        // The run is already safe on disk. A missing trace must not undo that.
        try { onTrace?.(store.saveTrace({ ...buildTrace(run, { release }), score: score(run.world) })); } catch (e) { onError(e); }
      }
      await teams[team].dispose?.(run);
      tell();
      return run;
    }).catch(e => { run.status = 'failed'; run.error = e.message; onError(e); tell(); return run; });
    tell();
    return run;
  }

  // Rebuilds a saved run turn by turn, for the replay slider.
  function frames(id) {
    const saved = store.load(id);
    const scenario = loadScenario(saved.scenario);
    const list = [];
    replay(scenario, saved, saved.decisions, w => {
      const upTo = x => x.tick <= w.tick;
      list.push(structuredClone(snapshot({
        id, status: 'replay', error: null, team: saved.team, world: w, thinking: new Set(),
        notes: saved.notes.filter(upTo), missed: saved.missed.filter(upTo),
      })));
    });
    return { id, report: saved.report, frames: list };
  }

  function groups() {
    const map = new Map();
    for (const r of store.list().filter(x => x.status === 'finished')) {
      const key = groupKey(r);
      if (!map.has(key)) map.set(key, { key, scenario: r.scenario, team: r.team, models: r.models ?? [], fixes: r.fixes, storm: r.storm, runs: [] });
      map.get(key).runs.push({ id: r.id, score: r.score, seed: r.seed, ordersMet: r.ordersMet, ordersTotal: r.ordersTotal });
    }
    return [...map.values()];
  }

  // Every change tried under the same conditions as the current run: same
  // scenario, crises, team and model. Only these can be compared fairly.
  function tested() {
    if (!current) return [];
    const own = record(current);
    const alike = g => groupKey({ ...g, fixes: [] }) === groupKey({ ...own, fixes: [] });
    const all = groups().filter(alike);
    const none = all.find(g => !g.fixes.length);
    return all.map(g => ({
      fixes: g.fixes, runs: g.runs.map(r => ({ seed: r.seed, score: r.score, ordersMet: r.ordersMet })),
      ...(none && g !== none ? { againstNoChange: compare(none.runs, g.runs) } : {}),
    }));
  }

  return {
    start, state, frames, groups, tested, busy,
    current: () => current,
    shake(crisis) { if (!current || current.status !== 'running') throw new Error('No rehearsal is running'); return current.shake(crisis); },
    stop() { if (!busy()) throw new Error('No rehearsal is running'); current.stop(); },
    compare(beforeKey, afterKey) {
      const all = groups();
      const before = all.find(g => g.key === beforeKey);
      const after = all.find(g => g.key === afterKey);
      if (!before || !after) throw new Error('Pick two groups of finished runs');
      if (before.scenario !== after.scenario) throw new Error('Both groups must use the same scenario');
      return { before: before.fixes, after: after.fixes, ...compare(before.runs, after.runs) };
    },
    watch(fn) { watchers.add(fn); return () => watchers.delete(fn); },
    teams: () => Object.keys(teams),
  };
}
