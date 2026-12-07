// Builds one app from one plain-language request under one harness config: proposal,
// contract, builders (sequential or parallel), integration tests with fix loops,
// compliance gate and review, deploy. Agents fill slots; code executes and grades.

import { catalogueLabelsPii, generateTables, type SystemId, type Tables } from "../world/estate.ts";
import { coin } from "../world/rng.ts";
import { truthValues, type Request, type Slot, type SlotValue } from "../world/requests.ts";
import { grade, type Grade } from "../world/spec.ts";
import { decide, decisionProbability, promptTokens, type Segment, type Tier } from "../model/sim.ts";
import type { HarnessConfig } from "./config.ts";
import { ALL_DOCS, TOKENS, layout, retrieve, type Doc } from "./context.ts";
import { Runtime, type OpResult, type SessionGen, type SessionSpec, type SessionTrace, type RunTotals } from "./runtime.ts";

export interface BuildEvent {
  t: number;
  stage: string;
  kind: "decide" | "ask" | "detect" | "fix" | "gate" | "review" | "forgot" | "compact" | "deploy";
  slot?: string;
  ok?: boolean;
  detail?: string;
}

class BuildState {
  values: Record<string, SlotValue> = {};
  origin: Record<string, string> = {};
  attempts: Record<string, number> = {};
  questions = 0;
  unneededQuestions = 0;
  events: BuildEvent[] = [];
  proposal: Segment | null = null;
  contract: Segment | null = null;
  constructor(readonly req: Request, readonly cfg: HarnessConfig) {}
  slot(id: string): Slot {
    return this.req.slots.find((s) => s.id === id)!;
  }
}

const HISTORY = { assistant: 650, toolAck: 220, testOut: [0, 4000, 6000], fileReads: 3000, summary: 1400 };

/** One agent session's context and the turns it takes. */
class Agent {
  history: Segment[] = [];
  ledger = new Map<string, true>(); // pinned facts that survive compaction
  decided = new Set<string>();
  now = 0;
  turn = 0;
  constructor(
    readonly st: BuildState,
    readonly role: string,
    readonly tier: Tier,
    readonly docs: Doc[],
    readonly policy: boolean,
    readonly toolsTokens: number,
    readonly upstream: Segment | null,
    /** facts the agent holds by construction, e.g. the architect authoring the contract */
    readonly implicit: string[] = [],
  ) {}

  private notes(): Segment | null {
    if (this.st.cfg.compaction !== "pinned" || !this.ledger.size) return null;
    const facts = [...this.ledger.keys()];
    return { id: `notes:${this.role}:${facts.length}:${facts.join(",").length}`, kind: "notes", tokens: 120 + 40 * facts.length, facts };
  }

  prompt() {
    return layout(this.st.cfg, {
      role: this.role, toolsTokens: this.toolsTokens, policy: this.policy, docs: this.docs, request: this.st.req,
      contract: this.upstream, notes: this.notes(), history: this.history, now: this.now,
    });
  }

  historyTokens() {
    return this.history.reduce((a, s) => a + s.tokens, 0);
  }

  knows(fact: string) {
    return this.ledger.has(fact) || this.history.some((s) => s.facts.includes(fact)) || (this.upstream?.facts.includes(fact) ?? false);
  }

  /** A model turn: call, then append its output and the tool result to history. */
  *call(label: string, out: number, resultTokens: number, facts: string[] = []): SessionGen {
    const res: OpResult = yield { type: "model", tier: this.tier, prompt: this.prompt(), out, label };
    this.now = res.now;
    this.history.push({ id: `h:${this.role}:${this.turn++}`, kind: "history", tokens: out + resultTokens, facts });
    if (this.st.cfg.compaction === "pinned") for (const f of facts) if (f.startsWith("decided:") || f.startsWith("clarify:")) this.ledger.set(f, true);
    yield* this.compactIfNeeded();
  }

