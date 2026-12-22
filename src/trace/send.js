// Sends one saved trace to Sentry: node src/trace/send.js <trace.json>
// It runs as its own process, so OpenClaw never loads the Sentry SDK and a
// problem here cannot disturb a rehearsal.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { toSpans } from './spans.js';

export function emit(Sentry, node, parentSpan) {
  const span = Sentry.startInactiveSpan({ op: node.op, name: node.name, startTime: new Date(node.start), attributes: node.attributes, parentSpan });
  for (const child of node.children ?? []) emit(Sentry, child, span);
  if (node.error) span.setStatus({ code: 2, message: node.error });
  span.end(new Date(node.end));
  return span;
}

export async function send(file, { dsn, content = false, environment = 'rehearsal' }) {
  const trace = JSON.parse(readFileSync(file, 'utf8'));
  const Sentry = await import('@sentry/node');
  Sentry.init({
    dsn, environment, release: trace.release, tracesSampleRate: 1,
    // Send the spans above and nothing about this computer.
    defaultIntegrations: false, serverName: 'snowglobe',
  });
  const root = Sentry.startNewTrace(() => emit(Sentry, toSpans(trace, { content })));
  const { traceId } = root.spanContext();
  if (!await Sentry.close(20_000)) throw new Error('Sentry did not confirm the trace in time');
  return traceId;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { SENTRY_DSN: dsn, SNOWGLOBE_TRACE_CONTENT: content } = process.env;
  if (!dsn || !process.argv[2]) { console.error('Usage: SENTRY_DSN=... node src/trace/send.js <trace.json>'); process.exit(2); }
  console.log(await send(process.argv[2], { dsn, content: content === '1' }));
}
