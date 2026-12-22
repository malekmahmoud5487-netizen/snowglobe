// Tools for the agent you chat with: set up a rehearsal, shake it, read the
// result. They describe outcomes with the engine's numbers.
import { listScenarios } from '../ui/http.js';

const shape = (properties, required = []) => ({ type: 'object', additionalProperties: false, properties, required });
const answer = data => ({ content: [{ type: 'text', text: JSON.stringify(data) }], details: data });

export function operatorTools({ manager, link }) {
  const tool = (name, label, description, parameters, run) => ({
    name: `snowglobe_${name}`, label, description, parameters,
    async execute(_call, params) { return answer(await run(params ?? {})); },
  });
  const brief = () => {
    const s = manager.state();
    if (!s) {
      const saved = manager.groups().length;
      return { status: saved ? 'none since the last restart; read the saved runs with snowglobe_compare' : 'no rehearsal yet', link: link() };
    }
    const { report, world } = manager.current();
    const name = id => world.scenario.fixes?.[id]?.name ?? id;
    return {
      id: s.id, status: s.status, error: s.error, team: s.team === 'clockwork' ? 'clockwork (scripted, no AI)' : s.team, changesInThisRun: world.fixes.map(name), seed: world.seed, turn: s.tick, of: s.scenario.ticks, score: s.score.score, orders: s.score.orders,
      crises: s.facts.map(f => f.text), howNewsTravelled: s.score.spread, blockers: s.score.blockers, silentTurns: s.missed, report,
      testedSoFar: manager.tested().map(({ fixes, ...t }) => ({ change: fixes.map(name).join(' + ') || 'none', ...t })),
      howToJudge: 'Judge a change only against the "none" runs in testedSoFar. For a single run, use the "none" run with the same seed, because it had the same luck. Never compare with a run that had another change. Before suggesting a next test, check that it is not in testedSoFar.',
      link: link(),
    };
  };
  return [
    tool('scenarios', 'Scenarios', 'List the teams, crises and changes that can be rehearsed.', shape({}), () => listScenarios()),
    tool('start', 'Start rehearsal', 'Start a crisis rehearsal in the background and return the link to watch it. It takes several minutes; check snowglobe_status later instead of waiting.', shape({
      scenario: { type: 'string' }, team: { type: 'string', enum: manager.teams(), description: 'openclaw for AI agents, clockwork for the free scripted baseline' },
      fixes: { type: 'array', items: { type: 'string' }, description: 'Changes to test, by id' }, seed: { type: 'integer' },
      storm: { type: 'array', items: shape({ at: { type: 'integer', minimum: 1 }, crisis: { type: 'string' } }, ['at', 'crisis']), description: 'Which crisis strikes in which turn. Leave out for the default storm.' },
    }, ['scenario', 'team']), p => ({ id: manager.start(p).id, link: link() })),
    tool('shake', 'Shake', 'Add a crisis to the running rehearsal. It strikes next turn.', shape({ crisis: { type: 'string' } }, ['crisis']), p => manager.shake(p.crisis)),
    tool('status', 'Status', 'Read the current or last rehearsal: score, orders, how news travelled, blockers, the report, and which changes were already tested under the same conditions.', shape({}), brief),
    tool('compare', 'Compare', 'Compare finished runs with and without a change. Call without arguments to list the groups. Report the verdict as given: with fewer than 3 runs each, or overlapping ranges, it is not proof.', shape({ before: { type: 'string' }, after: { type: 'string' } }), p => (p.before && p.after ? manager.compare(p.before, p.after) : manager.groups())),
  ];
}
