// The world engine. It is the only code that changes facts: agents submit
// decisions, and the engine checks and resolves them. No clock, no network and
// no unkeyed randomness, so the same decisions always give the same result.
import { roll } from './rng.js';
import { applyFixes } from './scenario.js';

const whole = n => Number.isInteger(n) && n > 0;
const roleOf = (w, id) => w.scenario.roles.find(r => r.id === id);
const canSee = (role, group, id) => role.sees?.[group] === '*' || (role.sees?.[group] ?? []).includes(id);
const nameOf = (w, id) => roleOf(w, id)?.name ?? id;

function log(w, type, text, { who = null, seenBy = [], data = {} } = {}) {
  const event = { id: `E${w.events.length + 1}`, tick: w.tick, type, who, seenBy, text, data };
  w.events.push(event);
  return event;
}

export function createWorld(scenario, { fixes = [], storm = scenario.storm ?? [], seed = scenario.seed ?? 1 } = {}) {
  const s = applyFixes({ ...scenario, storm }, fixes);
  return {
    scenario: s, seed, fixes: [...fixes], storm: structuredClone(storm),
    tick: 0, phase: 'ready', cash: s.cash ?? 0, commsDownUntil: 0,
    stock: Object.fromEntries(Object.entries(s.stock).map(([id, v]) => [id, v.qty])),
    stations: Object.fromEntries(Object.keys(s.stations ?? {}).map(id => [id, { up: true, backAt: null, used: 0 }])),
    suppliers: Object.fromEntries(Object.keys(s.suppliers ?? {}).map(id => [id, { downUntil: 0 }])),
    orders: s.orders.map(o => ({ ...o, onTime: 0, late: 0, closed: false })),
    roles: Object.fromEntries(s.roles.map(r => [r.id, { awayUntil: 0, points: 0, inbox: [], results: [] }])),
    incoming: [], making: [], outbox: [], queue: [],
    facts: [], knows: Object.fromEntries(s.roles.map(r => [r.id, {}])),
    events: [], decisions: [],
  };
}

function learn(w, roleId, factId, via) {
  if (w.knows[roleId][factId]) return;
  w.knows[roleId][factId] = { tick: w.tick, via };
}

const effects = {
  station_down(w, e) { w.stations[e.station].up = false; w.stations[e.station].backAt = null; },
  supplier_down(w, e) { w.suppliers[e.supplier].downUntil = e.ticks ? w.tick + e.ticks : Infinity; },
  stock_loss(w, e) { w.stock[e.item] -= Math.min(w.stock[e.item], e.qty ?? Math.ceil(w.stock[e.item] * e.fraction)); },
  role_absent(w, e) { w.roles[e.role].awayUntil = w.tick + e.ticks; },
  comms_down(w, e) { w.commsDownUntil = w.tick + e.ticks; },
  order_change(w, e) {
    const o = w.orders.find(x => x.id === e.order && !x.closed);
    if (!o) return;
    o.qty += e.addQty ?? 0;
    o.due = Math.max(w.tick, o.due + (e.moveDue ?? 0));
  },
  delay_incoming(w, e) { for (const d of w.incoming) if (d.supplier === e.supplier) d.at += e.ticks; },
};

export function beginTick(w) {
  if (w.phase !== 'ready') throw new Error(`Cannot begin a tick while "${w.phase}"`);
  w.tick += 1;
  w.phase = 'deciding';
  w.queue = [];
  const s = w.scenario;
  for (const st of Object.values(w.stations)) st.used = 0;
  for (const [id, r] of Object.entries(w.roles)) { r.points = roleOf(w, id).points; r.inbox = []; r.results = []; }

  for (const [id, st] of Object.entries(w.stations)) {
    if (st.backAt === w.tick) {
      st.up = true; st.backAt = null;
      log(w, 'repaired', `${s.stations[id].name} is running again`, { data: { station: id } });
    }
  }
  for (const m of w.making) {
    w.stock[m.item] += m.qty;
    log(w, 'made', `${m.qty} ${s.stock[m.item].name} finished`, { who: m.who, seenBy: [m.who], data: { item: m.item, qty: m.qty } });
  }
  w.making = [];
  for (const d of w.incoming.filter(x => x.at <= w.tick)) {
    w.stock[d.item] += d.qty;
    log(w, 'arrived', `${d.qty} ${s.stock[d.item].name} arrived from ${s.suppliers[d.supplier].name}`, { who: d.who, seenBy: [d.who], data: { item: d.item, qty: d.qty } });
  }
  w.incoming = w.incoming.filter(x => x.at > w.tick);

  for (const hit of w.storm.filter(x => x.at === w.tick)) strike(w, hit.crisis);

  for (const m of w.outbox) {
    w.roles[m.to].inbox.push({ from: m.from, text: m.text, about: m.about });
    if (m.about) learn(w, m.to, m.about, m.from);
  }
  w.outbox = [];
  return w;
}

