// Scenario validation and fixes. A scenario is plain JSON (see scenarios/).
export const ACTIONS = ['message', 'order', 'make', 'repair', 'ship'];
export const EFFECTS = ['station_down', 'supplier_down', 'stock_loss', 'role_absent', 'comms_down', 'order_change', 'delay_incoming'];
export const PATCHES = ['add_supplier', 'add_stock', 'grant', 'see', 'notice'];

const clone = value => structuredClone(value);

export function validateScenario(s) {
  const errors = [];
  const need = (ok, text) => { if (!ok) errors.push(text); };
  const has = (group, id) => Object.hasOwn(s[group] ?? {}, id);
  const roles = new Set((s.roles ?? []).map(r => r.id));
  const orders = new Set((s.orders ?? []).map(o => o.id));

  need(typeof s.id === 'string' && /^[a-z0-9-]+$/.test(s.id), 'id must use lowercase letters, digits and hyphens');
  need(typeof s.title === 'string', 'title is required');
  need(Number.isInteger(s.ticks) && s.ticks >= 3 && s.ticks <= 48, 'ticks must be a whole number from 3 to 48');
  need(roles.size >= 2, 'at least two roles are required');
  need(roles.size === (s.roles ?? []).length, 'role ids must be unique');
  need(orders.size >= 1, 'at least one order is required');
  need(orders.size === (s.orders ?? []).length, 'order ids must be unique');

  for (const r of s.roles ?? []) {
    need(/^[a-z][a-z0-9_]*$/.test(r.id ?? ''), `role "${r.id}" needs a simple lowercase id`);
    need(Number.isInteger(r.points) && r.points > 0, `role "${r.id}" needs points above 0`);
    for (const a of r.can ?? []) need(ACTIONS.includes(a), `role "${r.id}" has unknown action "${a}"`);
    for (const [group, ids] of Object.entries(r.sees ?? {})) {
      if (group === 'cash') continue;
      need(['stock', 'stations', 'suppliers', 'orders'].includes(group), `role "${r.id}" sees unknown group "${group}"`);
      if (ids === '*') continue;
      for (const id of ids) need(group === 'orders' ? orders.has(id) : has(group, id), `role "${r.id}" sees unknown ${group} "${id}"`);
    }
  }
  for (const [id, r] of Object.entries(s.recipes ?? {})) {
    need(has('stations', r.station), `recipe "${id}" uses unknown station "${r.station}"`);
    need(has('stock', r.output?.item), `recipe "${id}" makes unknown item "${r.output?.item}"`);
    for (const item of Object.keys(r.inputs ?? {})) need(has('stock', item), `recipe "${id}" needs unknown item "${item}"`);
  }
  for (const [id, st] of Object.entries(s.stations ?? {})) {
    need(!st.part || has('stock', st.part), `station "${id}" needs unknown part "${st.part}"`);
  }
  for (const [id, sup] of Object.entries(s.suppliers ?? {})) {
    for (const item of Object.keys(sup.items ?? {})) need(has('stock', item), `supplier "${id}" sells unknown item "${item}"`);
  }
  for (const o of s.orders ?? []) {
    need(has('stock', o.item), `order "${o.id}" wants unknown item "${o.item}"`);
    need(o.due >= 1 && o.due <= s.ticks, `order "${o.id}" is due outside the run`);
  }
  for (const [id, c] of Object.entries(s.crises ?? {})) {
    need((c.notices ?? []).length > 0, `crisis "${id}" must be noticed by at least one role`);
    for (const r of c.notices ?? []) need(roles.has(r), `crisis "${id}" is noticed by unknown role "${r}"`);
    for (const e of c.effects ?? []) {
      need(EFFECTS.includes(e.type), `crisis "${id}" has unknown effect "${e.type}"`);
      if (e.station) need(has('stations', e.station), `crisis "${id}" hits unknown station "${e.station}"`);
      if (e.supplier) need(has('suppliers', e.supplier), `crisis "${id}" hits unknown supplier "${e.supplier}"`);
      if (e.item) need(has('stock', e.item), `crisis "${id}" hits unknown item "${e.item}"`);
      if (e.role) need(roles.has(e.role), `crisis "${id}" hits unknown role "${e.role}"`);
      if (e.order) need(orders.has(e.order), `crisis "${id}" hits unknown order "${e.order}"`);
    }
  }
  for (const hit of s.storm ?? []) {
    need(has('crises', hit.crisis), `storm uses unknown crisis "${hit.crisis}"`);
    need(hit.at >= 1 && hit.at <= s.ticks, `storm crisis "${hit.crisis}" lands outside the run`);
  }
  for (const [id, f] of Object.entries(s.fixes ?? {})) {
    for (const p of f.patch ?? []) need(PATCHES.includes(p.op), `fix "${id}" has unknown patch "${p.op}"`);
  }
  if (errors.length) throw new Error(`Scenario "${s.id}" is not valid:\n- ${errors.join('\n- ')}`);
  return s;
}

const union = (a, b) => (a === '*' || b === '*' ? '*' : [...new Set([...(a ?? []), ...(b ?? [])])]);

export function applyFixes(scenario, fixIds = []) {
  const s = clone(scenario);
  for (const id of fixIds) {
    const fix = s.fixes?.[id];
    if (!fix) throw new Error(`Unknown fix "${id}"`);
    for (const p of fix.patch) {
      const role = p.role && s.roles.find(r => r.id === p.role);
      if (p.role && !role) throw new Error(`Fix "${id}" names unknown role "${p.role}"`);
      if (p.op === 'add_supplier') s.suppliers[p.id] = clone(p.supplier);
      if (p.op === 'add_stock') s.stock[p.item].qty += p.qty;
      if (p.op === 'grant') role.can = union(role.can, p.can);
      if (p.op === 'see') for (const [group, ids] of Object.entries(p.sees)) role.sees[group] = group === 'cash' ? ids : union(role.sees[group], ids);
      if (p.op === 'notice') s.crises[p.crisis].notices = union(s.crises[p.crisis].notices, [p.role]);
    }
  }
  return validateScenario(s);
}