  *wait(type: "tool" | "human", seconds: number, label: string): SessionGen {
    const res: OpResult = yield { type, seconds, label };
    this.now = res.now;
  }

  *compactIfNeeded(): SessionGen {
    const cfg = this.st.cfg;
    if (this.historyTokens() <= cfg.compactAt) return;
    const facts = this.history.flatMap((s) => s.facts);
    if (cfg.compaction === "truncate") {
      let total = this.historyTokens();
      while (this.history.length > 1 && total > cfg.compactAt * 0.6) total -= this.history.shift()!.tokens;
    } else {
      const res: OpResult = yield { type: "model", tier: this.tier, prompt: this.prompt(), out: HISTORY.summary, label: "compact context" };
      this.now = res.now;
      const kept = cfg.compaction === "pinned" ? [] : facts.filter((f) => coin(this.st.req.seed, this.st.req.id, this.role, "summary", f, this.turn) < 0.6);
      this.history = [{ id: `h:${this.role}:${this.turn++}:summary`, kind: "history", tokens: HISTORY.summary, facts: kept }];
    }
    this.st.events.push({ t: this.now, stage: this.role, kind: "compact", detail: cfg.compaction });
  }

  /** Decide slots in batches; each batch is one turn that writes code or config. */
  *decideSlots(slots: Slot[], label: string): SessionGen {
    for (let i = 0; i < slots.length; i += 3) {
      const batch = slots.slice(i, i + 3);
      const prompt = this.prompt();
      for (const sl of batch) this.setValue(sl, prompt, undefined);
      yield* this.call(`${label} (${batch.map((s) => s.id).join(", ")})`, 900, HISTORY.toolAck, batch.map((s) => `decided:${s.id}`));
    }
    for (const sl of slots) this.decided.add(sl.id);
  }

  setValue(sl: Slot, prompt = this.prompt(), hint?: number) {
    const st = this.st;
    const a = (st.attempts[sl.id] = (st.attempts[sl.id] ?? -1) + 1);
    const ctx = { tier: this.tier, prompt: this.withClarify(prompt, sl), hint };
    const { value } = decide(st.req.seed, st.req.id, sl, a, ctx);
    st.values[sl.id] = value;
    st.origin[sl.id] = this.role;
    st.events.push({ t: this.now, stage: this.role, kind: hint === undefined ? "decide" : "fix", slot: sl.id, ok: value === sl.truth });
  }

  /** Clarification answers live in history or notes; the prompt carries them only if the agent still knows them. */
  private withClarify(prompt: ReturnType<Agent["prompt"]>, sl: Slot) {
    const own = sl.needs.map((n) => n.fact).filter((f) => this.implicit.includes(f));
    if (own.length) prompt = { ...prompt, segments: [...prompt.segments, { id: `own:${this.role}`, kind: "notes" as const, tokens: 30, facts: own }] };
    const f = `clarify:${sl.id}`;
    if (!sl.ambiguous || !this.knows(f)) return prompt;
    if (prompt.segments.some((s) => s.facts.includes(f))) return prompt;
    return { ...prompt, segments: [...prompt.segments, { id: `ans:${f}`, kind: "notes" as const, tokens: 40, facts: [f] }] };
  }

  /** Re-decide anything this agent decided but no longer remembers (lost in compaction). */
  *assemble(label: string): SessionGen {
    const forgotten = [...this.decided].filter((id) => !this.knows(`decided:${id}`));
    for (const id of forgotten) {
      // the agent re-derives a decision it no longer remembers; code written under the old
      // decision stays, so the app is only right if both derivations agree on the truth
      const sl = this.st.slot(id);
      const before = this.st.values[id];
      this.setValue(sl);
      const consistent = this.st.values[id] === before;
      if (!consistent) this.st.values[id] = sl.wrong;
      this.st.events.push({ t: this.now, stage: this.role, kind: "forgot", slot: id, ok: consistent && before === sl.truth });
    }
    yield* this.call(label, 700, HISTORY.toolAck);
  }
}