function strike(w, crisisId) {
  const crisis = w.scenario.crises[crisisId];
  for (const e of crisis.effects) effects[e.type](w, e);
  const fact = { id: `F${w.facts.length + 1}`, crisis: crisisId, tick: w.tick, text: crisis.fact };
  w.facts.push(fact);
  const event = log(w, 'crisis', crisis.name, { seenBy: crisis.notices, data: { crisis: crisisId, fact: fact.id } });
  for (const r of crisis.notices) learn(w, r, fact.id, 'saw it');
  return event;
}

// A live "shake" from the audience or the Director. It is stored in the storm,
// so a replay of the run includes it.
export function shake(w, crisisId) {
  if (!w.scenario.crises?.[crisisId]) throw new Error(`Unknown crisis "${crisisId}"`);
  if (w.storm.some(x => x.crisis === crisisId)) throw new Error(`"${crisisId}" is already part of this run`);
  const at = w.tick + 1;
  if (at > w.scenario.ticks) throw new Error('The run is almost over, so there is no time left to shake it');
  w.storm.push({ at, crisis: crisisId });
  return { crisis: crisisId, at };
}

const refuse = reason => ({ ok: false, reason });

// Checks a decision against what this role may do and can know, then queues it.
export function submit(w, roleId, action) {
  const role = roleOf(w, roleId);
  if (!role) return refuse(`There is no role "${roleId}"`);
  if (w.phase !== 'deciding') return refuse('This turn is closed');
  const me = w.roles[roleId];
  const s = w.scenario;
  if (me.awayUntil > w.tick) return refuse('You are away and cannot act this turn');
  if (!role.can.includes(action?.type)) return refuse(`Your job does not allow "${action?.type}"`);
  if (me.points < 1) return refuse('You have no action points left this turn');
  let clean;
  if (action.type === 'message') {
    const text = String(action.text ?? '').trim().slice(0, 400);
    if (!roleOf(w, action.to) || action.to === roleId) return refuse('Pick another team member to message');
    if (!text) return refuse('The message is empty');
    if (action.about && !w.knows[roleId][action.about]) return refuse(`You do not know a fact called "${action.about}"`);
    clean = { type: 'message', to: action.to, text, about: action.about || null };
  } else if (action.type === 'order') {
    const sup = s.suppliers[action.supplier];
    if (!sup || !canSee(role, 'suppliers', action.supplier)) return refuse(`You have no supplier "${action.supplier}"`);
    if (!Object.hasOwn(sup.items, action.item)) return refuse(`${sup.name} does not sell "${action.item}"`);
    if (!whole(action.qty)) return refuse('Quantity must be a whole number above 0');
    clean = { type: 'order', supplier: action.supplier, item: action.item, qty: action.qty };
  } else if (action.type === 'make') {
    const recipe = s.recipes?.[action.recipe];
    if (!recipe || !canSee(role, 'stations', recipe.station)) return refuse(`You have no recipe "${action.recipe}"`);
    if (!whole(action.batches)) return refuse('Batches must be a whole number above 0');
    clean = { type: 'make', recipe: action.recipe, batches: action.batches };
  } else if (action.type === 'repair') {
    if (!s.stations?.[action.station] || !canSee(role, 'stations', action.station)) return refuse(`You have no station "${action.station}"`);
    clean = { type: 'repair', station: action.station };
  } else {
    if (!w.orders.some(o => o.id === action.order) || !canSee(role, 'orders', action.order)) return refuse(`You have no order "${action.order}"`);
    if (!whole(action.qty)) return refuse('Quantity must be a whole number above 0');
    clean = { type: 'ship', order: action.order, qty: action.qty };
  }
  me.points -= 1;
  w.queue.push({ role: roleId, action: clean });
  w.decisions.push({ tick: w.tick, role: roleId, action: clean });
  return { ok: true, pointsLeft: me.points };
}

