import { Rng } from "../world/rng.ts";

export interface Interval {
  mean: number;
  lo: number;
  hi: number;
}

/** Paired bootstrap over requests: resample request indexes, keep each pair together. */
export function pairedBootstrap(diffs: number[], resamples: number, lowerQ: number, seed = 7): Interval {
  const n = diffs.length;
  const m = diffs.reduce((a, b) => a + b, 0) / Math.max(n, 1);
  if (n === 0) return { mean: 0, lo: 0, hi: 0 };
  const r = new Rng(seed);
  const means: number[] = [];
  for (let b = 0; b < resamples; b++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += diffs[Math.floor(r.next() * n)];
    means.push(s / n);
  }
  means.sort((a, b) => a - b);
  const at = (q: number) => means[Math.min(resamples - 1, Math.max(0, Math.floor(q * resamples)))];
  return { mean: m, lo: at(lowerQ), hi: at(1 - lowerQ) };
}

export const round = (x: number, d = 6) => (Number.isFinite(x) ? Math.round(x * 10 ** d) / 10 ** d : x);
