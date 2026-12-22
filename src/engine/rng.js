// Keyed randomness: every roll is a pure function of the seed and a key.
// Two runs with the same seed therefore get the same luck even when the
// agents decide differently, which keeps before/after comparisons fair.
export function roll(seed, ...key) {
  const text = [seed, ...key].join('|');
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h += 0x6d2b79f5;
  let t = Math.imul(h ^ (h >>> 15), 1 | h);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
