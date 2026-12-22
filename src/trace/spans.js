// Describes a trace as the spans Sentry Agent Tracing expects. Names and
// attributes: https://docs.sentry.io/platforms/javascript/guides/node/agent-tracing/manual-instrumentation/
const json = JSON.stringify;
const say = (role, content) => ({ role, parts: [{ type: 'text', content }] });
const parse = text => { try { return JSON.parse(text); } catch { return null; } };

function chat(turn, request, i, common, content) {
  const { usage: u } = request;
  const before = turn.requests[i - 1];
  const input = before
    ? before.calls.map(id => turn.tools.find(t => t.id === id)).map(t => ({ role: 'tool', parts: [{ type: 'tool_call_response', id: t.id, name: t.name, content: t.result }] }))
    : [say('user', turn.prompt)];
  const output = { role: 'assistant', parts: [
    ...request.text.map(t => ({ type: 'text', content: t })),
    ...request.calls.map(id => turn.tools.find(t => t.id === id)).map(t => ({ type: 'tool_call', id: t.id, name: t.name, arguments: t.input })),
  ] };
  return {
    op: 'gen_ai.chat', name: `chat ${request.model}`, start: request.start, end: request.end,
    attributes: {
      ...common, 'gen_ai.operation.name': 'chat', 'gen_ai.provider.name': 'anthropic',
      'gen_ai.request.model': request.model, 'gen_ai.response.model': request.model, 'gen_ai.response.id': request.id,
      'gen_ai.response.finish_reasons': json([request.stop]),
      // Sentry wants the total here, with the cached part as a subset of it.
      'gen_ai.usage.input_tokens': u.fresh + u.cacheRead + u.cacheWrite,
      'gen_ai.usage.cache_read.input_tokens': u.cacheRead, 'gen_ai.usage.cache_creation.input_tokens': u.cacheWrite,
      'gen_ai.usage.output_tokens': u.output, 'gen_ai.usage.reasoning.output_tokens': u.thinking,
      'snowglobe.request.purpose': request.calls.some(id => turn.tools.find(t => t.id === id).name === 'ToolSearch') ? 'find tools' : request.calls.length ? 'act' : 'closing sentence',
      ...(content ? { 'gen_ai.input.messages': json(input), 'gen_ai.output.messages': json([output]) } : {}),
    },
  };
}

function tool(call, common, content) {
  const answer = parse(call.result);
  const refused = call.error || answer?.ok === false;
  const failed = call.outcome && !call.outcome.ok;
  const reason = failed ? call.outcome.text : refused ? answer?.reason ?? 'The tool call failed' : null;
  return {
    op: 'gen_ai.execute_tool', name: `execute_tool ${call.name}`, start: call.start, end: call.end,
    error: reason,
    attributes: {
      ...common, 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': call.name,
      ...(call.outcome ? { 'snowglobe.outcome': call.outcome.text, 'snowglobe.event': call.outcome.event } : {}),
      ...(reason ? { 'error.type': failed ? `accepted_then_failed:${call.outcome.blocker}` : 'refused' } : {}),
      ...(content ? { 'gen_ai.tool.call.arguments': json(call.input), 'gen_ai.tool.call.result': call.result ?? '' } : {}),
    },
  };
}

function agent(turn, trace, content) {
  const common = {
    'gen_ai.agent.name': turn.agent, 'gen_ai.pipeline.name': `snowglobe ${trace.scenario}`,
    'gen_ai.conversation.id': `${trace.id}-${turn.role}`,
    ...(turn.tick ? { 'snowglobe.hour': turn.tick } : {}),
  };
  const sum = f => turn.requests.reduce((a, r) => a + f(r.usage), 0);
  return {
    op: 'gen_ai.invoke_agent', name: `invoke_agent ${turn.agent}`, start: turn.start, end: turn.end, error: turn.error ?? null,
    attributes: {
      ...common, 'gen_ai.operation.name': 'invoke_agent', 'snowglobe.requests': turn.requests.length,
      'snowglobe.output_tokens': sum(u => u.output),
      ...(turn.error ? { 'error.type': 'no_answer' } : {}),
      ...(content ? {
        'gen_ai.system_instructions': turn.system, 'gen_ai.input.messages': json([say('user', turn.prompt)]),
        'gen_ai.output.messages': json([say('assistant', turn.said ?? '')]),
      } : {}),
    },
    children: [...turn.requests.map((r, i) => chat(turn, r, i, common, content)), ...turn.tools.map(t => tool(t, common, content))].sort((a, b) => a.start - b.start),
  };
}

export function toSpans(trace, { content = false } = {}) {
  const agents = trace.turns.map(t => ({ tick: t.tick, span: agent(t, trace, content) }));
  return {
    op: 'snowglobe.rehearsal', name: `rehearsal ${trace.scenario}`, start: trace.start, end: trace.end,
    attributes: {
      'snowglobe.run': trace.id, 'snowglobe.scenario': trace.scenario, 'snowglobe.seed': trace.seed,
      'snowglobe.change': trace.fixes.join('+') || 'none', 'snowglobe.score': trace.score?.score, 'snowglobe.orders_met': trace.score?.ordersMet,
    },
    children: [
      ...trace.hours.map(h => ({
        op: 'snowglobe.hour', name: `${trace.unit} ${h.tick}`, start: h.start, end: h.end, attributes: { 'snowglobe.hour': h.tick },
        children: agents.filter(a => a.tick === h.tick).map(a => a.span),
      })),
      ...agents.filter(a => !a.tick).map(a => a.span),
    ],
  };
}
