// Saves finished runs as small JSON files that can be replayed exactly.
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const ID = /^[a-z0-9-]{1,80}$/;

export function createStore(dir) {
  mkdirSync(dir, { recursive: true });
  const file = id => {
    if (!ID.test(id)) throw new Error('That is not a run id');
    return join(dir, `${id}.json`);
  };
  return {
    dir,
    save(rec) {
      const target = file(rec.id);
      writeFileSync(`${target}.tmp`, JSON.stringify(rec, null, 1));
      renameSync(`${target}.tmp`, target);
    },
    // Traces sit beside the runs: the run says what happened, its trace says how.
    saveTrace(trace) {
      mkdirSync(join(dir, 'traces'), { recursive: true });
      const target = join(dir, 'traces', basename(file(trace.id)));
      writeFileSync(target, JSON.stringify(trace));
      return target;
    },
    load(id) { return JSON.parse(readFileSync(file(id), 'utf8')); },
    list() {
      const out = [];
      for (const f of readdirSync(dir).filter(x => x.endsWith('.json')).sort()) {
        try {
          const { id, status, team, models, scenario, fixes, seed, storm, score } = JSON.parse(readFileSync(join(dir, f), 'utf8'));
          out.push({ id, status, team, models, scenario, fixes, seed, storm, score: score.score, ordersMet: score.ordersMet, ordersTotal: score.ordersTotal });
        } catch { /* a damaged file must not hide the others */ }
      }
      return out;
    },
  };
}
