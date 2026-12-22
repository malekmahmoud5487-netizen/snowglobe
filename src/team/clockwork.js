// A scripted team. It decides only from the same limited view an agent gets, so
// it is an honest baseline, and it lets anyone try Snowglobe without a model.
// It plays by simple habits: pass on news, buy what is reported low, make what
// is due next, ship what is ready. It does not plan ahead or bargain.

export function clockwork(view, memory) {
  const out = [];
  const spend = action => { if (out.length < view.you.points) out.push(action); };
  memory.told ??= {};
  memory.wanted ??= {};
  if (view.you.away) return out;

  const teamIds = view.team.map(t => t.id);
  const passOn = (fact, to) => {
    const key = `${fact.id}>${to}`;
    if (memory.told[key]) return;
    memory.told[key] = true;
    spend({ type: 'message', to, text: fact.text, about: fact.id });
  };

  // Requests travel as "need:<item>:<qty>" so that buyers can act on them.
  for (const m of view.inbox) {
    for (const [, item, qty] of m.text.matchAll(/need:([a-z_]+):(\d+)/g)) memory.wanted[item] = Number(qty);
  }

  if (view.can.includes('repair')) {
    for (const [id, st] of Object.entries(view.stations)) {
      if (st.up || st.backAt) continue;
      if (st.part && memory.buyer && !memory.told[`part:${id}`]) {
        memory.told[`part:${id}`] = true;
        spend({ type: 'message', to: memory.buyer, text: `${st.name} is down. need:${st.part}:1` });
      }
      spend({ type: 'repair', station: id });
    }
  }

  if (view.can.includes('order')) {
    for (const [item, qty] of Object.entries(memory.wanted)) {
      const sellers = Object.entries(view.suppliers).filter(([, s]) => s.items[item]);
      if (!sellers.length) continue;
      sellers.sort((a, b) => a[1].items[item].lead - b[1].items[item].lead || a[1].items[item].price - b[1].items[item].price);
      const refused = view.lastResults.some(t => t.includes('did not answer') || t.includes('Not enough money'));
      const pickAt = refused && sellers.length > 1 ? 1 : 0;
      if (view.incoming.some(d => d.item === item)) { delete memory.wanted[item]; continue; }
      const afford = Math.min(qty, Math.floor(view.cash / sellers[pickAt][1].items[item].price));
      if (afford > 0) spend({ type: 'order', supplier: sellers[pickAt][0], item, qty: afford });
    }
  }

  // Stores: report anything at or below the watch level, once per item.
  if (Object.keys(view.stock).length && !view.can.includes('make') && !view.can.includes('ship') && !view.can.includes('order')) {
    const low = Object.entries(view.stock).filter(([id, s]) => s.qty <= (memory.watch?.[id] ?? -1) && !memory.told[`low:${id}`]);
    if (low.length && memory.buyer) {
      for (const [id] of low) memory.told[`low:${id}`] = true;
      spend({ type: 'message', to: memory.buyer, text: low.map(([id]) => `need:${id}:${memory.restock[id]}`).join(' ') });
    }
  }

  for (const f of view.facts) for (const to of teamIds) if (out.length < view.you.points - (view.can.includes('make') ? 2 : 0)) passOn(f, to);

  if (view.can.includes('make')) {
    memory.asked ??= {};
    const open = [...view.orders].filter(o => o.shipped < o.qty).sort((a, b) => a.due - b.due);
    const finished = Object.fromEntries(Object.entries(view.stock).map(([id, s]) => [id, s.qty]));
    const room = Object.fromEntries(Object.entries(view.stations).map(([id, s]) => [id, s.up ? s.perTurn : 0]));
    const plan = {};
    const byOutput = Object.fromEntries(Object.entries(view.recipes).map(([id, r]) => [r.output.item, { id, ...r }]));
    for (const o of open) {
      const pack = byOutput[o.item];
      let need = o.qty - o.shipped;
      const ready = Math.min(need, finished[o.item] ?? 0);
      finished[o.item] -= ready; need -= ready;
      const raw = Object.keys(pack.inputs).find(i => byOutput[i]);
      const packNow = Math.min(need, finished[raw] ?? 0, room[pack.station]);
      if (packNow > 0) { plan[pack.id] = (plan[pack.id] ?? 0) + packNow; room[pack.station] -= packNow; }
      finished[raw] -= Math.min(need, finished[raw] ?? 0) ; need -= packNow;
      const build = byOutput[raw];
      const buildNow = Math.min(need, room[build.station]);
      if (buildNow > 0) { plan[build.id] = (plan[build.id] ?? 0) + buildNow; room[build.station] -= buildNow; }
    }
    for (const [recipe, batches] of Object.entries(plan)) spend({ type: 'make', recipe, batches });
  }

  if (view.can.includes('ship')) {
    const left = Object.fromEntries(Object.entries(view.stock).map(([id, s]) => [id, s.qty]));
    for (const o of [...view.orders].filter(x => x.shipped < x.qty).sort((a, b) => a.due - b.due)) {
      const qty = Math.min(o.qty - o.shipped, left[o.item] ?? 0);
      if (qty > 0) { left[o.item] -= qty; spend({ type: 'ship', order: o.id, qty }); }
    }
  }
  return out;
}

// Gives the stores role its reorder sheet: what the known orders will use up.
export function clockworkMemory(scenario) {
  const use = {};
  const byOutput = Object.fromEntries(Object.values(scenario.recipes).map(r => [r.output.item, r]));
  const add = (item, qty) => {
    use[item] = (use[item] ?? 0) + qty;
    const r = byOutput[item];
    if (r) for (const [i, n] of Object.entries(r.inputs)) add(i, n * Math.ceil(qty / r.output.qty));
  };
  for (const o of scenario.orders) add(o.item, o.qty);
  const restock = {};
  const watch = {};
  for (const [id, s] of Object.entries(scenario.stock)) {
    if (byOutput[id]) continue;
    const spare = Object.values(scenario.stations).some(st => st.part === id);
    restock[id] = spare ? 1 : Math.max(4, (use[id] ?? 0) - s.qty + 6);
    watch[id] = spare ? -1 : (use[id] ?? 0) > s.qty ? s.qty : Math.floor(s.qty / 3);
  }
  const buyer = scenario.roles.find(r => r.can.includes('order'))?.id;
  return Object.fromEntries(scenario.roles.map(r => [r.id, { restock, watch, buyer }]));
}
