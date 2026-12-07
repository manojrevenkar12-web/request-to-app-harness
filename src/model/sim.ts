// A simulated LLM provider with the mechanics that decide an agent harness's quality,
// latency and cost: prompt-prefix caching with explicit breakpoints and a TTL, prefill
// and decode speed, per-token prices, context-window limits, and accuracy that falls
// when the facts a decision needs are missing, buried mid-context or drowned in noise.

import { coin } from "../world/rng.ts";
import type { Slot } from "../world/requests.ts";

export type Tier = "fast" | "strong";

export interface TierSpec {
  skill: number; // logit of a clean, well-grounded decision
  inPerMTok: number; // USD
  outPerMTok: number;
  prefillTps: number; // uncached prompt tokens per second
  decodeTps: number;
  window: number;
}

export const TIERS: Record<Tier, TierSpec> = {
  fast: { skill: 3.1, inPerMTok: 1, outPerMTok: 5, prefillTps: 14000, decodeTps: 140, window: 200_000 },
  strong: { skill: 4.2, inPerMTok: 3, outPerMTok: 15, prefillTps: 6000, decodeTps: 65, window: 200_000 },
};

export const CACHE = { readMultiplier: 0.1, writeMultiplier: 1.25, ttlSeconds: 300, minTokens: 1024 };

export type SegmentKind = "header" | "system" | "tools" | "policy" | "doc" | "request" | "contract" | "notes" | "history";

export interface Segment {
  id: string; // content identity: same id, same bytes
  kind: SegmentKind;
  tokens: number;
  facts: string[];
}

export interface Prompt {
  segments: Segment[];
  /** indexes of segments that carry a cache breakpoint (cache_control) after them */
  breakpoints: number[];
}

export const promptTokens = (p: Prompt) => p.segments.reduce((a, s) => a + s.tokens, 0);

/** Provider-side prompt cache shared by every session of one organisation and tier. */
export class PromptCache {
  // prefix key -> when a write becomes readable (after the writing call's prefill) and when it expires
  private entries = new Map<string, { from: number; until: number }>();
  lookupAndWrite(tier: Tier, prompt: Prompt, now: number): { read: number; write: number } {
    const prefixes: { key: string; tokens: number }[] = [];
    let acc = 0;
    let key = tier;
    let bi = 0;
    const bps = [...prompt.breakpoints].sort((a, b) => a - b);
    for (let i = 0; i < prompt.segments.length && bi < bps.length; i++) {
      acc += prompt.segments[i].tokens;
      key += "|" + prompt.segments[i].id;
      if (i === bps[bi]) {
        prefixes.push({ key, tokens: acc });
        bi++;
      }
    }
    let read = 0;
    for (const p of prefixes) {
      const e = this.entries.get(p.key);
      if (e && e.from <= now && e.until >= now && p.tokens >= CACHE.minTokens) read = Math.max(read, p.tokens);
    }
    let write = 0;
    for (const p of prefixes) {
      const ready = now + 0.45 + p.tokens / TIERS[tier].prefillTps;
      if (p.tokens < CACHE.minTokens) continue;
      const e = this.entries.get(p.key);
      const hit = p.tokens <= read;
      // a hit refreshes the TTL; a concurrent request that missed writes its own copy
      this.entries.set(p.key, { from: hit && e ? e.from : Math.min(e && e.from <= now ? e.from : Infinity, ready), until: now + CACHE.ttlSeconds });
      if (!hit) write = Math.max(write, p.tokens - read);
    }
    return { read, write };
  }
}

export interface Usage {
  inputTokens: number; // all prompt tokens
  cacheRead: number;
  cacheWrite: number;
  outputTokens: number;
  costUsd: number;
  seconds: number;
}

export function priceCall(tier: Tier, total: number, read: number, write: number, out: number): Usage {
  const t = TIERS[tier];
  const plain = total - read - write;
  const costUsd =
    (plain * t.inPerMTok + read * t.inPerMTok * CACHE.readMultiplier + write * t.inPerMTok * CACHE.writeMultiplier + out * t.outPerMTok) / 1e6;
  const seconds = 0.45 + (plain + write) / t.prefillTps + read / (t.prefillTps * 12) + out / t.decodeTps;
  return { inputTokens: total, cacheRead: read, cacheWrite: write, outputTokens: out, costUsd, seconds };
}

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

export interface DecisionContext {
  tier: Tier;
  prompt: Prompt;
  /** probability that a still-wrong value gets fixed because an error message points at it */
  hint?: number;
}

/** Where a fact sits and how well the model recalls it from there (best of its copies). */
function recall(prompt: Prompt, fact: string, total: number): number | null {
  let acc = 0;
  let best: number | null = null;
  for (const s of prompt.segments) {
    if (s.facts.includes(fact)) {
      const mid = (acc + s.tokens / 2) / Math.max(total, 1);
      const middleness = 1 - Math.abs(2 * mid - 1); // 0 at either end, 1 in the middle
      const r = 1 - 0.45 * middleness * Math.min(1, total / 90_000);
      best = best === null ? r : Math.max(best, r);
    }
    acc += s.tokens;
  }
  return best;
}

export function decisionProbability(slot: Slot, ctx: DecisionContext): number {
  const total = promptTokens(ctx.prompt);
  const needed = new Set(slot.needs.map((n) => n.fact));
  let distractor = 0;
  for (const s of ctx.prompt.segments) {
    if ((s.kind === "doc" || s.kind === "history") && !s.facts.some((f) => needed.has(f))) distractor += s.tokens;
  }
  const noise = distractor / Math.max(total, 1);
  const logit = TIERS[ctx.tier].skill - slot.difficulty - 1.1 * noise * Math.log2(1 + total / 12_000);
  let p = sigmoid(logit);
  for (const need of slot.needs) {
    const r = recall(ctx.prompt, need.fact, total);
    p *= r === null ? need.fallback : r + (1 - r) * need.fallback;
  }
  if (ctx.hint !== undefined) p = 1 - (1 - p) * (1 - ctx.hint);
  return Math.min(1, Math.max(0, p));
}

/**
 * The model decides one slot. The draw is keyed by request, slot and attempt, so two
 * harnesses facing the same decision share the same luck and differ only in context.
 */
export function decide(seed: number, requestId: string, slot: Slot, attempt: number, ctx: DecisionContext): { value: Slot["truth"]; p: number } {
  const p = decisionProbability(slot, ctx);
  const u = coin(seed, requestId, slot.id, "decide", attempt);
  return { value: u < p ? slot.truth : slot.wrong, p };
}
