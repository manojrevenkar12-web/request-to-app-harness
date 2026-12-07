// The study: baselines and a gated hillclimb on dev seeds, then one locked run on
// held-out seeds that checks the claims written before it.

import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { BuildResult } from "../harness/build.ts";
import { BASE, type HarnessConfig } from "../harness/config.ts";
import { attribution, byFamily, design, designsFile, labConfig, readJson, root, runSuite, suiteRequests, summarize, type LabConfig, type Summary } from "./eval.ts";
import { compare, hillclimb, type Rule, type Step } from "./hillclimb.ts";
import { round } from "./stats.ts";

const P = (rel: string) => new URL(rel, root);

/** Round every float so results are byte-identical across machines. */
export function tidy<T>(x: T): T {
  return JSON.parse(JSON.stringify(x, (_k, v) => (typeof v === "number" ? round(v, 6) : v)));
}

function write(rel: string, data: unknown) {
  mkdirSync(new URL(".", P(rel)), { recursive: true });
  writeFileSync(P(rel), JSON.stringify(tidy(data), null, 2) + "\n");
}

const stepView = (s: Step) => ({
  round: s.round, knob: s.knob, from: s.from, to: s.to, delta: s.delta, acceptanceDelta: s.acceptanceDelta,
  costDelta: s.costDelta, violationDelta: s.violationDelta, p95Ratio: s.p95Ratio, passes: s.passes, shipped: s.shipped, reason: s.reason,
});

export function runDev() {
  const lab = labConfig();
  const d = designsFile();
  const reqs = suiteRequests(lab.devSeeds, lab.requestsPerSeed);
  const summaries: Summary[] = [];
  for (const [name, o] of Object.entries(d.baselines)) summaries.push(summarize(name, runSuite(design(name, o), reqs), reqs, lab));
  const cache = new Map<string, BuildResult[]>();
  const climbs: Record<Rule, { trail: Step[]; final: HarnessConfig }> = {
    gate: hillclimb(BASE, reqs, lab, "gate", cache),
    mean: hillclimb(BASE, reqs, lab, "mean", cache),
  };
  const shipped: HarnessConfig = { ...climbs.gate.final, name: "shipped" };
  const meanFinal: HarnessConfig = { ...climbs.mean.final, name: "mean_rule_final" };
  writeFileSync(P("configs/shipped.json"), JSON.stringify(shipped, null, 2) + "\n");
  writeFileSync(P("configs/mean_rule_final.json"), JSON.stringify(meanFinal, null, 2) + "\n");
  summaries.push(summarize("shipped", runSuite(shipped, reqs), reqs, lab));
  summaries.push(summarize("mean_rule_final", runSuite(meanFinal, reqs), reqs, lab));
  for (const [name, o] of Object.entries(d.ablations)) summaries.push(summarize(name, runSuite(design(name, o, shipped), reqs), reqs, lab));
  const out = {
    seeds: lab.devSeeds,
    apps: reqs.length,
    summaries,
    hillclimb: Object.fromEntries((["gate", "mean"] as Rule[]).map((r) => [r, { trail: climbs[r].trail.map(stepView), final: climbs[r].final }])),
  };
  write("results/dev.json", out);
  return out;
}

const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

type Metrics = Record<string, Summary>;

function metricValue(expr: string, m: Metrics, extra: Record<string, number>): number {
  if (expr in extra) return extra[expr];
  const term = (t: string) => {
    const [k, d] = t.trim().split(":");
    const s = m[d];
    if (!s) throw new Error(`no design ${d} for claim term ${t}`);
    return (s as unknown as Record<string, number>)[k];
  };
  if (expr.includes(" - ")) {
    const [a, b] = expr.split(" - ");
    return term(a) - term(b);
  }
  if (expr.includes(" / ")) {
    const [a, b] = expr.split(" / ");
    return term(a) / term(b);
  }
  return term(expr);
}

const check = (v: number, op: string, bar: number) =>
  op === ">=" ? v >= bar : op === "<=" ? v <= bar : op === ">" ? v > bar : op === "<" ? v < bar : Math.abs(v - bar) < 1e-9;

