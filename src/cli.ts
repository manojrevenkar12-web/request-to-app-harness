// Lab commands:
//   tsx src/cli.ts dev                  baselines + gated hillclimb on dev seeds
//   tsx src/cli.ts heldout [--force r]  one locked run on held-out seeds, checks claims
//   tsx src/cli.ts readme               README dashboard + console data from results
//   tsx src/cli.ts trace <request> [design]   one build's sessions and events as JSON

import { writeFileSync } from "node:fs";
import { buildApp } from "./harness/build.ts";
import { BASE, type HarnessConfig } from "./harness/config.ts";
import { readJson, root, suiteRequests, labConfig } from "./lab/eval.ts";
import { renderReadme, showcase, writeConsoleData } from "./lab/report.ts";
import { runDev, runHeldout, tidy } from "./lab/study.ts";
import { makeRequests } from "./world/requests.ts";

const [cmd, ...args] = process.argv.slice(2);

if (cmd === "dev") {
  const t0 = Date.now();
  const out = runDev();
  const s = Object.fromEntries(out.summaries.map((x) => [x.design, x]));
  console.log(`dev: ${out.apps} apps; harness_v0 ${(100 * s.harness_v0.acceptance).toFixed(1)}% -> shipped ${(100 * s.shipped.acceptance).toFixed(1)}% accepted (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
} else if (cmd === "heldout") {
  const fi = args.indexOf("--force");
  const { out, named } = runHeldout(fi >= 0 ? args[fi + 1] ?? "unspecified" : null);
  const lab = labConfig();
  const reqs = suiteRequests([lab.heldoutSeeds[0]], lab.requestsPerSeed);
  const ids = ["late_po_watch", "churn_watch", "new_joiners"].map((f) => reqs.find((r) => r.family === f)!.id);
  writeFileSync(new URL("results/traces.json", root), JSON.stringify(tidy(showcase(named, ids))) + "\n");
  for (const c of out.claims) console.log(`${c.held ? "HELD " : "MISS "} ${c.id}: ${c.observed.toFixed(4)}`);
} else if (cmd === "readme") {
  renderReadme();
  writeConsoleData();
  console.log("README.md and web/public/data/report.json written");
} else if (cmd === "trace") {
  const [id, name = "shipped"] = args;
  const seed = Number(id.match(/^s(\d+)-/)?.[1]);
  const req = makeRequests(seed, labConfig().requestsPerSeed).find((r) => r.id === id);
  if (!req) throw new Error(`no request ${id}`);
  const cfg: HarnessConfig = name === "harness_v0" ? BASE : readJson<HarnessConfig>("configs/shipped.json");
  const r = buildApp(req, cfg);
  console.log(JSON.stringify(tidy({ request: req.text, accepted: r.accepted, costUsd: r.costUsd, sessions: r.sessions, events: r.events }), null, 2));
} else {
  console.error("usage: tsx src/cli.ts dev | heldout [--force reason] | readme | trace <request-id> [design]");
  process.exit(2);
}