/** Code-writing turns that carry no slot decision: scaffolding, pagination, auth, UI. */
function* work(agent: Agent, label: string, turns: number): SessionGen {
  for (let i = 0; i < turns; i++) yield* agent.call(`${label} ${i + 1}/${turns}`, 1500, HISTORY.fileReads);
}

const TEST_DETECT: Record<string, [number, number]> = {
  interface: [0.8, 0.9], field: [0.5, 0.75], value: [0.6, 0.85], api_version: [0.95, 0.95], join: [0.88, 0.9], threshold: [0.3, 0.55], operator: [0.25, 0.45], mask: [0, 0], approval: [0, 0],
};
const FIX_HINT: Record<string, number> = { interface: 0.6, field: 0.35, value: 0.45, api_version: 0.95, join: 0.55, threshold: 0.3, operator: 0.35, mask: 0.95, approval: 0.95 };

function wrongSlots(st: BuildState, ids: string[]) {
  return ids.map((id) => st.slot(id)).filter((sl) => st.values[sl.id] !== sl.truth);
}

/** Run tests over `ids`, then fix what they catch, up to the fix budget. */
function* testAndFix(agent: Agent, ids: string[], stage: string, tool: string, kinds: Set<string>): SessionGen {
  const st = agent.st;
  const depth = st.cfg.testDepth;
  for (let round = 0; ; round++) {
    const shards = Math.max(1, st.cfg.testShards);
    yield* agent.wait("tool", (depth === 2 ? 70 : 35) / shards + 3 * (shards - 1), `${tool} (round ${round + 1})`);
    const caught = wrongSlots(st, ids).filter(
      (sl) => kinds.has(sl.kind) && coin(st.req.seed, st.req.id, sl.id, "detect", stage, round) < TEST_DETECT[sl.kind][depth - 1],
    );
    for (const sl of caught) st.events.push({ t: agent.now, stage, kind: "detect", slot: sl.id });
    yield* agent.call(`read ${tool} results`, 300, HISTORY.testOut[depth], []);
    if (!caught.length || round >= st.cfg.fixBudget) return;
    const prompt = agent.prompt();
    for (const sl of caught) agent.setValue(sl, prompt, FIX_HINT[sl.kind]);
    yield* agent.call(`fix ${caught.map((s) => s.id).join(", ")}`, 900, HISTORY.toolAck, caught.map((s) => `decided:${s.id}`));
  }
}

/** Ask the requester when the agent judges a threshold ambiguous. */
function* clarify(agent: Agent, slots: Slot[], stage: string): SessionGen {
  const st = agent.st;
  const asked: Slot[] = [];
  for (const sl of slots.filter((s) => s.kind === "threshold")) {
    const u = coin(st.req.seed, st.req.id, sl.id, "ambiguity");
    const score = (sl.ambiguous ? 0.72 : 0.3) + (u - 0.5) * 0.6;
    if (score > st.cfg.clarifyThreshold) asked.push(sl);
  }
  if (!asked.length) return;
  st.questions += asked.length;
  st.unneededQuestions += asked.filter((s) => !s.ambiguous).length;
  for (const sl of asked) st.events.push({ t: agent.now, stage, kind: "ask", slot: sl.id, ok: !!sl.ambiguous });
  yield* agent.call("ask the requester", 260, 0);
  const minutes = 8 + 30 * coin(st.req.seed, st.req.id, "answer-delay");
  yield* agent.wait("human", minutes * 60, "requester answers");
  yield* agent.call("read answer", 200, 120, asked.filter((s) => s.ambiguous).map((s) => `clarify:${s.id}`));
}

function slotsWhere(req: Request, f: (s: Slot) => boolean) {
  return req.slots.filter(f);
}

