// Standalone demo: the scripted team, no OpenClaw and no model needed.
// Usage: npm run demo   (options: --port 4242 --delay 900)
// npm run published opens a copy of the published runs, so yours never mix in.
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createManager, clockworkTeam } from '../src/run/manager.js';
import { createStore } from '../src/run/store.js';
import { createHandler, newKey } from '../src/ui/http.js';

const { values } = parseArgs({ options: { port: { type: 'string', default: '4242' }, delay: { type: 'string', default: '900' }, runs: { type: 'string' }, published: { type: 'boolean', default: false }, key: { type: 'string' } } });
const here = path => fileURLToPath(new URL(path, import.meta.url));
const copy = () => { const dir = mkdtempSync(join(tmpdir(), 'snowglobe-')); cpSync(here('../examples/runs'), dir, { recursive: true }); return dir; };
const store = createStore(values.published ? copy() : values.runs ?? here('../runs'));
const manager = createManager({ store, teams: { clockwork: clockworkTeam({ delayMs: Number(values.delay) }) }, onError: e => console.error(e.message) });
const key = values.key ?? newKey();
createServer(createHandler({ manager, key })).listen(Number(values.port), '127.0.0.1', () => {
  console.log(`Snowglobe is ready: http://127.0.0.1:${values.port}/#key=${key}`);
});
