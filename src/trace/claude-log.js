// Reads what an agent turn really did from Claude Code's own session log.
// OpenClaw reports usage for the last model request of a turn only, while the
// log has every request with its start, its end and its tokens.
//
// The log also holds things that are none of Snowglobe's business, such as the
// account behind the login. So this file picks single fields and never passes a
// log entry on.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function findLog(sessionId, home = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')) {
  const root = join(home, 'projects');
  if (!/^[0-9a-f-]{36}$/i.test(sessionId) || !existsSync(root)) return null;
  for (const project of readdirSync(root)) {
    const file = join(root, project, `${sessionId}.jsonl`);
    if (existsSync(file)) return readFileSync(file, 'utf8');
  }
  return null;
}

const textOf = content => (typeof content === 'string' ? content : (content ?? []).filter(c => c.type === 'text').map(c => c.text).join(''));
const toolName = name => name.replace(/^mcp__openclaw__/, '');

// One entry per prompt the agent received, each with its model requests and
// tool calls. Several log lines can belong to one request: they share an id.
export function readTurns(log) {
  const turns = [];
  const asked = new Map(); // when each request left, by request id
  const began = new Map(); // when each tool started, by tool call id
  const calls = new Map();
  let turn = null;
  let last = 0;
  for (const line of log.split('\n')) {
    if (!line.trim()) continue;
    let l;
    try { l = JSON.parse(line); } catch { continue; } // a line cut off mid-write
    const at = Date.parse(l.timestamp);
    if (l.type === 'api-request') asked.set(l.id, at);
    else if (l.type === 'call-started') began.set(l.toolUseId, at);
    else if (l.type === 'user' && !l.isSidechain) {
      const results = Array.isArray(l.message.content) ? l.message.content.filter(c => c.type === 'tool_result') : [];
      if (!results.length) turns.push(turn = { prompt: textOf(l.message.content), start: at, requests: [], tools: [] });
      for (const r of results) {
        const call = calls.get(r.tool_use_id);
        if (call) Object.assign(call, { end: at, result: textOf(r.content), error: r.is_error === true });
      }
      last = at;
    } else if (l.type === 'assistant' && turn && !l.isSidechain) {
      const m = l.message;
      let r = turn.requests.find(x => x.id === m.id);
      if (!r) turn.requests.push(r = { id: m.id, model: m.model, start: asked.get(l.requestRef) ?? last, text: [], calls: [] });
      const u = m.usage;
      Object.assign(r, {
        end: at, stop: m.stop_reason,
        usage: {
          fresh: u.input_tokens, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0,
          output: u.output_tokens, thinking: u.output_tokens_details?.thinking_tokens ?? 0,
        },
      });
      for (const c of m.content) {
        if (c.type === 'text') r.text.push(c.text);
        if (c.type !== 'tool_use') continue;
        const call = { id: c.id, name: toolName(c.name), input: c.input, start: at, end: at, result: null, error: false };
        r.calls.push(c.id);
        turn.tools.push(call);
        calls.set(c.id, call);
      }
    }
  }
  // Starts are matched last, because the log may note them after the call.
  for (const [id, call] of calls) call.start = Math.min(began.get(id) ?? call.start, call.end);
  return turns;
}