function outcome(w, who, type, text, data) {
  const event = log(w, type, text, { who, seenBy: [who], data });
  w.roles[who].results.push({ event: event.id, text });
  return event;
}

const resolve = {
  message(w, who, a) {
    if (w.commsDownUntil > w.tick) return outcome(w, who, 'failed', `Message to ${nameOf(w, a.to)} did not go through`, { action: a, blocker: 'comms' });
    w.outbox.push({ from: who, to: a.to, text: a.text, about: a.about });
    return outcome(w, who, 'message', a.text, { to: a.to, about: a.about });
  },
  order(w, who, a) {
    const sup = w.scenario.suppliers[a.supplier];
    const item = w.scenario.stock[a.item].name;
    if (w.suppliers[a.supplier].downUntil > w.tick) return outcome(w, who, 'failed', `${sup.name} did not answer, so no ${item} was ordered`, { action: a, blocker: `supplier:${a.supplier}` });
    const { price, lead } = sup.items[a.item];
    const cost = price * a.qty;
    if (cost > w.cash) return outcome(w, who, 'failed', `Not enough money: ${a.qty} ${item} costs ${cost} and ${w.cash} is left`, { action: a, blocker: 'cash' });
    const slip = roll(w.seed, 'lead', w.tick, a.supplier, a.item) < (sup.slipChance ?? 0) ? 1 : 0;
    w.cash -= cost;
    w.incoming.push({ supplier: a.supplier, item: a.item, qty: a.qty, at: w.tick + lead + slip, who });
    return outcome(w, who, 'ordered', `Ordered ${a.qty} ${item} from ${sup.name} for ${cost}`, { ...a, cost, at: w.tick + lead + slip });
  },
  make(w, who, a) {
    const recipe = w.scenario.recipes[a.recipe];
    const station = w.scenario.stations[recipe.station];
    const live = w.stations[recipe.station];
    if (!live.up) return outcome(w, who, 'failed', `${station.name} is down, so no ${recipe.name} were made`, { action: a, item: recipe.output.item, blocker: `station:${recipe.station}` });
    const limits = [[a.batches, null], [station.capacity - live.used, `capacity:${recipe.station}`]];
    for (const [item, qty] of Object.entries(recipe.inputs)) limits.push([Math.floor(w.stock[item] / qty), `stock:${item}`]);
    const [done, blocker] = limits.reduce((low, x) => (x[0] < low[0] ? x : low));
    if (done < 1) {
      const why = blocker.startsWith('stock:') ? `there is not enough ${w.scenario.stock[blocker.slice(6)].name}` : `${station.name} is already full`;
      return outcome(w, who, 'failed', `No ${recipe.name} were made because ${why}`, { action: a, item: recipe.output.item, blocker });
    }
    for (const [item, qty] of Object.entries(recipe.inputs)) w.stock[item] -= qty * done;
    live.used += done;
    w.making.push({ item: recipe.output.item, qty: recipe.output.qty * done, who });
    const short = done < a.batches ? ` (${a.batches} were planned)` : '';
    return outcome(w, who, 'making', `Started ${done} ${recipe.name}${short}`, { recipe: a.recipe, item: recipe.output.item, done, asked: a.batches, blocker });
  },
  repair(w, who, a) {
    const station = w.scenario.stations[a.station];
    const live = w.stations[a.station];
    if (live.up || live.backAt) return outcome(w, who, 'failed', `${station.name} does not need a repair right now`, { action: a, blocker: 'not_needed' });
    if (station.part && w.stock[station.part] < 1) return outcome(w, who, 'failed', `${station.name} needs a ${w.scenario.stock[station.part].name} and there is none in stock`, { action: a, blocker: `stock:${station.part}` });
    if (station.part) w.stock[station.part] -= 1;
    live.backAt = w.tick + (station.repairTicks ?? 1);
    return outcome(w, who, 'repairing', `Repair of ${station.name} started`, { station: a.station, backAt: live.backAt });
  },
  ship(w, who, a) {
    const o = w.orders.find(x => x.id === a.order);
    const left = o.qty - o.onTime - o.late;
    const done = Math.min(a.qty, left, w.stock[o.item]);
    if (left < 1) return outcome(w, who, 'failed', `${o.name} was already complete`, { action: a, blocker: 'not_needed' });
    if (done < 1) return outcome(w, who, 'failed', `Nothing shipped for ${o.name}: no ${w.scenario.stock[o.item].name} in stock`, { action: a, order: o.id, item: o.item, blocker: `stock:${o.item}` });
    w.stock[o.item] -= done;
    if (w.tick <= o.due) o.onTime += done; else o.late += done;
    return outcome(w, who, 'shipped', `Shipped ${done} for ${o.name}${w.tick > o.due ? ' (late)' : ''}`, { order: o.id, item: o.item, qty: done, late: w.tick > o.due });
  },
};

