// Hillclimbing the harness on the dev eval suite. Each round tries one-knob moves from
// the incumbent config. A move ships only if the paired bootstrap lower bound on the
// objective gain is above zero and the guardrails hold (violations, p95 agent time).
// The "mean" rule ships whenever the average improves, as a comparison.

import type { BuildResult } from "../harness/build.ts";
import type { HarnessConfig } from "../harness/config.ts";
import type { Tier } from "../model/sim.ts";
import type { Request } from "../world/requests.ts";
import { objective, runSuite, type LabConfig } from "./eval.ts";
import { pairedBootstrap, type Interval } from "./stats.ts";

export type Rule = "gate" | "mean";

export interface Step {
  round: number;
  knob: string;
  from: number | string;
  to: number | string;
  config: HarnessConfig;
  delta: Interval; // objective gain per app vs incumbent
  acceptanceDelta: number;
  costDelta: number;
  violationDelta: number;
  p95Ratio: number;
  passes: boolean;
  shipped: boolean;
  reason: string;
}

export function knobValue(cfg: HarnessConfig, knob: string): number | string {
  if (knob === "builderTier") return cfg.tiers.builder;
  return (cfg as unknown as Record<string, number | string>)[knob];
}

export function setKnob(cfg: HarnessConfig, knob: string, v: number | string, name: string): HarnessConfig {
  if (knob === "builderTier") return { ...cfg, name, tiers: { ...cfg.tiers, builder: v as Tier } };
  return { ...cfg, name, [knob]: v };
}

const p95 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(0.95 * (xs.length - 1))];

export interface Comparison {
  delta: Interval;
  acceptanceDelta: number;
  costDelta: number;
  violationDelta: number;
  p95Ratio: number;
}

export function compare(cand: BuildResult[], inc: BuildResult[], lab: LabConfig, seed = 7, latencyRef: BuildResult[] = inc): Comparison {
  const diffs = cand.map((c, i) => objective(c, lab) - objective(inc[i], lab));
  const avg = (rs: BuildResult[], f: (r: BuildResult) => number) => rs.reduce((a, r) => a + f(r), 0) / rs.length;
  return {
    delta: pairedBootstrap(diffs, lab.gate.bootstrapResamples, lab.gate.lowerQuantile, seed),
    acceptanceDelta: avg(cand, (r) => +r.accepted) - avg(inc, (r) => +r.accepted),
    costDelta: avg(cand, (r) => r.costUsd) - avg(inc, (r) => r.costUsd),
    violationDelta: avg(cand, (r) => +r.grade.violation) - avg(inc, (r) => +r.grade.violation),
    p95Ratio: p95(cand.map((r) => r.agentSeconds)) / p95(latencyRef.map((r) => r.agentSeconds)),
  };
}

export function passesGate(c: Comparison, lab: LabConfig, rule: Rule): [boolean, string] {
  if (rule === "mean") return c.delta.mean > 0 ? [true, "mean objective improved"] : [false, "mean objective did not improve"];
  if (c.delta.lo <= 0) return [false, `lower bound ${c.delta.lo.toFixed(3)} not above 0`];
  if (c.violationDelta > lab.gate.maxViolationIncrease) return [false, `violations up ${(100 * c.violationDelta).toFixed(1)} pts`];
  if (c.p95Ratio > lab.gate.maxP95AgentSecondsRatio) return [false, `p95 agent time x${c.p95Ratio.toFixed(2)}`];
  return [true, "gain proven, guardrails hold"];
}

export function hillclimb(start: HarnessConfig, requests: Request[], lab: LabConfig, rule: Rule, cache = new Map<string, BuildResult[]>()) {
  const key = (c: HarnessConfig) => JSON.stringify({ ...c, name: "" });
  const run = (c: HarnessConfig) => {
    const k = key(c);
    if (!cache.has(k)) cache.set(k, runSuite(c, requests));
    return cache.get(k)!;
  };
  let inc = { ...start, name: `${rule}-r0` };
  const startRes = run(inc);
  const trail: Step[] = [];
  for (let round = 1; round <= lab.hillclimb.maxRounds; round++) {
    const incRes = run(inc);
    const tried: Step[] = [];
    for (const [knob, values] of Object.entries(lab.hillclimb.knobs)) {
      const cur = knobValue(inc, knob);
      const i = values.indexOf(cur);
      const neighbours = i < 0 ? values : [values[i - 1], values[i + 1]].filter((v) => v !== undefined);
      for (const v of neighbours) {
        const cand = setKnob(inc, knob, v, `${rule}-r${round}-${knob}=${v}`);
        const c = compare(run(cand), incRes, lab, 7, startRes);
        const [passes, reason] = passesGate(c, lab, rule);
        tried.push({ round, knob, from: cur, to: v, config: cand, ...c, passes, shipped: false, reason });
      }
    }
    const best = tried.filter((s) => s.passes).sort((a, b) => b.delta.mean - a.delta.mean)[0];
    trail.push(...tried);
    if (!best) break;
    best.shipped = true;
    inc = { ...best.config, name: `${rule}-r${round}` };
  }
  return { trail, final: inc };
}