interface Claim {
  id: string;
  text: string;
  metric: string;
  op: string;
  value: number;
  and?: { metric: string; op: string; value: number };
}

export function runHeldout(force: string | null) {
  const lockPath = "results/heldout.json";
  if (existsSync(P(lockPath)) && !force) {
    throw new Error("held-out results already exist; the held-out seeds run once. Pass --force \"<reason>\" to rerun, and the reason is logged.");
  }
  const lab: LabConfig = labConfig();
  const d = designsFile();
  const dev = readJson<ReturnType<typeof runDev>>("results/dev.json");
  const shipped = readJson<HarnessConfig>("configs/shipped.json");
  const meanFinal = readJson<HarnessConfig>("configs/mean_rule_final.json");
  const reqs = suiteRequests(lab.heldoutSeeds, lab.requestsPerSeed);

  const runs = new Map<string, BuildResult[]>();
  const key = (c: HarnessConfig) => JSON.stringify({ ...c, name: "" });
  const run = (c: HarnessConfig) => {
    const k = key(c);
    if (!runs.has(k)) runs.set(k, runSuite(c, reqs));
    return runs.get(k)!;
  };
  const named: Record<string, BuildResult[]> = {};
  for (const [name, o] of Object.entries(d.baselines)) named[name] = run(design(name, o));
  named.shipped = run(shipped);
  named.mean_rule_final = run(meanFinal);
  for (const [name, o] of Object.entries(d.ablations)) named[name] = run(design(name, o, shipped));
  const m: Metrics = Object.fromEntries(Object.entries(named).map(([k, rs]) => [k, summarize(k, rs, reqs, lab)]));

  // replay each shipped move on held-out: did the dev gain hold?
  const moves: Record<string, unknown[]> = {};
  let gateHurt = 0;
  for (const rule of ["gate", "mean"] as Rule[]) {
    let inc: HarnessConfig = { ...BASE };
    moves[rule] = [];
    for (const s of dev.hillclimb[rule].trail.filter((x) => x.shipped)) {
      const next = s.knob === "builderTier" ? { ...inc, tiers: { ...inc.tiers, builder: s.to as "fast" | "strong" } } : { ...inc, [s.knob]: s.to };
      const c = compare(run(next), run(inc), lab);
      const hurt = c.delta.mean < 0;
      if (rule === "gate" && hurt) gateHurt++;
      moves[rule].push({ knob: s.knob, from: s.from, to: s.to, dev: s.delta, heldout: c.delta, heldoutAcceptanceDelta: c.acceptanceDelta, agrees: Math.sign(c.delta.mean) === Math.sign(s.delta.mean), hurt });
      inc = next as HarnessConfig;
    }
  }

  const extra = { gateMovesHurtOnHeldout: gateHurt };
  const claims = readJson<{ claims: Claim[] }>("configs/evals.json").claims.map((c) => {
    const v = metricValue(c.metric, m, extra);
    let held = check(v, c.op, c.value);
    let second: number | undefined;
    if (c.and) {
      second = metricValue(c.and.metric, m, extra);
      held = held && check(second, c.and.op, c.and.value);
    }
    return { ...c, observed: v, observedAnd: second, held };
  });

  const devHash = hash(readFileSync(P("results/dev.json"), "utf8"));
  const shippedHash = hash(JSON.stringify(shipped));
  const out = {
    seeds: lab.heldoutSeeds,
    apps: reqs.length,
    lock: { devHash, shippedHash, forced: force },
    summaries: m,
    moves,
    claims,
    attribution: { shipped: attribution(named.shipped), single_agent: attribution(named.single_agent), harness_v0: attribution(named.harness_v0) },
    byFamily: { shipped: byFamily(named.shipped), single_agent: byFamily(named.single_agent), harness_v0: byFamily(named.harness_v0) },
  };
  write(lockPath, out);
  appendFileSync(
    P("docs/HELDOUT_LOG.md"),
    `| held-out run | dev ${devHash} | shipped ${shippedHash} | ${claims.filter((c) => c.held).length}/${claims.length} claims held | ${force ? `forced: ${force}` : "first run"} |\n`,
  );
  return { out, named };
}