export function endTick(w) {
  if (w.phase !== 'deciding') throw new Error(`Cannot end a tick while "${w.phase}"`);
  // Everyone acts at once. Resolving in role order, not arrival order, means a
  // slow model reply cannot change the outcome.
  const rank = Object.fromEntries(w.scenario.roles.map((r, i) => [r.id, i]));
  const queue = w.queue.map((x, i) => ({ ...x, i })).sort((a, b) => rank[a.role] - rank[b.role] || a.i - b.i);
  for (const { role, action } of queue) resolve[action.type](w, role, action);
  w.queue = [];
  for (const o of w.orders) {
    if (o.closed || w.tick < o.due) continue;
    o.closed = true;
    const ok = o.onTime >= o.qty;
    log(w, ok ? 'order_met' : 'order_missed', ok ? `${o.name} went out in full and on time` : `${o.name} missed its deadline: ${o.onTime} of ${o.qty} shipped`, { data: { order: o.id, onTime: o.onTime, qty: o.qty } });
  }
  w.phase = w.tick >= w.scenario.ticks ? 'finished' : 'ready';
  return w;
}

const pick = (w, role, group, shape) => Object.fromEntries(
  Object.keys(w.scenario[group] ?? {}).filter(id => canSee(role, group, id)).map(id => [id, shape(id, w.scenario[group][id])]));

// What one role can know right now. Everything an agent is told comes from here.
export function view(w, roleId) {
  const role = roleOf(w, roleId);
  const me = w.roles[roleId];
  const lastResults = w.events.filter(e => e.who === roleId && e.tick === w.tick - 1 && e.type !== 'message').map(e => e.text);
  const v = {
    tick: w.tick, lastTick: w.scenario.ticks, unit: w.scenario.unit ?? 'hour',
    you: { id: role.id, name: role.name, title: role.title, points: me.points, away: me.awayUntil > w.tick },
    team: w.scenario.roles.filter(r => r.id !== roleId).map(r => ({ id: r.id, name: r.name, title: r.title })),
    can: role.can,
    facts: Object.entries(w.knows[roleId]).map(([id, k]) => ({ id, text: w.facts.find(f => f.id === id).text, learnedAt: k.tick, via: k.via === 'saw it' ? k.via : nameOf(w, k.via) })),
    inbox: me.inbox.map(m => ({ ...m, from: m.from })),
    lastResults,
    stock: pick(w, role, 'stock', (id, x) => ({ name: x.name, qty: w.stock[id] })),
    stations: pick(w, role, 'stations', (id, x) => ({ name: x.name, up: w.stations[id].up, backAt: w.stations[id].backAt, perTurn: x.capacity, part: x.part ?? null, repairTakes: x.repairTicks ?? 1 })),
    suppliers: pick(w, role, 'suppliers', (id, x) => ({ name: x.name, items: x.items })),
    orders: w.orders.filter(o => canSee(role, 'orders', o.id)).map(o => ({ id: o.id, name: o.name, item: o.item, qty: o.qty, due: o.due, weight: o.weight, shipped: o.onTime + o.late })),
  };
  if (role.can.includes('make')) v.recipes = Object.fromEntries(Object.entries(w.scenario.recipes ?? {}).filter(([, r]) => canSee(role, 'stations', r.station)));
  if (role.can.includes('order')) v.incoming = w.incoming.filter(d => canSee(role, 'suppliers', d.supplier)).map(d => ({ item: d.item, qty: d.qty, at: d.at }));
  if (role.sees.cash) v.cash = w.cash;
  return v;
}

// Re-runs recorded decisions through a fresh world, with no model involved.
export function replay(scenario, options, decisions, onTick = () => {}) {
  const w = createWorld(scenario, options);
  while (w.phase !== 'finished') {
    beginTick(w);
    for (const d of decisions.filter(x => x.tick === w.tick)) {
      const r = submit(w, d.role, d.action);
      if (!r.ok) throw new Error(`Replay differs at tick ${d.tick} for ${d.role}: ${r.reason}`);
    }
    endTick(w);
    onTick(w);
  }
  return w;
}
