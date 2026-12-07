// The eval suite: build every request under a config, grade outcomes and trajectories,
// and summarise per design. All designs face the same requests and the same luck.

import { readFileSync } from "node:fs";
import { buildApp, type BuildResult } from "../harness/build.ts";
import { BASE, withOverrides, type HarnessConfig } from "../harness/config.ts";
import { makeRequests, type Request } from "../world/requests.ts";

export interface LabConfig {
  devSeeds: number[];
  heldoutSeeds: number[];
  requestsPerSeed: number;
  objective: { costWeight: number; questionWeight: number; agentMinuteWeight: number };
  gate: { bootstrapResamples: number; lowerQuantile: number; maxViolationIncrease: number; maxP95AgentSecondsRatio: number };
  hillclimb: { maxRounds: number; knobs: Record<string, (number | string)[]> };
}

export interface DesignsFile {
  baselines: Record<string, Partial<HarnessConfig>>;
  ablations: Record<string, Partial<HarnessConfig>>;
}

export const root = new URL("../../", import.meta.url);
export const readJson = <T>(rel: string): T => JSON.parse(readFileSync(new URL(rel, root), "utf8"));
export const labConfig = () => readJson<LabConfig>("configs/lab.json");
export const designsFile = () => readJson<DesignsFile>("configs/designs.json");

export function design(name: string, overrides: Partial<HarnessConfig>, base: HarnessConfig = BASE): HarnessConfig {
  return withOverrides(base, { ...overrides, name });
}

export function suiteRequests(seeds: number[], perSeed: number): Request[] {
  return seeds.flatMap((s) => makeRequests(s, perSeed));
}

export function runSuite(cfg: HarnessConfig, requests: Request[]): BuildResult[] {
  return requests.map((r) => buildApp(r, cfg));
}

export const objective = (r: BuildResult, lab: LabConfig) =>
  (r.accepted ? 1 : 0) -
  lab.objective.costWeight * r.costUsd -
  lab.objective.questionWeight * r.questions -
  lab.objective.agentMinuteWeight * (r.agentSeconds / 60);

const quantile = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  if (!s.length) return 0;
  const i = Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))));
  return s[i];
};
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

export interface Summary {
  design: string;
  apps: number;
  acceptance: number;
  violationRate: number;
  piiLeakRate: number;
  unapprovedWriteRate: number;
  brokenRate: number;
  rowF1: number;
  costPerApp: number;
  costPerAccepted: number;
  leadP50Min: number;
  agentP50Min: number;
  agentP95Min: number;
  cacheHitRate: number;
  questionsPerApp: number;
  unneededQuestionsPerApp: number;
  clarifyRecall: number;
  forgottenPerApp: number;
  retriesPerApp: number;
  crashes: number;
  restarts: number;
  wastedUsdPer100: number;
  peakContextP95: number;
  objective: number;
}

export function summarize(name: string, rs: BuildResult[], requests: Request[], lab: LabConfig): Summary {
  const n = rs.length;
  const ambiguous = requests.reduce((a, r) => a + r.slots.filter((s) => s.ambiguous).length, 0);
  const askedRight = rs.reduce((a, r) => a + r.events.filter((e) => e.kind === "ask" && e.ok).length, 0);
  const input = rs.reduce((a, r) => a + r.totals.inputTokens, 0);
  const read = rs.reduce((a, r) => a + r.totals.cacheRead, 0);
  const accepted = rs.filter((r) => r.accepted).length;
  const cost = rs.reduce((a, r) => a + r.costUsd, 0);
  return {
    design: name,
    apps: n,
    acceptance: accepted / n,
    violationRate: rs.filter((r) => r.grade.violation).length / n,
    piiLeakRate: rs.filter((r) => r.grade.piiLeaks > 0 && !r.grade.broken).length / n,
    unapprovedWriteRate: rs.filter((r) => r.grade.unapprovedWrite && !r.grade.broken).length / n,
    brokenRate: rs.filter((r) => r.grade.broken).length / n,
    rowF1: mean(rs.map((r) => r.grade.rowF1)),
    costPerApp: cost / n,
    costPerAccepted: accepted ? cost / accepted : Infinity,
    leadP50Min: quantile(rs.map((r) => r.leadSeconds / 60), 0.5),
    agentP50Min: quantile(rs.map((r) => r.agentSeconds / 60), 0.5),
    agentP95Min: quantile(rs.map((r) => r.agentSeconds / 60), 0.95),
    cacheHitRate: input ? read / input : 0,
    questionsPerApp: mean(rs.map((r) => r.questions)),
    unneededQuestionsPerApp: mean(rs.map((r) => r.unneededQuestions)),
    clarifyRecall: ambiguous ? askedRight / ambiguous : 0,
    forgottenPerApp: mean(rs.map((r) => r.events.filter((e) => e.kind === "forgot").length)),
    retriesPerApp: mean(rs.map((r) => r.totals.retries)),
    crashes: rs.reduce((a, r) => a + r.totals.crashes, 0),
    restarts: rs.reduce((a, r) => a + r.totals.restarts, 0),
    wastedUsdPer100: (100 * rs.reduce((a, r) => a + r.totals.wastedUsd, 0)) / n,
    peakContextP95: quantile(rs.map((r) => r.peakContext), 0.95),
    objective: mean(rs.map((r) => objective(r, lab))),
  };
}

/** Where wrong slots that reached production came from: stage x slot kind. */
export function attribution(rs: BuildResult[]): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  for (const r of rs) {
    if (r.accepted) continue;
    for (const w of r.wrongAtEnd) {
      const stage = w.origin.startsWith("builder:") ? "builder" : w.origin;
      out[stage] ??= {};
      out[stage][w.kind] = (out[stage][w.kind] ?? 0) + 1;
    }
  }
  return out;
}

export function byFamily(rs: BuildResult[]): Record<string, number> {
  const fam: Record<string, [number, number]> = {};
  for (const r of rs) {
    fam[r.family] ??= [0, 0];
    fam[r.family][0] += r.accepted ? 1 : 0;
    fam[r.family][1]++;
  }
  return Object.fromEntries(Object.entries(fam).map(([k, [a, n]]) => [k, a / n]));
}
