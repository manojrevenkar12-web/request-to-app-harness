// A discrete-event runtime for long-running agent sessions. Each session is a generator
// that yields operations (a model call, a tool run, a wait on a person); the runtime
// always advances the session whose clock is earliest, so parallel sessions share the
// provider's prompt cache and rate limits in time order. Provider errors are retried
// with backoff; a crashed worker resumes from its checkpoint or restarts the session.

import { coin } from "../world/rng.ts";
import { PromptCache, priceCall, promptTokens, type Prompt, type Tier, type Usage } from "../model/sim.ts";

export type Op =
  | { type: "model"; tier: Tier; prompt: Prompt; out: number; label: string }
  | { type: "tool"; seconds: number; label: string }
  | { type: "human"; seconds: number; label: string };

export interface OpResult {
  now: number;
  usage?: Usage;
}

export interface OpTrace {
  type: Op["type"];
  label: string;
  t0: number;
  t1: number;
  tier?: Tier;
  input?: number;
  cacheRead?: number;
  cacheWrite?: number;
  output?: number;
  costUsd?: number;
  error?: string;
}

export interface SessionTrace {
  name: string;
  role: string;
  tier: Tier;
  start: number;
  end: number;
  ops: OpTrace[];
  retries: number;
  crashes: number;
  restarts: number;
}

export type SessionGen = Generator<Op, void, OpResult>;

export interface SessionSpec {
  name: string;
  role: string;
  tier: Tier;
  start: number;
  make: () => SessionGen;
}

export const RELIABILITY = { rateLimitBase: 0.006, rateLimitPerPeer: 0.014, overloaded: 0.006, timeoutPer100k: 0.012, crashPerCall: 0.0035, maxRetries: 6, restartSeconds: 20 };

export interface RunTotals {
  costUsd: number;
  inputTokens: number;
  cacheRead: number;
  cacheWrite: number;
  outputTokens: number;
  modelCalls: number;
  retries: number;
  crashes: number;
  restarts: number;
  humanSeconds: number;
  wastedUsd: number; // spent on work a restart threw away
}

export class Runtime {
  readonly caches: Record<Tier, PromptCache> = { fast: new PromptCache(), strong: new PromptCache() };
  readonly traces: SessionTrace[] = [];
  readonly totals: RunTotals = { costUsd: 0, inputTokens: 0, cacheRead: 0, cacheWrite: 0, outputTokens: 0, modelCalls: 0, retries: 0, crashes: 0, restarts: 0, humanSeconds: 0, wastedUsd: 0 };

  constructor(private seed: number, private requestId: string, private checkpoint: boolean) {}

  /** Run sessions to completion; returns the time the last one ends. */
  run(specs: SessionSpec[]): number {
    interface Live { spec: SessionSpec; gen: SessionGen; clock: number; pending: Op | null; done: boolean; trace: SessionTrace; opIndex: number; spentSinceStart: number }
    const live: Live[] = specs.map((spec) => {
      const trace: SessionTrace = { name: spec.name, role: spec.role, tier: spec.tier, start: spec.start, end: spec.start, ops: [], retries: 0, crashes: 0, restarts: 0 };
      this.traces.push(trace);
      return { spec, gen: spec.make(), clock: spec.start, pending: null, done: false, trace, opIndex: 0, spentSinceStart: 0 };
    });
    for (const l of live) {
      const first = l.gen.next({ now: l.clock });
      if (first.done) l.done = true;
      else l.pending = first.value;
    }
    for (;;) {
      const active = live.filter((l) => !l.done);
      if (!active.length) break;
      const cur = active.reduce((a, b) => (b.clock < a.clock ? b : a));
      const op = cur.pending!;
      const peers = live.filter((l) => !l.done && l.spec.start <= cur.clock).length;
      const result = this.execute(cur, op, peers);
      if (result === "restart") {
        cur.gen = cur.spec.make();
        const first = cur.gen.next({ now: cur.clock });
        if (first.done) {
          cur.done = true;
          cur.trace.end = cur.clock;
        } else cur.pending = first.value;
        continue;
      }
      const nxt = cur.gen.next(result);
      if (nxt.done) {
        cur.done = true;
        cur.trace.end = cur.clock;
      } else cur.pending = nxt.value;
    }
    return Math.max(...live.map((l) => l.clock), 0);
  }

