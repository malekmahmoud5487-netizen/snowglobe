// Turns a finished rehearsal into one trace: who was asked, what the model did,
// which tools it used, and how each action really ended.
import { findLog, readTurns } from './claude-log.js';

const ENDINGS = new Set(['message', 'ordered', 'making', 'repairing', 'shipped', 'failed']);

// A tool answers "ok" when an action is accepted. Whether it worked is known
// only when the hour closes, because everybody acts at once. The engine settles
// a role's actions in the order they were made, so the two lists line up.
export function addOutcomes(turn, events) {
  const endings = events.filter(e => e.tick === turn.tick && e.who === turn.role && ENDINGS.has(e.type));
  const accepted = turn.tools.filter(t => /"ok":true/.test(t.result ?? ''));
  if (endings.length !== accepted.length) return;
  accepted.forEach((tool, i) => {
    const e = endings[i];
    tool.outcome = { event: e.id, ok: e.type !== 'failed', text: e.type === 'message' ? 'Delivered' : e.text, blocker: e.type === 'failed' ? e.data.blocker : null };
  });
}

export function buildTrace(run, { release, logFor = findLog } = {}) {
  const w = run.world;
  const s = w.scenario;
  const logs = new Map();
  const logTurns = id => {
    if (!logs.has(id)) { const text = id && logFor(id); logs.set(id, text ? readTurns(text) : []); }
    return logs.get(id);
  };
  const turns = run.turns.map(({ session, ...t }) => {
    // The prompt is ours, so it finds the right entry even after a lost turn.
    const seen = logTurns(session).find(x => x.prompt.includes(t.prompt));
    const turn = { ...t, requests: seen?.requests ?? [], tools: seen?.tools ?? [] };
    addOutcomes(turn, w.events);
    return turn;
  });
  return {
    version: 1, id: run.id, release, scenario: s.id, title: s.title, unit: s.unit, team: run.team, models: [...run.models],
    fixes: w.fixes, seed: w.seed, start: run.clock.start, end: Math.max(run.clock.end, ...turns.map(t => t.end)), hours: run.clock.hours, turns,
  };
}
