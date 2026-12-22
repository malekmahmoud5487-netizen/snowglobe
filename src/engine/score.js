// Scoring and findings, computed only from what the engine recorded.
export function score(w) {
  const total = w.orders.reduce((n, o) => n + o.weight, 0);
  const got = w.orders.reduce((n, o) => n + o.weight * Math.min(1, (o.onTime + o.late * 0.5) / o.qty), 0);
  const spread = w.facts.map(f => {
    const reached = w.scenario.roles.map(r => ({ role: r.id, tick: w.knows[r.id][f.id]?.tick ?? null, via: w.knows[r.id][f.id]?.via ?? null }));
    return {
      fact: f.id, crisis: f.crisis, struck: f.tick,
      reached: reached.filter(x => x.tick !== null).map(x => ({ ...x, delay: x.tick - f.tick })),
      never: reached.filter(x => x.tick === null).map(x => x.role),
    };
  });
  const failed = w.events.filter(e => e.type === 'failed');
  const blockers = {};
  for (const e of w.events.filter(x => x.data?.blocker && x.data.blocker !== 'not_needed')) {
    (blockers[e.data.blocker] ??= []).push(e.id);
  }
  return {
    score: Math.round((got / total) * 1000) / 10,
    ordersMet: w.orders.filter(o => o.onTime >= o.qty).length,
    ordersTotal: w.orders.length,
    orders: w.orders.map(o => ({ id: o.id, name: o.name, qty: o.qty, due: o.due, weight: o.weight, onTime: o.onTime, late: o.late })),
    cashLeft: w.cash,
    messages: w.events.filter(e => e.type === 'message').length,
    failedActions: failed.length,
    spread,
    blockers: Object.entries(blockers).map(([what, events]) => ({ what, count: events.length, events })).sort((a, b) => b.count - a.count),
  };
}

// Compares groups of runs. One run each is an anecdote, so the spread is always
// reported next to the average and overlapping ranges are not called a win.
export function compare(before, after) {
  const stats = runs => {
    const scores = runs.map(r => r.score);
    return { runs: runs.length, scores, low: Math.min(...scores), high: Math.max(...scores), mean: Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10 };
  };
  const a = stats(before);
  const b = stats(after);
  let verdict = 'unclear';
  if (a.runs >= 3 && b.runs >= 3) {
    if (b.low > a.high) verdict = 'better';
    else if (b.high < a.low) verdict = 'worse';
  } else verdict = 'too few runs';
  return { before: a, after: b, change: Math.round((b.mean - a.mean) * 10) / 10, verdict };
}
