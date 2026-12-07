// Renders the README dashboard and the console's data from the results files.
// Nothing in the README's numbers is typed by hand.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { BuildResult } from "../harness/build.ts";
import { readJson, root, type Summary } from "./eval.ts";
import { makeRequests } from "../world/requests.ts";

const P = (rel: string) => new URL(rel, root);
const pct = (x: number, d = 1) => `${(100 * x).toFixed(d)}%`;
const pts = (x: number) => `${x >= 0 ? "+" : "−"}${Math.abs(100 * x).toFixed(1)}`;
const usd = (x: number) => `$${x.toFixed(2)}`;
const signed = (x: number, d = 3) => `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(d)}`;

type Heldout = {
  apps: number;
  seeds: number[];
  lock: { devHash: string; shippedHash: string };
  summaries: Record<string, Summary>;
  moves: Record<string, { knob: string; from: unknown; to: unknown; dev: { mean: number; lo: number; hi: number }; heldout: { mean: number; lo: number; hi: number }; heldoutAcceptanceDelta: number; agrees: boolean; hurt: boolean }[]>;
  claims: { id: string; text: string; metric: string; op: string; value: number; observed: number; observedAnd?: number; held: boolean }[];
  attribution: Record<string, Record<string, Record<string, number>>>;
  byFamily: Record<string, Record<string, number>>;
};
type Dev = {
  apps: number;
  summaries: Summary[];
  hillclimb: Record<string, { trail: { round: number; knob: string; from: unknown; to: unknown; delta: { mean: number; lo: number; hi: number }; acceptanceDelta: number; costDelta: number; p95Ratio: number; passes: boolean; shipped: boolean; reason: string }[]; final: Record<string, unknown> }>;
};

const LABELS: Record<string, string> = {
  single_agent: "One long-context agent",
  single_agent_cached: "One agent + prompt caching",
  pipeline_v0: "Staged pipeline, v0 settings",
  harness_v0: "Harness v0 (parallel builders)",
  shipped: "**Harness, hillclimbed (shipped)**",
  mean_rule_final: "Harness, climbed on mean only",
};

function scoreboard(h: Heldout) {
  const rows = ["single_agent", "single_agent_cached", "pipeline_v0", "harness_v0", "mean_rule_final", "shipped"].map((k) => {
    const s = h.summaries[k];
    return `| ${LABELS[k]} | ${pct(s.acceptance)} | ${pct(s.violationRate)} | ${pct(s.brokenRate)} | ${usd(s.costPerApp)} | ${usd(s.costPerAccepted)} | ${pct(s.cacheHitRate, 0)} | ${s.agentP50Min.toFixed(1)} / ${s.agentP95Min.toFixed(1)} | ${(s.peakContextP95 / 1000).toFixed(0)}k |`;
  });
  return [
    "| Design | Apps accepted | Compliance violations | Broken in production | Cost per app | Cost per accepted app | Prompt tokens from cache | Agent minutes p50 / p95 | Peak context p95 |",
    "|---|--:|--:|--:|--:|--:|--:|--:|--:|",
    ...rows,
  ].join("\n");
}

const ABLATION_TEXT: Record<string, string> = {
  no_contract: "No pinned contract: parallel builders guess each other's interfaces",
  full_estate_dump: "Whole estate in context instead of targeted retrieval",
  naive_compaction: "Free-text summary instead of a pinned decision ledger",
  no_clarifying_questions: "Never ask the requester about vague thresholds",
  no_policy_gate: "No policy-as-code gate on masks and writes",
  no_reviewer: "No reviewer for PII the catalogue does not label",
  no_checkpoint: "No checkpoints: a crashed session starts over",
  sequential_builders: "Builders one after another",
  no_cache_warmup: "Fan out builders without warming the cache",
  volatile_header_first: "Timestamp header ahead of the cached blocks",
  no_prompt_caching: "No cache breakpoints at all",
  strong_builders: "Stronger (pricier) model for every builder",
};

function ablations(h: Heldout) {
  const s0 = h.summaries.shipped;
  const rows = Object.keys(ABLATION_TEXT).map((k) => {
    const s = h.summaries[k];
    return `| ${ABLATION_TEXT[k]} | ${pts(s.acceptance - s0.acceptance)} | ${pts(s.violationRate - s0.violationRate)} | ${usd(s.costPerApp)} (${signed((s.costPerApp / s0.costPerApp - 1) * 100, 0)}%) | ${s.agentP50Min.toFixed(1)} | ${usd(s.wastedUsdPer100)} |`;
  });
  return [
    `| Removed from the shipped harness | Acceptance (pts) | Violations (pts) | Cost per app | Agent min p50 | Wasted $ per 100 apps |`,
    "|---|--:|--:|--:|--:|--:|",
    `| *Nothing (shipped)* | ${pct(s0.acceptance)} | ${pct(s0.violationRate)} | ${usd(s0.costPerApp)} | ${s0.agentP50Min.toFixed(1)} | ${usd(s0.wastedUsdPer100)} |`,
    ...rows,
  ].join("\n");
}

