// The web side: a page, a live event stream and a small JSON API. The same
// handler serves the OpenClaw plugin route and the standalone demo.
import { readFileSync, readdirSync } from 'node:fs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { loadScenario } from '../run/headless.js';

const FILES = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'] };
const MAX_BODY = 20_000;

export const newKey = () => randomBytes(18).toString('base64url');

const same = (a, b) => {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

async function readJson(req) {
  let size = 0;
  const parts = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error('Request is too large');
    parts.push(chunk);
  }
  return parts.length ? JSON.parse(Buffer.concat(parts).toString('utf8')) : {};
}

export function listScenarios() {
  return readdirSync(new URL('../../scenarios/', import.meta.url)).filter(f => f.endsWith('.json')).map(f => {
    const s = loadScenario(f.slice(0, -5));
    return {
      id: s.id, title: s.title, tagline: s.tagline, storm: s.storm,
      crises: Object.entries(s.crises).map(([id, c]) => ({ id, name: c.name })),
      fixes: Object.entries(s.fixes).map(([id, f2]) => ({ id, name: f2.name })),
    };
  });
}

export function createHandler({ manager, key, base = '' }) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    let path = url.pathname;
    if (base) {
      if (path !== base && !path.startsWith(`${base}/`)) return false;
      if (path === base) { res.writeHead(302, { location: `${base}/` }); res.end(); return true; }
      path = path.slice(base.length);
    }
    const send = (code, body, type = 'application/json') => {
      res.writeHead(code, {
        'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
        'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'self'",
      });
      res.end(type === 'application/json' ? JSON.stringify(body) : body);
      return true;
    };
    try {
      // The page and its files hold no run data. Everything under /api needs the key.
      if (Object.hasOwn(FILES, path)) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, { error: 'Use GET' });
        const [file, type] = FILES[path];
        return send(200, readFileSync(new URL(file, import.meta.url), 'utf8'), type);
      }
      if (!path.startsWith('/api/')) return send(404, { error: 'Not found' });
      const given = req.headers['x-snowglobe-key'] ?? (path === '/api/live' ? url.searchParams.get('key') : null);
      if (!same(given, key)) return send(401, { error: 'Open Snowglobe with the full link, including its key' });

      if (req.method === 'GET') {
        if (path === '/api/live') {
          res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
          const push = s => res.write(`data: ${JSON.stringify(s)}\n\n`);
          push(manager.state());
          const off = manager.watch(push);
          const beat = setInterval(() => res.write(': still here\n\n'), 15_000);
          req.on('close', () => { off(); clearInterval(beat); });
          return true;
        }
        if (path === '/api/setup') return send(200, { scenarios: listScenarios(), teams: manager.teams() });
        if (path === '/api/groups') return send(200, manager.groups());
        if (path === '/api/replay') return send(200, manager.frames(url.searchParams.get('id') ?? ''));
        if (path === '/api/compare') return send(200, manager.compare(url.searchParams.get('before'), url.searchParams.get('after')));
      }
      if (req.method === 'POST') {
        const body = await readJson(req);
        if (path === '/api/start') return send(200, { id: manager.start(body).id });
        if (path === '/api/shake') return send(200, manager.shake(body.crisis));
        if (path === '/api/stop') { manager.stop(); return send(200, { ok: true }); }
      }
      return send(404, { error: 'Not found' });
    } catch (e) {
      return res.headersSent ? (res.end(), true) : send(400, { error: e.message });
    }
  };
}
