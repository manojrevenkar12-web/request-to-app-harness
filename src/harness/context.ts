// What goes into a session's context and in which order. The ordering is the prompt-
// caching story: stable, shared blocks first with breakpoints after them; per-request
// blocks next; volatile history last.

import { ENTITIES, SYSTEMS, type SystemId } from "../world/estate.ts";
import { coin } from "../world/rng.ts";
import type { Request, Slot } from "../world/requests.ts";
import type { Prompt, Segment } from "../model/sim.ts";
import type { HarnessConfig } from "./config.ts";

export const TOKENS = { system: 2600, toolsRole: 4200, toolsAll: 9800, policy: 4000, glossary: 3000, schema: 2600, changelog: 1500, request: 220, contract: 1900, header: 60 };

export interface Doc {
  id: string; // e.g. schema:SAP.PurchaseOrder
  system: SystemId;
  tokens: number;
}

export const ALL_DOCS: Doc[] = [
  ...SYSTEMS.map((s) => ({ id: `glossary:${s}`, system: s, tokens: TOKENS.glossary })),
  ...ENTITIES.map((e) => ({ id: `schema:${e.system}.${e.name}`, system: e.system, tokens: TOKENS.schema })),
  ...SYSTEMS.map((s) => ({ id: `changelog:${s}`, system: s, tokens: TOKENS.changelog })),
];

export const docSegment = (d: Doc): Segment => ({ id: d.id, kind: "doc", tokens: d.tokens, facts: [d.id] });

/** Facts the slots need that live in retrievable documents. */
export function neededDocs(slots: Slot[]): Set<string> {
  const ids = new Set(ALL_DOCS.map((d) => d.id));
  const out = new Set<string>();
  for (const sl of slots) for (const n of sl.needs) if (ids.has(n.fact)) out.add(n.fact);
  return out;
}

/**
 * Targeted retrieval: score every document against the request for this session's
 * work and keep the top k. Needed documents score higher, with noise, so a small k
 * misses some and a large k drags in distractors.
 */
export function retrieve(cfg: HarnessConfig, req: Request, role: string, slots: Slot[], systems: SystemId[]): Doc[] {
  if (cfg.retrieval === "full_dump") return ALL_DOCS;
  const need = neededDocs(slots);
  const scored = ALL_DOCS.map((d) => {
    const u = coin(req.seed, req.id, role, "retrieve", d.id);
    const noise = (u - 0.5) * 2.2;
    const signal = need.has(d.id) ? 1.6 : systems.includes(d.system) ? 0.7 : 0;
    return { d, score: signal + noise };
  });
  scored.sort((a, b) => b.score - a.score);
  // stable order inside the prompt (alphabetical), so the cached prefix does not depend on scores
  return scored.slice(0, cfg.retrievalK).map((x) => x.d).sort((a, b) => a.id.localeCompare(b.id));
}

export interface ContextParts {
  role: string;
  toolsTokens: number;
  policy: boolean;
  docs: Doc[];
  request: Request;
  contract: Segment | null;
  notes: Segment | null;
  history: Segment[];
  now: number;
}

/** Assemble the prompt for one turn in the configured layout. */
export function layout(cfg: HarnessConfig, p: ContextParts): Prompt {
  const stable: Segment[] = [
    { id: `system:${p.role.split(":")[0]}:v3`, kind: "system", tokens: TOKENS.system, facts: [] },
    { id: `tools:${p.role.split(":")[0]}:${p.toolsTokens}`, kind: "tools", tokens: p.toolsTokens, facts: [] },
  ];
  if (p.policy) stable.push({ id: "policy:v12", kind: "policy", tokens: TOKENS.policy, facts: ["policy"] });
  const docs = p.docs.map(docSegment);
  const req: Segment = { id: `request:${p.request.id}`, kind: "request", tokens: TOKENS.request, facts: ["request"] };
  const perRequest = [req, ...(p.contract ? [p.contract] : []), ...(p.notes ? [p.notes] : [])];
  if (cfg.layout === "cache_aware") {
    const segments = [...stable, ...docs, ...perRequest, ...p.history];
    const bps = [stable.length - 1];
    if (docs.length) bps.push(stable.length + docs.length - 1);
    bps.push(stable.length + docs.length + perRequest.length - 1);
    if (p.history.length) bps.push(segments.length - 1); // rolling breakpoint on the latest turn
    // the task is restated at the end, after the long blocks, where recall is best
    segments.push({ id: `task:${p.request.id}:${p.history.length}`, kind: "request", tokens: 150, facts: ["request"] });
    return { segments, breakpoints: bps.slice(-4) };
  }
  const header: Segment = { id: `header:${p.request.id}:${p.now.toFixed(1)}`, kind: "header", tokens: TOKENS.header, facts: [] };
  // naive: a fresh header each turn, request first, docs in relevance order
  const segments = [header, req, ...stable, ...[...docs].reverse(), ...(p.contract ? [p.contract] : []), ...(p.notes ? [p.notes] : []), ...p.history];
  if (cfg.layout === "volatile_first") return { segments, breakpoints: [2 + stable.length - 1, segments.length - 1].slice(-4) };
  return { segments, breakpoints: [] };
}
