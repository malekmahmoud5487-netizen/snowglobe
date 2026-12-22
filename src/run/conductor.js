// Runs one rehearsal: opens a turn, lets every role decide at the same time,
// closes the turn, repeats. How a role is asked is passed in (`ask`), so the
// same loop drives OpenClaw agents and the scripted team.
import { createWorld, beginTick, submit, endTick, view, shake } from '../engine/world.js';
import { score } from '../engine/score.js';

export function createRun({ id, scenario, options = {}, team, ask, turnTimeoutMs = 150_000, onChange = () => {} }) {
  const world = createWorld(scenario, options);
  const run = {
    id, team, world, status: 'waiting', error: null, thinking: new Set(), notes: [], missed: [],
    models: new Set(), stopRequested: false, done: null, turns: [], clock: { start: null, end: null, hours: [] },
  };
  const changed = kind => onChange(run, kind);

  // The only door agents have into the world. The role comes from the session
  // that made the call, never from anything the model wrote.
  run.act = (roleId, action) => {
    if (!run.thinking.has(roleId)) return { ok: false, reason: 'It is not your turn' };
    const result = submit(world, roleId, action);
    changed('decision');
    return result;
  };
  run.look = roleId => view(world, roleId);
  run.shake = crisisId => { const hit = shake(world, crisisId); changed('shake'); return hit; };
  run.stop = () => { run.stopRequested = true; };

  async function turnFor(role) {
    if (world.roles[role.id].awayUntil > world.tick) return;
    run.thinking.add(role.id);
    changed('thinking');
    const abort = new AbortController();
    let timer;
    try {
      const late = new Promise((_, reject) => {
        timer = setTimeout(() => { abort.abort(); reject(new Error(`no answer within ${Math.round(turnTimeoutMs / 1000)} seconds`)); }, turnTimeoutMs);
      });
      const said = await Promise.race([ask({ run, role, view: view(world, role.id), signal: abort.signal }), late]);
      const text = String(said ?? '').trim().slice(0, 280);
      if (text) run.notes.push({ tick: world.tick, role: role.id, text });
    } catch (e) {
      // A silent role is a visible gap in the record, not a hidden retry.
      run.missed.push({ tick: world.tick, role: role.id, reason: e.message });
    } finally {
      clearTimeout(timer);
      run.thinking.delete(role.id);
      changed('thinking');
    }
  }

  run.play = () => (run.done ??= (async () => {
    run.status = 'running';
    run.clock.start = Date.now();
    try {
      while (world.phase !== 'finished' && !run.stopRequested) {
        beginTick(world);
        const hour = { tick: world.tick, start: Date.now(), end: null };
        run.clock.hours.push(hour);
        changed('tick');
        await Promise.all(world.scenario.roles.map(turnFor));
        const asked = world.scenario.roles.filter(r => world.roles[r.id].awayUntil <= world.tick).length;
        const silent = run.missed.filter(m => m.tick === world.tick).length;
        endTick(world);
        hour.end = Date.now();
        changed('resolved');
        if (asked > 0 && silent === asked) throw new Error(`Nobody on the team answered in turn ${world.tick}: ${run.missed.at(-1).reason}`);
      }
      run.status = run.stopRequested && world.phase !== 'finished' ? 'stopped' : 'finished';
    } catch (e) {
      run.status = 'failed';
      run.error = e.message;
    }
    run.clock.end = Date.now();
    changed('end');
    return run;
  })());
  return run;
}

// What the audience sees. Unlike a role, the audience sees everything.
export function snapshot(run) {
  const w = run.world;
  const s = w.scenario;
  return {
    id: run.id, status: run.status, error: run.error, team: run.team, models: [...(run.models ?? [])],
    scenario: { id: s.id, title: s.title, tagline: s.tagline, unit: s.unit, ticks: s.ticks },
    fixes: w.fixes.map(f => ({ id: f, name: s.fixes[f].name })), seed: w.seed, storm: w.storm,
    tick: w.tick, phase: w.phase, cash: w.cash, commsDown: w.commsDownUntil > w.tick,
    roles: s.roles.map(r => ({
      id: r.id, name: r.name, title: r.title, emoji: r.emoji, thinking: run.thinking.has(r.id),
      away: w.roles[r.id].awayUntil > w.tick, knows: Object.keys(w.knows[r.id]),
      note: run.notes.findLast(n => n.role === r.id)?.text ?? null,
    })),
    stations: Object.entries(w.stations).map(([id, x]) => ({ id, name: s.stations[id].name, up: x.up, backAt: x.backAt })),
    stock: Object.entries(w.stock).map(([id, qty]) => ({ id, name: s.stock[id].name, qty })),
    orders: w.orders.map(o => ({ id: o.id, name: o.name, item: s.stock[o.item].name, qty: o.qty, due: o.due, onTime: o.onTime, late: o.late, closed: o.closed })),
    crises: Object.entries(s.crises).map(([id, c]) => ({ id, name: c.name, used: w.storm.some(x => x.crisis === id) })),
    facts: w.facts, events: w.events, notes: run.notes, missed: run.missed, score: score(w),
  };
}

// The compact form saved to disk: enough to replay the run exactly.
export function record(run) {
  const w = run.world;
  return {
    version: 1, id: run.id, status: run.status, error: run.error, team: run.team, scenario: w.scenario.id,
    fixes: w.fixes, seed: w.seed, storm: w.storm, models: [...run.models], decisions: w.decisions, notes: run.notes, missed: run.missed,
    score: score(w), report: run.report ?? null,
  };
}