function climb(dev: Dev) {
  const rows = dev.hillclimb.gate.trail.filter((s) => s.shipped).map(
    (s) => `| ${s.round} | \`${s.knob}\` ${s.from} → ${s.to} | ${signed(s.delta.mean)} [${signed(s.delta.lo)}, ${signed(s.delta.hi)}] | ${pts(s.acceptanceDelta)} | ${signed(s.costDelta, 2)} | ×${s.p95Ratio.toFixed(2)} |`,
  );
  const refused = dev.hillclimb.gate.trail.filter((s) => !s.passes && s.delta.mean > 0.02);
  const ref = refused.slice(0, 6).map((s) => `| ${s.round} | \`${s.knob}\` ${s.from} → ${s.to} | ${signed(s.delta.mean)} [${signed(s.delta.lo)}, ${signed(s.delta.hi)}] | ${s.reason} |`);
  return [
    "| Round | Move shipped | Objective gain per app [95% CI] | Acceptance | Cost $ | p95 agent time vs v0 |",
    "|--:|---|---|--:|--:|--:|",
    ...rows,
    "",
    "Moves that looked good on average but the gate refused:",
    "",
    "| Round | Move | Objective gain [95% CI] | Why refused |",
    "|--:|---|---|---|",
    ...ref,
  ].join("\n");
}

function moves(h: Heldout) {
  const out: string[] = [];
  for (const rule of ["gate", "mean"]) {
    const ms = h.moves[rule];
    out.push(
      `| ${rule === "gate" ? "Gate (CI lower bound > 0 + guardrails)" : "Mean improved"} | ${ms.length} | ${ms.filter((m) => m.agrees).length}/${ms.length} | ${ms.filter((m) => m.hurt).length} | ${pct(h.summaries[rule === "gate" ? "shipped" : "mean_rule_final"].acceptance)} |`,
    );
  }
  return ["| Ship rule on dev | Moves shipped | Held-out agrees in sign | Moves that hurt on held-out | Final held-out acceptance |", "|---|--:|--:|--:|--:|", ...out].join("\n");
}

function claims(h: Heldout) {
  return [
    "| | Claim (written before the held-out run) | Observed |",
    "|---|---|--:|",
    ...h.claims.map((c) => `| ${c.held ? "✅" : "❌"} | ${c.text} | ${fmtClaim(c)} |`),
  ].join("\n");
}

function fmtClaim(c: Heldout["claims"][number]) {
  const v = c.observed;
  if (c.metric.includes(" / ")) return `${v.toFixed(2)}×${c.observedAnd !== undefined ? `, ${c.observedAnd.toFixed(2)}×` : ""}`;
  if (c.metric.startsWith("gate")) return String(v);
  if (c.metric.startsWith("forgottenPerApp")) return `${v.toFixed(2)} per app`;
  if (c.metric.includes("costPerApp") && c.metric.includes(" - ")) return `${signed(v, 2)} $`;
  const s = c.metric.includes(" - ") ? `${pts(v)} pts` : pct(v);
  return c.observedAnd !== undefined ? `${s}, ${c.observedAnd.toFixed(2)}× cost` : s;
}

function trajectory(h: Heldout) {
  const ks = ["single_agent", "harness_v0", "shipped"];
  const row = (label: string, f: (s: Summary) => string) => `| ${label} | ${ks.map((k) => f(h.summaries[k])).join(" | ")} |`;
  return [
    `| Trajectory check | ${ks.map((k) => LABELS[k].replace(/\*/g, "")).join(" | ")} |`,
    "|---|--:|--:|--:|",
    row("Vague thresholds the agent asked about", (s) => pct(s.clarifyRecall, 0)),
    row("Unneeded questions per app", (s) => s.unneededQuestionsPerApp.toFixed(2)),
    row("Decisions forgotten after compaction, per app", (s) => s.forgottenPerApp.toFixed(2)),
    row("Provider retries per app (429, 529, timeouts)", (s) => s.retriesPerApp.toFixed(2)),
    row("Worker crashes / sessions restarted", (s) => `${s.crashes} / ${s.restarts}`),
    row("PII shown unmasked", (s) => pct(s.piiLeakRate)),
    row("Writes without approval", (s) => pct(s.unapprovedWriteRate)),
    row("Deprecated API used (app broken)", (s) => pct(s.brokenRate)),
  ].join("\n");
}

