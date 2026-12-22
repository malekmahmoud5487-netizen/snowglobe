// The after-action report. An agent writes the lessons, but every claim must
// cite recorded events, and claims with missing or made-up citations are dropped.

// The numbered record the reporting agent works from.
export function evidence(run) {
  const w = run.world;
  const name = id => w.scenario.roles.find(r => r.id === id)?.name ?? id;
  return w.events.map(e => {
    const who = e.who ? `${name(e.who)}: ` : '';
    const to = e.type === 'message' ? ` (to ${name(e.data.to)})` : '';
    return `${e.id} [${w.scenario.unit} ${e.tick}] ${e.type}${to} - ${who}${e.text}`;
  }).join('\n');
}

export function checkReport(run, draft) {
  const known = new Map(run.world.events.map(e => [e.id, e]));
  const fixes = run.world.scenario.fixes ?? {};
  const kept = [];
  const dropped = [];
  for (const f of Array.isArray(draft?.findings) ? draft.findings : []) {
    const claim = String(f?.claim ?? '').trim().slice(0, 500);
    const cites = [...new Set(Array.isArray(f?.evidence) ? f.evidence.map(String) : [])];
    const unknown = cites.filter(id => !known.has(id));
    if (!claim) dropped.push({ claim: '(empty)', why: 'no claim' });
    else if (!cites.length) dropped.push({ claim, why: 'no evidence cited' });
    else if (unknown.length) dropped.push({ claim, why: `cites events that do not exist: ${unknown.join(', ')}` });
    else kept.push({ claim, evidence: cites });
  }
  const tryNext = Object.hasOwn(fixes, draft?.tryNext ?? '') && !run.world.fixes.includes(draft.tryNext) ? draft.tryNext : null;
  return {
    headline: String(draft?.headline ?? '').trim().slice(0, 160) || 'After-action report',
    findings: kept, dropped, tryNext, why: tryNext ? String(draft?.why ?? '').trim().slice(0, 400) : null,
  };
}
