// A small HTTP service around the harness: submit a request from the simulated estate,
// get the proposal, the build trace and the graded outcome; scrape Prometheus metrics.
//
//   POST /requests  {"seed": 101, "index": 0}   build one request with the shipped config
//   GET  /requests/:id                          the stored result (sessions, events, grade)
//   GET  /report                                held-out summaries
//   GET  /metrics                               Prometheus text format
//   GET  /health

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { buildApp, type BuildResult } from "../harness/build.ts";
import { BASE, type HarnessConfig } from "../harness/config.ts";
import { makeRequests } from "../world/requests.ts";

const root = new URL("../../", import.meta.url);
const shippedPath = new URL("configs/shipped.json", root);
const config: HarnessConfig = existsSync(shippedPath) ? JSON.parse(readFileSync(shippedPath, "utf8")) : BASE;

const store = new Map<string, BuildResult & { text: string }>();
const counters = { apps_built_total: 0, apps_accepted_total: 0, compliance_violations_total: 0, cost_usd_total: 0, cache_read_tokens_total: 0, input_tokens_total: 0, provider_retries_total: 0, sessions_restarted_total: 0 };

function send(res: ServerResponse, status: number, body: unknown, type = "application/json") {
  res.writeHead(status, { "content-type": type });
  res.end(type === "application/json" ? JSON.stringify(body) : String(body));
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 10_000) throw new Error("body too large");
  }
  return raw ? JSON.parse(raw) : {};
}

export function handleBuild(seed: number, index: number) {
  if (!Number.isInteger(seed) || !Number.isInteger(index) || index < 0 || index > 999) throw new Error("seed and index must be integers, index 0-999");
  const req = makeRequests(seed, index + 1)[index];
  const r = buildApp(req, config);
  counters.apps_built_total++;
  counters.apps_accepted_total += r.accepted ? 1 : 0;
  counters.compliance_violations_total += r.grade.violation ? 1 : 0;
  counters.cost_usd_total += r.costUsd;
  counters.cache_read_tokens_total += r.totals.cacheRead;
  counters.input_tokens_total += r.totals.inputTokens;
  counters.provider_retries_total += r.totals.retries;
  counters.sessions_restarted_total += r.totals.restarts;
  store.set(req.id, { ...r, text: req.text });
  return { id: req.id, request: req.text, accepted: r.accepted, grade: r.grade, costUsd: r.costUsd, agentSeconds: r.agentSeconds, cacheHitRate: r.cacheHitRate, questions: r.questions, sessions: r.sessions.map((s) => ({ name: s.name, tier: s.tier, start: s.start, end: s.end, calls: s.ops.filter((o) => o.type === "model").length })) };
}

export function metricsText() {
  return Object.entries(counters).map(([k, v]) => `# TYPE harness_${k} counter\nharness_${k} ${v}`).join("\n") + "\n";
}

export const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { ok: true, config: config.name });
    if (req.method === "GET" && url.pathname === "/metrics") return send(res, 200, metricsText(), "text/plain; version=0.0.4");
    if (req.method === "GET" && url.pathname === "/report") {
      const p = new URL("results/heldout.json", root);
      return existsSync(p) ? send(res, 200, JSON.parse(readFileSync(p, "utf8")).summaries) : send(res, 404, { error: "run the held-out study first" });
    }
    if (req.method === "POST" && url.pathname === "/requests") {
      const body = await readBody(req);
      return send(res, 201, handleBuild(Number(body.seed ?? 101), Number(body.index ?? 0)));
    }
    const m = url.pathname.match(/^\/requests\/([\w-]+)$/);
    if (req.method === "GET" && m) {
      const r = store.get(m[1]);
      return r ? send(res, 200, r) : send(res, 404, { error: "not built yet" });
    }
    send(res, 404, { error: "not found" });
  } catch (e) {
    send(res, 400, { error: (e as Error).message });
  }
});

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop()!)) {
  const port = Number(process.env.PORT ?? 8080);
  server.listen(port, () => console.log(`harness service on :${port} (config ${config.name})`));
}
