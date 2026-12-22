// The live screen. Text written by agents is only ever set as textContent.
const $ = id => document.getElementById(id);
const key = new URLSearchParams(location.hash.slice(1)).get('key') ?? sessionStorage.getItem('snowglobe-key') ?? '';
if (key) sessionStorage.setItem('snowglobe-key', key);
history.replaceState(null, '', location.pathname);
const here = location.pathname.replace(/\/$/, '');
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const SVG = 'http://www.w3.org/2000/svg';

let setup = null;
let live = null;
let replaying = null;
let shown = { run: null, events: 0 };
let places = {};

function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  Object.assign(n, props);
  n.append(...kids);
  return n;
}
function svg(tag, attrs = {}, text) {
  const n = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text !== undefined) n.textContent = text;
  return n;
}
async function api(path, body) {
  const r = await fetch(`${here}/api/${path}`, { method: body ? 'POST' : 'GET', headers: { 'x-snowglobe-key': key, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error);
  return data;
}
let errorTimer;
function fail(e) {
  $('error').textContent = e.message; $('error').hidden = false;
  clearTimeout(errorTimer); errorTimer = setTimeout(() => { $('error').hidden = true; }, 7000);
}
const guard = fn => async ev => { ev?.preventDefault?.(); try { await fn(ev); } catch (e) { fail(e); } };

// ---- the globe ----
function drawGlobe(s) {
  const g = $('globe');
  g.replaceChildren();
  const defs = svg('defs');
  const sky = svg('radialGradient', { id: 'sky', cx: '50%', cy: '35%', r: '70%' });
  sky.append(svg('stop', { offset: '0', 'stop-color': '#35557c' }), svg('stop', { offset: '1', 'stop-color': '#132238' }));
  const clip = svg('clipPath', { id: 'glass' });
  clip.append(svg('circle', { cx: 320, cy: 290, r: 268 }));
  defs.append(sky, clip);
  g.append(defs, svg('path', { d: 'M150 520 L490 520 L530 618 L110 618 Z', fill: '#7a4a2c' }), svg('rect', { x: 96, y: 606, width: 448, height: 24, rx: 8, fill: '#5d361f' }));
  g.append(svg('text', { x: 320, y: 584, 'text-anchor': 'middle', fill: '#ffe2ae', 'font-size': 21, 'font-family': 'Georgia, serif' }, s.scenario.title));
  const inside = svg('g', { 'clip-path': 'url(#glass)' });
  inside.append(svg('circle', { cx: 320, cy: 290, r: 268, fill: 'url(#sky)' }));
  inside.append(svg('path', { d: 'M30 400 Q170 320 320 380 T620 370 V600 H30 Z', fill: '#cfdeec' }), svg('path', { d: 'M30 470 Q200 400 360 455 T620 440 V600 H30 Z', fill: '#f3f8fc' }));
  g.append(inside, svg('g', { id: 'links' }));
  places = {};
  s.roles.forEach((r, i) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / s.roles.length;
    const x = 320 + Math.cos(a) * 176;
    const y = 292 + Math.sin(a) * 158;
    places[r.id] = { x, y };
    const n = svg('g', { id: `role-${r.id}`, transform: `translate(${x} ${y})` });
    n.append(
      svg('ellipse', { cx: 0, cy: 34, rx: 46, ry: 9, fill: '#0b1522', opacity: .35 }),
      svg('path', { d: 'M-38 32 V-8 L0 -40 L38 -8 V32 Z', fill: '#8c3b2e' }),
      svg('path', { d: 'M-46 -4 L0 -46 L46 -4 L38 2 L0 -33 L-38 2 Z', fill: '#f7fbff' }),
      svg('rect', { class: 'window', x: -20, y: -8, width: 40, height: 32, rx: 4, fill: '#ffc861' }),
      svg('text', { x: 0, y: 16, 'text-anchor': 'middle', 'font-size': 22 }, r.emoji),
      svg('rect', { x: -58, y: 40, width: 116, height: 38, rx: 6, fill: '#101b2b' }),
      svg('text', { x: 0, y: 56, 'text-anchor': 'middle', 'font-size': 15, 'font-weight': 600, fill: '#eef3f8' }, r.name),
      svg('text', { class: 'state', x: 0, y: 72, 'text-anchor': 'middle', 'font-size': 12, fill: '#a5b5c7' }, r.title),
    );
    g.append(n);
  });
  g.append(svg('circle', { cx: 320, cy: 290, r: 268, fill: 'none', stroke: '#b9dcf5', 'stroke-width': 6, opacity: .65 }), svg('path', { d: 'M120 200 Q165 90 275 58', fill: 'none', stroke: '#fff', 'stroke-width': 9, 'stroke-linecap': 'round', opacity: .4 }));
}
function lightRoles(s) {
  const crisisOf = Object.fromEntries(s.facts.map(f => [f.id, f]));
  for (const r of s.roles) {
    const n = $(`role-${r.id}`);
    if (!n) continue;
    n.querySelector('.window').setAttribute('fill', r.away ? '#33475f' : r.thinking ? '#fff1c9' : '#ffc861');
    const known = r.knows.filter(id => crisisOf[id]).length;
    n.querySelector('.state').textContent = r.away ? 'away' : r.thinking ? 'deciding…' : s.facts.length ? `knows ${known} of ${s.facts.length}` : r.title;
  }
}
function flyMessage(from, to, lost) {
  const a = places[from]; const b = places[to];
  if (!a || !b) return;
  const path = svg('path', { d: `M${a.x} ${a.y} Q320 292 ${b.x} ${b.y}`, fill: 'none', stroke: lost ? '#ff8a75' : '#8fd3ff', 'stroke-width': 3, 'stroke-dasharray': lost ? '4 8' : 'none', opacity: .85 });
  $('links').append(path);
  if (!calm) {
    const dot = svg('circle', { r: 7, fill: lost ? '#ff8a75' : '#fff' });
    const move = svg('animateMotion', { dur: '1.1s', path: path.getAttribute('d'), fill: 'freeze', begin: 'indefinite' });
    dot.append(move); $('links').append(dot); move.beginElement();
    setTimeout(() => dot.remove(), 1300);
  }
  setTimeout(() => path.remove(), 2600);
}

// ---- snow ----
const flakes = Array.from({ length: 150 }, () => ({ x: Math.random() * 640, y: Math.random() * 560, r: 1 + Math.random() * 2.6, v: .25 + Math.random() * .6, k: 0, p: Math.random() * 6 }));
function drawSnow() {
  const c = $('snow').getContext('2d');
  c.clearRect(0, 0, 640, 640);
  c.save(); c.beginPath(); c.arc(320, 290, 264, 0, 7); c.clip(); c.fillStyle = 'rgba(255,255,255,.85)';
  for (const f of flakes) {
    f.p += .02; f.y += f.v + f.k * Math.sin(f.p * 9) * 3; f.x += Math.sin(f.p) * .4 + f.k * Math.cos(f.p * 11) * 7; f.k *= .985;
    if (f.y > 560) { f.y = 20; f.x = Math.random() * 640; }
    f.x = (f.x + 640) % 640; if (f.y < 10) f.y = 10;
    c.beginPath(); c.arc(f.x, f.y, f.r, 0, 7); c.fill();
  }
  c.restore();
  if (!calm) requestAnimationFrame(drawSnow);
}
function shakeGlobe(text) {
  $('stage').classList.remove('shaking'); void $('stage').offsetWidth; $('stage').classList.add('shaking');
  for (const f of flakes) f.k = 1;
  $('banner').textContent = text; $('banner').classList.add('on');
  setTimeout(() => $('banner').classList.remove('on'), 4500);
}

// ---- panels ----
const nameOf = (s, id) => s.roles.find(r => r.id === id)?.name ?? id;
function line(s, e) {
  const who = e.who ? `${nameOf(s, e.who)}: ` : '';
  const to = e.type === 'message' ? ` → ${nameOf(s, e.data.to)}` : '';
  const li = el('li', { className: e.type, id: `ev-${e.id}` });
  li.append(el('span', { className: 'id', textContent: `${e.id} · ${s.scenario.unit} ${e.tick}` }), `${e.type === 'message' ? `${nameOf(s, e.who)}${to}: ` : who}${e.text}`);
  return li;
}
function render(s, animate) {
  if (!s) return;
  if (shown.run !== s.id) { drawGlobe(s); $('log').replaceChildren(); shown = { run: s.id, events: 0 }; }
  if (s.events.length < shown.events) { $('log').replaceChildren(); shown.events = 0; }
  $('title').textContent = `${s.scenario.title}. ${s.scenario.tagline}${s.fixes.length ? ` Changed: ${s.fixes.map(f => f.name).join(', ')}.` : ''}`;
  const unit = s.scenario.unit[0].toUpperCase() + s.scenario.unit.slice(1);
  $('clock').textContent = s.status === 'failed' ? 'Run failed' : `${unit} ${s.tick} of ${s.scenario.ticks}${{ reporting: ', writing the report', finished: ', finished', stopped: ', stopped', replay: ', replay' }[s.status] ?? ''}`;
  $('score').textContent = s.tick ? `${s.score.score} / 100` : '';
  if (s.error) fail(new Error(s.error));
  lightRoles(s);
  $('orders').replaceChildren(...s.orders.map(o => {
    const done = o.onTime + o.late;
    const state = o.closed ? (o.onTime >= o.qty ? ['met', 'on time'] : done >= o.qty ? ['late-done', 'late'] : ['missed', 'missed']) : ['', `due ${s.scenario.unit} ${o.due}`];
    const bar = el('div', { className: 'bar' });
    const a = el('i'); a.style.width = `${(o.onTime / o.qty) * 100}%`;
    const b = el('i', { className: 'late' }); b.style.width = `${(o.late / o.qty) * 100}%`;
    bar.append(a, b);
    return el('li', {}, el('div', { className: 'row' }, el('span', { textContent: `${o.name}, ${done} of ${o.qty} ${o.item}` }), el('span', { className: state[0], textContent: state[1] })), bar);
  }));
  const fresh = s.events.slice(shown.events);
  const stick = $('log').scrollHeight - $('log').scrollTop - $('log').clientHeight < 60;
  for (const e of fresh) {
    $('log').append(line(s, e));
    if (!animate) continue;
    if (e.type === 'crisis') shakeGlobe(e.text);
    if (e.type === 'message') flyMessage(e.who, e.data.to, false);
    if (e.type === 'failed' && e.data.action?.type === 'message') flyMessage(e.who, e.data.action.to, true);
  }
  shown.events = s.events.length;
  if (stick) $('log').scrollTop = $('log').scrollHeight;
}
function controls(s) {
  const running = s && ['waiting', 'running', 'reporting'].includes(s.status);
  $('start').hidden = running; $('stop').hidden = !(s?.status === 'running');
  for (const id of ['scenario', 'team', 'fix']) $(id).disabled = running;
  $('shakes').hidden = s?.status !== 'running';
  if (s) $('crises').replaceChildren(...s.crises.map(c => el('button', { type: 'button', textContent: c.name, disabled: c.used, onclick: guard(() => api('shake', { crisis: c.id })) })));
}
function showAfter(s, report) {
  $('after').hidden = false;
  $('report').hidden = !report;
  if (report) {
    $('headline').textContent = report.headline;
    $('findings').replaceChildren(...report.findings.map(f => el('li', {}, el('div', { textContent: f.claim }), ...f.evidence.map(id => el('button', { type: 'button', className: 'cite', textContent: id, onclick: () => { const t = $(`ev-${id}`); t?.scrollIntoView({ block: 'center' }); } })))));
    const fix = setup.scenarios.find(x => x.id === s.scenario.id)?.fixes.find(f => f.id === report.tryNext);
    $('next').textContent = fix ? `Try next: ${fix.name}. ${report.why ?? ''}` : '';
    $('dropped').textContent = report.dropped.length ? `Claims removed: ${report.dropped.length}. They were left out because their evidence did not check out.` : '';
  }
  const table = el('table');
  table.append(el('tr', {}, el('th', { textContent: 'Crisis' }), ...s.roles.map(r => el('th', { textContent: r.name }))));
  for (const f of s.score.spread) {
    table.append(el('tr', {}, el('td', { textContent: s.crises.find(c => c.id === f.crisis).name }), ...s.roles.map(r => {
      const hit = f.reached.find(x => x.role === r.id);
      return el('td', { className: hit ? '' : 'missed', textContent: hit ? (hit.delay ? `+${hit.delay}` : 'saw it') : 'never' });
    })));
  }
  $('spread').replaceChildren(s.facts.length ? table : el('p', { className: 'muted', textContent: 'No crisis struck in this run.' }));
}
const label = g => {
  const sc = setup.scenarios.find(x => x.id === g.scenario);
  const fix = g.fixes.map(f => sc?.fixes.find(x => x.id === f)?.name ?? f).join(', ') || 'no change';
  return `${sc?.title ?? g.scenario}, ${{ openclaw: 'OpenClaw agents', clockwork: 'scripted team' }[g.team] ?? g.team}, ${fix}, ${g.storm.length ? g.storm.map(x => `${sc?.crises.find(c => c.id === x.crisis)?.name ?? x.crisis} at ${x.at}`).join(' + ') : 'calm'}, ${g.runs.length} ${g.runs.length === 1 ? 'run' : 'runs'}`;
};
function savedButton(r, props) { const b = el('button', { type: 'button', ...props }); b.dataset.id = r.id; return b; }
async function refreshSaved() {
  const groups = await api('groups');
  for (const id of ['before', 'afterGroup']) {
    const old = $(id).value;
    $(id).replaceChildren(...groups.map(g => el('option', { value: g.key, textContent: label(g) })));
    if (groups.some(g => g.key === old)) $(id).value = old;
  }
  $('saved').replaceChildren(...groups.flatMap(g => g.runs.map(r => el('li', {}, savedButton(r, { textContent: `${r.score} / 100, ${label({ ...g, runs: [r] })}`, onclick: guard(() => openReplay(r.id)) })))));
  if (groups.length) $('after').hidden = false;
}
async function openReplay(id) {
  replaying = await api(`replay?id=${encodeURIComponent(id)}`);
  $('slider').hidden = false; $('frame').max = replaying.frames.length; $('frame').value = replaying.frames.length;
  shown = { run: null, events: 0 };
  showFrame(false);
}
function showFrame(animate) {
  const s = replaying.frames[$('frame').value - 1];
  render(s, animate); showAfter(replaying.frames.at(-1), replaying.report);
}

function fillFixes() {
  const s = setup.scenarios.find(x => x.id === $('scenario').value);
  $('fix').replaceChildren(el('option', { value: '', textContent: 'Nothing, run it as it is' }), ...s.fixes.map(f => el('option', { value: f.id, textContent: f.name })));
}

async function main() {
  if (!key) throw new Error('Open Snowglobe with the full link, including its key');
  setup = await api('setup');
  $('scenario').replaceChildren(...setup.scenarios.map(s => el('option', { value: s.id, textContent: s.title })));
  if (setup.scenarios.some(s => s.id === 'north-pole')) $('scenario').value = 'north-pole';
  $('team').replaceChildren(...setup.teams.map(t => el('option', { value: t, textContent: { openclaw: 'OpenClaw agents', clockwork: 'Scripted team (no AI)' }[t] ?? t })));
  fillFixes();
  $('scenario').onchange = fillFixes;
  $('setup').onsubmit = guard(async () => {
    replaying = null; $('slider').hidden = true; $('after').hidden = true;
    await api('start', { scenario: $('scenario').value, team: $('team').value, fixes: $('fix').value ? [$('fix').value] : [] });
  });
  $('stop').onclick = guard(() => api('stop', {}));
  $('frame').oninput = () => showFrame(true);
  $('live').onclick = () => { replaying = null; $('slider').hidden = true; shown = { run: null, events: 0 }; render(live, false); };
  $('compare').onsubmit = guard(async () => {
    const r = await api(`compare?before=${encodeURIComponent($('before').value)}&after=${encodeURIComponent($('afterGroup').value)}`);
    const say = { better: 'Better: every run after the change beat every run before it.', worse: 'Worse: every run after the change scored below every run before it.', unclear: 'Unclear: the two ranges overlap.', 'too few runs': 'Too few runs to judge. Do at least 3 of each.' }[r.verdict];
    const row = (n, x) => el('tr', {}, el('td', { textContent: n }), el('td', { textContent: x.runs }), el('td', { textContent: x.mean }), el('td', { textContent: `${x.low} to ${x.high}` }));
    const t = el('table');
    t.append(el('tr', {}, ...['', 'Runs', 'Average', 'Range'].map(h => el('th', { textContent: h }))), row('Before', r.before), row('After', r.after));
    $('verdict').replaceChildren(el('p', { textContent: say }), t);
  });
  let wasRunning = false;
  const source = new EventSource(`${here}/api/live?key=${encodeURIComponent(key)}`);
  source.onmessage = async ev => {
    live = JSON.parse(ev.data);
    controls(live);
    if (!live || replaying) return;
    render(live, true);
    const over = ['finished', 'stopped', 'failed'].includes(live.status);
    if (over && wasRunning) {
      await refreshSaved();
      const saved = live.status === 'finished' ? await api(`replay?id=${encodeURIComponent(live.id)}`) : null;
      showAfter(live, saved?.report);
    }
    wasRunning = !over;
  };
  await refreshSaved();
}
drawSnow();
main().catch(fail);
