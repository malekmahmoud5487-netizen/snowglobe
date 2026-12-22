import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';
import { createManager, clockworkTeam } from './src/run/manager.js';
import { createStore } from './src/run/store.js';
import { createOpenClawTeam, ROLE_TOOLS } from './src/team/openclaw.js';
import { operatorTools } from './src/team/operator.js';
import { createHandler, newKey } from './src/ui/http.js';

const OPERATOR = ['scenarios', 'start', 'shake', 'status', 'compare'].map(n => `snowglobe_${n}`);
const PLAYER = [...Object.keys(ROLE_TOOLS), 'report'].map(n => `snowglobe_${n}`);

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const SENDER = fileURLToPath(new URL('./src/trace/send.js', import.meta.url));

export default definePluginEntry({
  id: 'snowglobe',
  name: 'Snowglobe',
  description: 'Rehearse a crisis before it happens. OpenClaw agents play your team, you shake the globe.',
  register(api) {
    const cfg = api.pluginConfig ?? {};
    const agentId = cfg.agentId ?? 'snowglobe';
    const turnTimeoutMs = (cfg.turnTimeoutSeconds ?? 180) * 1000;
    const key = cfg.viewerKey ?? newKey();
    const port = Number(process.env.OPENCLAW_GATEWAY_PORT) || api.config?.gateway?.port || 18789;
    const link = () => `http://127.0.0.1:${port}/snowglobe/#key=${key}`;

    const sendTrace = file => execFile(process.execPath, [SENDER, file], {
      env: { ...process.env, SENTRY_DSN: cfg.sentryDsn, SNOWGLOBE_TRACE_CONTENT: cfg.sentryContent ? '1' : '0' }, timeout: 60_000, windowsHide: true,
    }, (e, out, err) => (e ? api.logger.warn(`snowglobe: the trace was not sent: ${(err || e.message).trim().split('\n').at(-1)}`) : api.logger.info(`snowglobe: trace ${out.trim()} sent to Sentry`)));

    let ready = null;
    const setup = () => (ready ??= (() => {
      const store = createStore(cfg.runsDir ?? join(api.runtime.state.resolveStateDir(), 'snowglobe', 'runs'));
      const agents = createOpenClawTeam({ subagent: api.runtime.subagent, agentId, turnTimeoutMs, logger: api.logger });
      const manager = createManager({
        store, turnTimeoutMs: turnTimeoutMs + 5000, teams: { openclaw: agents, clockwork: clockworkTeam({ delayMs: 700 }) },
        onError: e => api.logger.warn(`snowglobe: ${e.message}`),
        release: `snowglobe@${version}`, onTrace: cfg.sentryDsn ? sendTrace : undefined,
      });
      return { agents, manager, handle: createHandler({ manager, key, base: '/snowglobe' }) };
    })());

    api.on('before_prompt_build', (_event, ctx) => {
      const systemPrompt = ctx.agentId === agentId && ctx.sessionKey ? setup().agents.promptFor(ctx.sessionKey) : null;
      return systemPrompt ? { systemPrompt } : undefined;
    });
    api.registerTool(ctx => (ctx.agentId === agentId && ctx.sessionKey ? setup().agents.toolsFor(ctx.sessionKey) : null), { names: PLAYER });
    api.registerTool(ctx => (ctx.agentId === agentId || ctx.senderIsOwner === false ? null : operatorTools({ manager: setup().manager, link })), { names: OPERATOR });
    api.registerHttpRoute({ path: '/snowglobe', match: 'prefix', auth: 'plugin', handler: (req, res) => setup().handle(req, res) });
    api.registerCommand({
      name: 'snowglobe', description: 'Get the link to the live Snowglobe page.', requireAuth: true,
      handler: () => ({ text: `Open Snowglobe: ${link()}` }),
    });
  },
});
