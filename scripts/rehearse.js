// Starts rehearsals on a running Snowglobe and prints progress.
// node scripts/rehearse.js --url http://127.0.0.1:18789/snowglobe --key KEY --team openclaw --fix spare_gear --seeds 1,2,3
import { parseArgs } from 'node:util';

const { values: v } = parseArgs({ options: {
  url: { type: 'string', default: 'http://127.0.0.1:18789/snowglobe' }, key: { type: 'string', default: process.env.SNOWGLOBE_KEY ?? '' },
  scenario: { type: 'string', default: 'north-pole' }, team: { type: 'string', default: 'openclaw' }, fix: { type: 'string', multiple: true, default: [] },
  seeds: { type: 'string', default: '24' }, 'watch-seconds': { type: 'string', default: '3600' }, attach: { type: 'boolean', default: false },
} });
const headers = { 'x-snowglobe-key': v.key, 'content-type': 'application/json' };
// OpenClaw answers 503 while it is starting. Wait for it, but not forever.
const patient = async (url, options) => {
  for (let tries = 0; ; tries++) {
    const r = await fetch(url, options).catch(e => { if (tries >= 45) throw e; return null; });
    if (r && (r.status !== 503 || tries >= 45)) return r;
    await new Promise(done => setTimeout(done, 2000));
  }
};
const start = async seed => {
  const r = await patient(`${v.url}/api/start`, { method: 'POST', headers, body: JSON.stringify({ scenario: v.scenario, team: v.team, fixes: v.fix, seed }) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error);
  return j.id;
};
const deadline = Date.now() + Number(v['watch-seconds']) * 1000;

async function follow() {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), Math.max(0, deadline - Date.now()));
  let printed = 0; let turn = 0; const began = Date.now(); let last;
  try {
    const r = await patient(`${v.url}/api/live?key=${encodeURIComponent(v.key)}`, { signal: abort.signal });
    let buffer = '';
    for await (const chunk of r.body.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const line = buffer.slice(0, end); buffer = buffer.slice(end + 2);
        if (!line.startsWith('data: ')) continue;
        const s = JSON.parse(line.slice(6));
        if (!s) continue;
        last = s;
        const who = id => s.roles.find(x => x.id === id)?.name;
        if (s.tick !== turn) { turn = s.tick; console.log(`-- ${s.scenario.unit} ${turn} (${Math.round((Date.now() - began) / 1000)}s)`); }
        for (const e of s.events.slice(printed)) console.log(`${e.id} ${e.type} ${e.who ? who(e.who) : ''}${e.type === 'message' ? ` to ${who(e.data.to)}` : ''}: ${e.text}`);
        printed = s.events.length;
        if (['finished', 'failed', 'stopped'].includes(s.status)) { clearTimeout(timer); return s; }
      }
    }
  } catch (e) { if (!abort.signal.aborted) throw e; }
  return last;
}
for (const seed of v.attach ? [null] : v.seeds.split(',').map(Number)) {
  if (seed !== null) console.log(`Started ${await start(seed)}`);
  const s = await follow();
  console.log(`${s.status}${s.error ? `: ${s.error}` : ''}, turn ${s.tick}, score ${s.score.score}, orders ${s.score.ordersMet}/${s.score.ordersTotal}, silent turns ${s.missed.length}`);
  for (const m of s.missed.slice(0, 5)) console.log(`  silent: ${m.role} in turn ${m.tick}: ${m.reason}`);
}