  private execute(
    l: { spec: SessionSpec; clock: number; trace: SessionTrace; opIndex: number; spentSinceStart: number },
    op: Op,
    peers: number,
  ): OpResult | "restart" {
    const idx = l.opIndex++;
    if (op.type !== "model") {
      const t0 = l.clock;
      l.clock += op.seconds;
      if (op.type === "human") this.totals.humanSeconds += op.seconds;
      l.trace.ops.push({ type: op.type, label: op.label, t0, t1: l.clock });
      return { now: l.clock };
    }
    const key = [this.requestId, l.spec.name, idx];
    for (let attempt = 0; ; attempt++) {
      const total = promptTokens(op.prompt);
      const u = coin(this.seed, ...key, "err", attempt);
      const pRate = RELIABILITY.rateLimitBase + RELIABILITY.rateLimitPerPeer * Math.max(0, peers - 1);
      const pOver = RELIABILITY.overloaded;
      const pTimeout = (RELIABILITY.timeoutPer100k * total) / 100_000;
      let error: string | null = null;
      let lost = 0;
      if (attempt < RELIABILITY.maxRetries) {
        if (u < pRate) [error, lost] = ["429 rate_limited", 0.3];
        else if (u < pRate + pOver) [error, lost] = ["529 overloaded", 2];
        else if (u < pRate + pOver + pTimeout) [error, lost] = ["timeout", 90];
      }
      if (error) {
        const backoff = Math.min(60, 2 ** attempt) * (0.5 + coin(this.seed, ...key, "jitter", attempt));
        l.trace.ops.push({ type: "model", label: `${op.label} (retry)`, t0: l.clock, t1: l.clock + lost, tier: op.tier, error });
        l.clock += lost + backoff;
        l.trace.retries++;
        this.totals.retries++;
        continue;
      }
      const { read, write } = this.caches[op.tier].lookupAndWrite(op.tier, op.prompt, l.clock);
      const usage = priceCall(op.tier, total, read, write, op.out);
      const t0 = l.clock;
      l.clock += usage.seconds;
      this.account(usage);
      l.spentSinceStart += usage.costUsd;
      l.trace.ops.push({ type: "model", label: op.label, t0, t1: l.clock, tier: op.tier, input: total, cacheRead: read, cacheWrite: write, output: op.out, costUsd: usage.costUsd });
      const crashed = coin(this.seed, ...key, "crash", l.trace.crashes) < RELIABILITY.crashPerCall;
      if (crashed && l.trace.crashes < 3) {
        l.trace.crashes++;
        this.totals.crashes++;
        l.trace.ops.push({ type: "tool", label: "worker lost", t0: l.clock, t1: l.clock + RELIABILITY.restartSeconds, error: "crash" });
        l.clock += RELIABILITY.restartSeconds;
        if (!this.checkpoint) {
          // without a checkpoint the session starts over; everything it spent is wasted
          this.totals.wastedUsd += l.spentSinceStart;
          l.spentSinceStart = 0;
          l.trace.restarts++;
          this.totals.restarts++;
          return "restart";
        }
        // with a checkpoint only the in-flight call is repeated
        this.totals.wastedUsd += usage.costUsd;
        continue;
      }
      return { now: l.clock, usage };
    }
  }

  private account(u: Usage) {
    const t = this.totals;
    t.costUsd += u.costUsd;
    t.inputTokens += u.inputTokens;
    t.cacheRead += u.cacheRead;
    t.cacheWrite += u.cacheWrite;
    t.outputTokens += u.outputTokens;
    t.modelCalls++;
  }
}
