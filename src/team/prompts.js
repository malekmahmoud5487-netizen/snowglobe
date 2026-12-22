// What agents are told. Role text comes from the scenario; the turn notes come
// from the engine's view of that role and nothing else.
const list = (title, rows) => (rows.length ? [`${title}:`, ...rows.map(r => `- ${r}`)] : []);

export function rolePrompt(scenario, role) {
  const unit = scenario.unit ?? 'hour';
  return [
    `You are ${role.name}, ${role.title} at ${scenario.title}. ${role.brief}`,
    `This is a rehearsal that lasts ${scenario.ticks} turns, and one turn is one ${unit}. The team succeeds by shipping every order in full by its deadline. Orders with a higher weight matter more, and late goods count half.`,
    `Everyone acts at the same time. You see the result of your actions next turn, and teammates read your messages next turn. They cannot see your notes, so tell the right person what they need to know, in one or two short sentences.`,
    `Act only through your tools. Each call costs one action point, and you do not have to spend them all. When a message is about a numbered fact such as F1, put that number in "about".`,
    `State only what your notes, your inbox or your own results tell you. If something is a guess, say so. Finish each turn with one sentence of at most 25 words on what you did and why.`,
  ].join('\n\n');
}

export function turnNotes(v) {
  const unit = v.unit;
  const name = id => v.team.find(t => t.id === id)?.name ?? id;
  return [
    `Turn ${v.tick} of ${v.lastTick}. You have ${v.you.points} action points.`,
    ...(v.tick === 1 ? list('Team', v.team.map(t => `${t.id}: ${t.name}, ${t.title}`)) : []),
    ...list('Messages for you', v.inbox.map(m => `${name(m.from)} (${m.from})${m.about ? ` about ${m.about}` : ''}: ${m.text}`)),
    ...list('Results of your last turn', v.lastResults),
    ...list('Facts you know', v.facts.map(f => `${f.id}: ${f.text} (${f.via === 'saw it' ? 'you saw it' : `from ${f.via}`}, ${unit} ${f.learnedAt})`)),
    ...list('Orders', v.orders.map(o => `${o.id}: ${o.name} wants ${o.qty} x ${o.item}, due ${unit} ${o.due}, weight ${o.weight}, shipped ${o.shipped}`)),
    ...list('Stock you can see', Object.entries(v.stock).map(([id, s]) => `${id}: ${s.qty} ${s.name}`)),
    ...list('Stations', Object.entries(v.stations).map(([id, s]) => `${id}: ${s.name}, ${s.up ? 'running' : s.backAt ? `under repair until ${unit} ${s.backAt}` : 'DOWN'}, ${s.perTurn} batches per turn in total, a repair ${s.part ? `uses 1 ${s.part} and ` : ''}takes ${s.repairTakes} ${unit}${s.repairTakes === 1 ? '' : 's'}, and nothing can be made there until it is done`)),
    ...(v.recipes ? list('Recipes', Object.entries(v.recipes).map(([id, r]) => `${id} at ${r.station}: ${Object.entries(r.inputs).map(([i, n]) => `${n} ${i}`).join(' + ')} makes ${r.output.qty} ${r.output.item}, ready next turn`)) : []),
    ...list('Suppliers', Object.entries(v.suppliers).map(([id, s]) => `${id}: ${s.name}, ${Object.entries(s.items).map(([i, x]) => `${i} at ${x.price} each, about ${x.lead} turns`).join('; ')}`)),
    ...(v.incoming ? list('Deliveries on the way', v.incoming.map(d => `${d.qty} ${d.item}, expected ${unit} ${d.at}`)) : []),
    ...('cash' in v ? [`Money left: ${v.cash}`] : []),
  ].join('\n');
}

export function directorPrompt() {
  return [
    'You are the Director of a crisis rehearsal. The run is over. Explain to the team what decided the result, so that they can prepare better.',
    'Work only from the event record you are given. Every finding must cite the ids of the events that show it, for example ["E12","E15"]. Findings with missing or unknown ids are rejected.',
    'Look for causes, not blame: who knew something and when it reached the person who needed it, what blocked the work, and which decision helped. Write 3 to 5 findings of one or two plain sentences each.',
    'Then choose the one change from the list that is most worth testing next, and say why. Send everything with one snowglobe_report call. If some findings are rejected, fix them and call it once more. Only the report is read, so when it is accepted, answer with the single word Done.',
  ].join('\n\n');
}

export function directorNotes(run, record, score) {
  const s = run.world.scenario;
  const fixes = Object.entries(s.fixes ?? {}).filter(([id]) => !run.world.fixes.includes(id));
  const name = id => s.roles.find(r => r.id === id).name;
  return [
    `${s.title}. Final score ${score.score} of 100, ${score.ordersMet} of ${score.ordersTotal} orders met in full and on time.`,
    ...list('Orders', score.orders.map(o => `${o.name}: ${o.onTime} on time and ${o.late} late out of ${o.qty}, due ${s.unit} ${o.due}, weight ${o.weight}`)),
    ...list('How news travelled', score.spread.map(f => `${s.crises[f.crisis].name}, struck ${s.unit} ${f.struck}: ${f.reached.map(r => `${name(r.role)} +${r.delay}`).join(', ')}${f.never.length ? `; never reached ${f.never.map(name).join(', ')}` : ''}`)),
    ...list('Changes you can suggest', fixes.map(([id, f]) => `${id}: ${f.name}`)),
    'Event record:', record,
  ].join('\n');
}
