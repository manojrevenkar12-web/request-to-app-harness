import { describe, expect, it } from "vitest";
import { pairedBootstrap } from "../src/lab/stats.ts";
import { passesGate, type Comparison } from "../src/lab/hillclimb.ts";
import { labConfig } from "../src/lab/eval.ts";
import { handleBuild, metricsText } from "../src/service/server.ts";

const lab = labConfig();
const cmp = (lo: number, mean: number, viol = 0, p95 = 1): Comparison => ({ delta: { mean, lo, hi: mean + 0.1 }, acceptanceDelta: mean, costDelta: 0, violationDelta: viol, p95Ratio: p95 });

describe("gate", () => {
  it("ships only when the lower bound clears zero and guardrails hold", () => {
    expect(passesGate(cmp(0.01, 0.05), lab, "gate")[0]).toBe(true);
    expect(passesGate(cmp(-0.01, 0.05), lab, "gate")[0]).toBe(false);
    expect(passesGate(cmp(0.01, 0.05, 0.02), lab, "gate")[0]).toBe(false);
    expect(passesGate(cmp(0.01, 0.05, 0, 1.5), lab, "gate")[0]).toBe(false);
    expect(passesGate(cmp(-0.01, 0.05), lab, "mean")[0]).toBe(true);
  });

  it("paired bootstrap brackets the mean and is reproducible", () => {
    const diffs = Array.from({ length: 200 }, (_, i) => (i % 5 === 0 ? 1 : 0));
    const a = pairedBootstrap(diffs, 1000, 0.025);
    const b = pairedBootstrap(diffs, 1000, 0.025);
    expect(a).toEqual(b);
    expect(a.lo).toBeLessThan(a.mean);
    expect(a.hi).toBeGreaterThan(a.mean);
  });
});

describe("service", () => {
  it("builds a request and counts it in metrics", () => {
    const r = handleBuild(101, 2);
    expect(r.id).toBe("s101-r002");
    expect(r.sessions.length).toBeGreaterThan(3);
    expect(metricsText()).toMatch(/harness_apps_built_total 1/);
    expect(() => handleBuild(101, -1)).toThrow();
  });
});