function attributionTable(h: Heldout) {
  const a = h.attribution.shipped;
  const kinds = [...new Set(Object.values(a).flatMap((x) => Object.keys(x)))].sort();
  const stages = Object.keys(a).sort();
  return [
    `| Stage that left it wrong | ${kinds.join(" | ")} |`,
    `|---|${kinds.map(() => "--:").join("|")}|`,
    ...stages.map((st) => `| ${st} | ${kinds.map((k) => a[st][k] ?? 0).join(" | ")} |`),
  ].join("\n");
}

function family(h: Heldout) {
  const fams = Object.keys(h.byFamily.shipped).sort();
  return [
    "| Request family | One agent | Harness v0 | Shipped |",
    "|---|--:|--:|--:|",
    ...fams.map((f) => `| ${f} | ${pct(h.byFamily.single_agent[f], 0)} | ${pct(h.byFamily.harness_v0[f], 0)} | ${pct(h.byFamily.shipped[f], 0)} |`),
  ].join("\n");
}

export function renderReadme() {
  const h = readJson<Heldout>("results/heldout.json");
  const dev = readJson<Dev>("results/dev.json");
  const shipped = readJson<Record<string, unknown>>("configs/shipped.json");
  const s = h.summaries;
  const vars: Record<string, string> = {
    scoreboard: scoreboard(h),
    ablations: ablations(h),
    climb: climb(dev),
    moves: moves(h),
    claims: claims(h),
    claimsHeld: `${h.claims.filter((c) => c.held).length}/${h.claims.length}`,
    trajectory: trajectory(h),
    attribution: attributionTable(h),
    family: family(h),
    apps: String(h.apps),
    devApps: String(dev.apps),
    accShipped: pct(s.shipped.acceptance),
    accSingle: pct(s.single_agent.acceptance),
    accV0: pct(s.harness_v0.acceptance),
    costShipped: usd(s.shipped.costPerApp),
    costSingle: usd(s.single_agent.costPerApp),
    hitShipped: pct(s.shipped.cacheHitRate, 0),
    violSingle: pct(s.single_agent.violationRate),
    shippedConfig: "```json\n" + JSON.stringify(shipped, null, 2) + "\n```",
    lock: `dev results ${h.lock.devHash}, shipped config ${h.lock.shippedHash}`,
  };
  let t = readFileSync(P("docs/README.template.md"), "utf8");
  for (const [k, v] of Object.entries(vars)) t = t.replaceAll(`{{${k}}}`, v);
  const left = t.match(/{{\w+}}/g);
  if (left) throw new Error(`unfilled placeholders: ${left.join(", ")}`);
  writeFileSync(P("README.md"), t);
}

/** Trimmed traces of a few held-out builds for the console. */
export function showcase(named: Record<string, BuildResult[]>, ids: string[]) {
  const pick = (rs: BuildResult[]) =>
    rs.filter((r) => ids.includes(r.requestId)).map((r) => ({
      requestId: r.requestId, family: r.family, design: r.design, accepted: r.accepted, grade: r.grade, costUsd: r.costUsd,
      leadSeconds: r.leadSeconds, agentSeconds: r.agentSeconds, cacheHitRate: r.cacheHitRate, questions: r.questions, wrongAtEnd: r.wrongAtEnd,
      sessions: r.sessions.map((s) => ({ ...s, ops: s.ops.map((o) => ({ ...o, label: o.label.slice(0, 80) })) })),
      events: r.events,
    }));
  return Object.fromEntries(["single_agent", "harness_v0", "shipped"].map((d) => [d, pick(named[d])]));
}

export function writeConsoleData() {
  const h = readJson<Heldout>("results/heldout.json");
  const dev = readJson<Dev>("results/dev.json");
  const traces = readJson<Record<string, { requestId: string }[]>>("results/traces.json");
  const ids = new Set(Object.values(traces).flatMap((rs) => rs.map((r) => r.requestId)));
  const requests: Record<string, string> = {};
  for (const id of ids) {
    const seed = Number(id.match(/^s(\d+)-/)![1]);
    requests[id] = makeRequests(seed, Number(id.slice(-3)) + 1).find((r) => r.id === id)!.text;
  }
  mkdirSync(P("web/public/data/"), { recursive: true });
  writeFileSync(P("web/public/data/report.json"), JSON.stringify({ heldout: h, dev: { apps: dev.apps, hillclimb: { gate: dev.hillclimb.gate } }, traces, requests }) + "\n");
}