export interface BuildResult {
  requestId: string;
  family: string;
  design: string;
  grade: Grade;
  accepted: boolean;
  costUsd: number;
  leadSeconds: number; // request in to app deployed, including waits on people
  agentSeconds: number; // excluding waits on people
  totals: RunTotals;
  cacheHitRate: number;
  questions: number;
  unneededQuestions: number;
  wrongAtEnd: { slot: string; kind: string; origin: string }[];
  peakContext: number;
  sessions: SessionTrace[];
  events: BuildEvent[];
}

const tablesCache = new Map<number, Tables>();
function tablesFor(seed: number) {
  if (!tablesCache.has(seed)) tablesCache.set(seed, generateTables(seed));
  return tablesCache.get(seed)!;
}

export function buildApp(req: Request, cfg: HarnessConfig): BuildResult {
  const st = new BuildState(req, cfg);
  const rt = new Runtime(req.seed, req.id, cfg.checkpoint);
  let peak = 0;
  const track = (a: Agent) => {
    const p = a.prompt();
    peak = Math.max(peak, promptTokens(p));
  };
  let clock = 0;

  const proposalKinds = new Set(["threshold", "operator", "value"]);
  if (cfg.topology === "single") {
    const tier = cfg.tiers.single;
    const docs = cfg.retrieval === "full_dump" ? ALL_DOCS : retrieve(cfg, req, "single", req.slots, req.systems);
    const spec: SessionSpec = {
      name: "single-agent", role: "single", tier, start: 0,
      make: function* () {
        const a = new Agent(st, "single", tier, docs, true, TOKENS.toolsAll, null, ["contract"]);
        yield* a.call("plan the app", 800, 200);
        yield* clarify(a, req.slots, "single");
        for (const sys of req.systems) yield* work(a, `${sys} connector code`, 4);
        yield* a.decideSlots(req.slots, "write app");
        yield* work(a, "UI and action screens", 3);
        track(a);
        yield* testAndFix(a, req.slots.map((s) => s.id), "single", "unit + integration tests", new Set(Object.keys(TEST_DETECT)));
        // self-review for compliance inside the same context
        for (const sl of wrongSlots(st, req.slots.filter((s) => s.kind === "mask" || s.kind === "approval").map((s) => s.id))) {
          const p = decisionProbability(sl, { tier, prompt: a.prompt() });
          if (coin(req.seed, req.id, sl.id, "review") < p) {
            st.events.push({ t: a.now, stage: "single", kind: "review", slot: sl.id });
            a.setValue(sl, a.prompt(), FIX_HINT[sl.kind]);
          }
        }
        yield* a.call("self-review compliance", 700, HISTORY.toolAck);
        track(a);
        yield* a.assemble("assemble and deploy");
        yield* a.wait("tool", 45, "deploy");
      },
    };
    clock = rt.run([spec]);
  } else {
    // 1. proposal
    const propSlots = slotsWhere(req, (s) => proposalKinds.has(s.kind));
    let propFacts: string[] = [];
    clock = rt.run([{
      name: "proposal", role: "proposal", tier: cfg.tiers.proposal, start: 0,
      make: function* () {
        const docs = retrieve(cfg, req, "proposal", propSlots, req.systems);
        const a = new Agent(st, "proposal", cfg.tiers.proposal, docs, false, TOKENS.toolsRole, null);
        yield* a.call("read request, draft scope", 600, 200);
        yield* clarify(a, propSlots, "proposal");
        yield* a.decideSlots(propSlots, "decide filters");
        yield* a.assemble("write proposal");
        propFacts = req.slots.filter((s) => s.ambiguous && a.knows(`clarify:${s.id}`)).map((s) => `clarify:${s.id}`);
        track(a);
      },
    }]);
    st.proposal = { id: `proposal:${req.id}`, kind: "notes", tokens: 1300, facts: propFacts };

    // 2. contract
    const joinSlots = slotsWhere(req, (s) => s.kind === "join");
    const ifaceSlots = slotsWhere(req, (s) => s.kind === "interface");
    const holder: { architect: Agent | null } = { architect: null };
    if (cfg.contract) {
      const start = clock;
      clock = rt.run([{
        name: "architect", role: "architect", tier: cfg.tiers.architect, start,
        make: function* () {
          const docs = retrieve(cfg, req, "architect", joinSlots.length ? joinSlots : req.slots.filter((s) => s.kind === "field"), req.systems);
          const a = new Agent(st, "architect", cfg.tiers.architect, docs, false, TOKENS.toolsRole, st.proposal, ["contract"]);
          a.now = start;
          holder.architect = a;
          yield* a.call("design data flow", 700, 200);
          if (joinSlots.length) yield* a.decideSlots(joinSlots, "pin join keys");
          yield* a.decideSlots(ifaceSlots, "pin interfaces");
          yield* a.assemble("write contract");
          track(a);
        },
      }]);
      st.contract = { id: `contract:${req.id}`, kind: "contract", tokens: TOKENS.contract, facts: ["contract", ...st.proposal.facts] };
    }

    // 3. builders
    const builderKinds = new Set(["field", "mask", "approval", "api_version", ...(cfg.contract ? [] : ["interface"])]);
    const owned = (sys: SystemId) =>
      slotsWhere(req, (s) => s.system === sys && builderKinds.has(s.kind)).concat(
        cfg.contract ? [] : joinSlots.filter((j) => j.needs[0].fact.startsWith(`schema:${sys}.`)),
      );
    const systems = req.systems.filter((sys) => owned(sys).length);
    const builderStart = clock;
    const specs: SessionSpec[] = systems.map((sys) => ({
      name: `builder:${sys}`, role: `builder:${sys}`, tier: cfg.tiers.builder,
      start: 0,
      make: function* () {
        const mine = owned(sys);
        const docs = retrieve(cfg, req, `builder:${sys}`, mine, [sys]);
        const a = new Agent(st, `builder:${sys}`, cfg.tiers.builder, docs, true, TOKENS.toolsRole, cfg.contract ? st.contract : st.proposal);
        yield* a.call(`plan ${sys} connector`, 600, 200);
        yield* work(a, `${sys} connector code`, 4);
        yield* a.decideSlots(mine, `build ${sys} connector`);
        track(a);
        yield* testAndFix(a, mine.map((s) => s.id), `builder:${sys}`, `${sys} sandbox tests`, new Set(["field", "api_version", "join"]));
        yield* a.assemble(`commit ${sys} connector`);
      },
    }));
    specs.push({
      name: "builder:ui", role: "builder:ui", tier: cfg.tiers.builder, start: 0,
      make: function* () {
        const a = new Agent(st, "builder:ui", cfg.tiers.builder, [], false, TOKENS.toolsRole, cfg.contract ? st.contract : st.proposal);
        yield* a.call("plan screens", 600, 200);
        const mine = cfg.contract ? [] : ifaceSlots.filter((s) => s.system === null);
        if (mine.length) yield* a.decideSlots(mine, "guess the data shape");
        yield* work(a, "UI and action screens", 3);
        yield* testAndFix(a, ifaceSlots.filter((s) => s.system === null).map((s) => s.id), "builder:ui", "UI tests", new Set(["interface"]));
        yield* a.assemble("commit UI");
      },
    });
    if (cfg.parallelBuilders) {
      specs.forEach((s, i) => (s.start = builderStart + (cfg.warmCache && i > 0 ? 3 : 0)));
      clock = rt.run(specs);
    } else {
      for (const s of specs) {
        s.start = clock;
        clock = rt.run([s]);
      }
    }

    // 4. integration tests, fixed by the architect (or an integrator when there is no contract)
    const integrationIds = req.slots.filter((s) => s.kind !== "mask" && s.kind !== "approval").map((s) => s.id);
    const istart = clock;
    clock = rt.run([{
      name: "integration", role: "integration", tier: cfg.tiers.architect, start: istart,
      make: function* () {
        const docs = retrieve(cfg, req, "integration", req.slots.filter((s) => s.kind === "join" || s.kind === "field"), req.systems);
        const a = new Agent(st, "integration", cfg.tiers.architect, holder.architect?.docs ?? docs, false, TOKENS.toolsRole, st.contract ?? st.proposal);
        a.now = istart;
        yield* testAndFix(a, integrationIds, "integration", "end-to-end tests on sample data", new Set(Object.keys(TEST_DETECT)));
        track(a);
      },
    }]);

    // 5. compliance: policy-as-code gate, then a reviewer for what the catalogue misses
    const compIds = req.slots.filter((s) => s.kind === "mask" || s.kind === "approval").map((s) => s.id);
    const cstart = clock;
    clock = rt.run([{
      name: "compliance", role: "compliance", tier: cfg.tiers.reviewer, start: cstart,
      make: function* () {
        const outEntities = req.entities;
        const docs = ALL_DOCS.filter((d) => outEntities.some((e) => d.id === `schema:${e}`));
        const a = new Agent(st, "compliance", cfg.tiers.reviewer, docs, true, TOKENS.toolsRole, st.contract ?? st.proposal);
        a.now = cstart;
        const flagged: Slot[] = [];
        if (cfg.policyGate) {
          yield* a.wait("tool", 4, "policy-as-code gate");
          for (const sl of wrongSlots(st, compIds)) {
            const [sys, ent] = sl.needs.find((n) => n.fact.startsWith("schema:"))?.fact.slice(7).split(".") ?? [];
            const fieldSlotId = sl.id.replace(/^m_/, "f_");
            const field = st.values[fieldSlotId] as string | undefined;
            const labelled = sl.kind === "approval" || (sys && field ? catalogueLabelsPii(req.seed, sys as SystemId, ent, field) : false);
            if (labelled) {
              flagged.push(sl);
              st.events.push({ t: a.now, stage: "compliance", kind: "gate", slot: sl.id });
            }
          }
        }
        if (cfg.reviewer) {
          for (const sl of wrongSlots(st, compIds).filter((s) => !flagged.includes(s))) {
            const p = decisionProbability(sl, { tier: a.tier, prompt: a.prompt() });
            if (coin(req.seed, req.id, sl.id, "review") < p) {
              flagged.push(sl);
              st.events.push({ t: a.now, stage: "compliance", kind: "review", slot: sl.id });
            }
          }
          yield* a.call("review data exposure and writes", 800, 300);
        }
        if (flagged.length) {
          const prompt = a.prompt();
          for (const sl of flagged) a.setValue(sl, prompt, FIX_HINT[sl.kind]);
          yield* a.call("apply compliance fixes", 600, HISTORY.toolAck);
        }
        yield* a.wait("tool", 45, "deploy");
        track(a);
      },
    }]);
  }

  const g = grade(req.build(st.values), req.build(truthValues(req)), tablesFor(req.seed));
  const t = rt.totals;
  return {
    requestId: req.id,
    family: req.family,
    design: cfg.name,
    grade: g,
    accepted: g.accepted,
    costUsd: t.costUsd,
    leadSeconds: clock,
    agentSeconds: clock - t.humanSeconds,
    totals: t,
    cacheHitRate: t.inputTokens ? t.cacheRead / t.inputTokens : 0,
    questions: st.questions,
    unneededQuestions: st.unneededQuestions,
    wrongAtEnd: req.slots.filter((s) => st.values[s.id] !== s.truth).map((s) => ({ slot: s.id, kind: s.kind, origin: st.origin[s.id] ?? "none" })),
    peakContext: peak,
    sessions: rt.traces,
    events: st.events,
  };
}
