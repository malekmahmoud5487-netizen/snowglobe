// The AI team. Every role plays in its own OpenClaw session. A tool call is
// matched to a role by the session OpenClaw says it came from, so an agent
// cannot act for somebody else by asking to.
import { score } from '../engine/score.js';
import { evidence, checkReport } from '../run/report.js';
import { directorNotes, directorPrompt, rolePrompt, turnNotes } from './prompts.js';

const text = { type: 'string', minLength: 1, maxLength: 240 };
const qty = { type: 'integer', minimum: 1 };
const id = description => ({ type: 'string', description });
const shape = (properties, required = Object.keys(properties)) => ({ type: 'object', additionalProperties: false, properties, required });

export const ROLE_TOOLS = {
  message: { description: 'Send one short message, at most 240 characters, to one teammate. They read it next turn.', parameters: shape({ to: id('Team member id'), text, about: id('Fact number such as F1, if the message passes on a fact') }, ['to', 'text']) },
  order: { description: 'Buy an item from a supplier.', parameters: shape({ supplier: id('Supplier id'), item: id('Item id'), qty }) },
  make: { description: 'Run a recipe at its station. The goods are ready next turn.', parameters: shape({ recipe: id('Recipe id'), batches: qty }) },
  repair: { description: 'Repair a station that is down.', parameters: shape({ station: id('Station id') }) },
  ship: { description: 'Ship finished goods for an order.', parameters: shape({ order: id('Order id'), qty }) },
};
const REPORT = {
  description: 'Send the after-action report. Every finding needs the ids of the events that show it.',
  parameters: shape({
    headline: { type: 'string', maxLength: 160 },
    findings: { type: 'array', minItems: 1, maxItems: 6, items: shape({ claim: { type: 'string', maxLength: 500 }, evidence: { type: 'array', minItems: 1, items: { type: 'string' } } }) },
    tryNext: id('Id of the change to test next'),
    why: { type: 'string', maxLength: 400 },
  }),
};
const answer = data => ({ content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data) }], details: data });

const STARTUP_WAIT_MS = 60_000;

function lastSaid(messages) {
  for (const m of [...messages].reverse()) {
    if (m?.role !== 'assistant') continue;
    const said = typeof m.content === 'string' ? m.content : (m.content ?? []).filter(c => c?.type === 'text').map(c => c.text).join(' ');
    if (said.trim()) return said.trim();
  }
  return '';
}

export function createOpenClawTeam({ subagent, agentId, turnTimeoutMs, logger }) {
  const seats = new Map();
  const keyFor = (run, seat) => `agent:${agentId}:subagent:snowglobe-${run.id}-${seat}`;

  // The page answers a little before OpenClaw can run agents. Nothing has
  // started when it says so, which makes waiting and asking again safe.
  async function launch(request) {
    const until = Date.now() + STARTUP_WAIT_MS;
    for (;;) {
      try { return await subagent.run(request); } catch (e) {
        if (!/during gateway startup/i.test(e.message) || Date.now() > until) throw e;
        await new Promise(r => setTimeout(r, 2000));
      }
    }
  }

  async function turn({ run, who, sessionKey, message, extraSystemPrompt, tools, timeoutMs }) {
    const entry = { ...who, prompt: message, system: extraSystemPrompt, start: Date.now(), end: null, session: null, said: null, error: null };
    run.turns.push(entry);
    try {
      const { runId, runtime } = await launch({ sessionKey, message, extraSystemPrompt, toolsAlsoAllow: tools, promptMode: 'minimal', lightContext: true, deliver: false });
      if (runtime?.model) run.models.add(`${runtime.provider}/${runtime.model}`.replace(/^claude-cli\//, 'anthropic/'));
      const result = await subagent.waitForRun({ runId, timeoutMs });
      if (result.status !== 'ok') throw new Error(result.error ? String(result.error).slice(0, 300) : `the agent turn ended with "${result.status}"`);
      const { messages } = await subagent.getSessionMessages({ sessionKey, limit: 6 });
      entry.session = messages.findLast(m => m?.__openclaw?.cliSessionId)?.__openclaw.cliSessionId ?? null;
      return entry.said = lastSaid(messages);
    } catch (e) { entry.error = e.message; throw e; } finally { entry.end = Date.now(); }
  }

  return {
    // Tools for one session: a role gets its job's actions, the Director gets
    // the report, and any other session gets nothing from here.
    toolsFor(sessionKey) {
      const seat = seats.get(sessionKey);
      if (!seat) return [];
      if (seat.director) {
        return [{
          name: 'snowglobe_report', label: 'Report', ...REPORT,
          async execute(_call, params) {
            seat.draft = params;
            const checked = checkReport(seat.run, params);
            return answer({ accepted: checked.findings.length, rejected: checked.dropped });
          },
        }];
      }
      return seat.role.can.map(type => ({
        name: `snowglobe_${type}`, label: type[0].toUpperCase() + type.slice(1), ...ROLE_TOOLS[type],
        async execute(_call, params) { return answer(seat.run.act(seat.role.id, { ...params, type })); },
      }));
    },
    // OpenClaw's general instructions cover servers, repositories and channel
    // setup. A player has none of those, so it gets its own instructions only.
    promptFor: sessionKey => seats.get(sessionKey)?.prompt,
    create(run) {
      const scenario = run.world.scenario;
      for (const role of scenario.roles) seats.set(keyFor(run, role.id), { run, role, prompt: rolePrompt(scenario, role) });
      return ({ role, view }) => turn({
        run, who: { role: role.id, agent: role.name, tick: view.tick },
        sessionKey: keyFor(run, role.id), message: turnNotes(view), extraSystemPrompt: seats.get(keyFor(run, role.id)).prompt,
        tools: role.can.map(a => `snowglobe_${a}`), timeoutMs: turnTimeoutMs,
      });
    },
    async report(run) {
      const sessionKey = keyFor(run, 'director');
      const seat = { run, director: true, draft: null, prompt: directorPrompt() };
      seats.set(sessionKey, seat);
      await turn({ run, who: { role: 'director', agent: 'Director', tick: null }, sessionKey, message: directorNotes(run, evidence(run), score(run.world)), extraSystemPrompt: seat.prompt, tools: ['snowglobe_report'], timeoutMs: turnTimeoutMs * 2 });
      if (!seat.draft) throw new Error('The Director did not send a report');
      return seat.draft;
    },
    dispose(run) {
      for (const [k, seat] of seats) if (seat.run === run) seats.delete(k);
      logger?.info?.(`snowglobe: ${run.id} closed with ${run.status}${run.error ? `: ${run.error}` : ''}${run.reportError ? ` (no report: ${run.reportError})` : ''}`);
    },
  };
}
