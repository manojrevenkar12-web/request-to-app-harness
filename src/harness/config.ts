// Every harness behaviour is a setting here, so a design is a config and the eval suite
// can compare and hillclimb configs without code changes.

import type { Tier } from "../model/sim.ts";

export interface HarnessConfig {
  name: string;
  /** one long session that does everything, or staged specialist sessions */
  topology: "single" | "staged";
  /** builder sessions run at the same time (staged only) */
  parallelBuilders: boolean;
  /** an architect pins joins and decisions in a contract every builder reads (staged only) */
  contract: boolean;
  /** cache_aware: stable blocks first with breakpoints; volatile_first: a timestamp header ahead of everything; none: no cache_control */
  layout: "cache_aware" | "volatile_first" | "none";
  /** fire one builder first so the shared prefix is cached before fan-out */
  warmCache: boolean;
  retrieval: "full_dump" | "targeted";
  /** documents retrieved per session when targeted */
  retrievalK: number;
  /** pinned: summary plus a ledger of decisions; naive: free-text summary only; truncate: drop oldest turns */
  compaction: "pinned" | "naive" | "truncate";
  compactAt: number; // tokens of history that trigger compaction
  fixBudget: number; // fix rounds after failed tests
  testDepth: 1 | 2; // 2 adds example-based checks from the approved proposal
  testShards: number; // sandbox test suites split across this many runners
  clarifyThreshold: number; // ask the requester when the ambiguity score exceeds this
  policyGate: boolean; // policy-as-code check on masks and write approvals
  reviewer: boolean; // a model reviews compliance for what the catalogue misses
  checkpoint: boolean; // resume a crashed session from its last turn instead of restarting
  tiers: { proposal: Tier; architect: Tier; builder: Tier; reviewer: Tier; single: Tier };
}

export const BASE: HarnessConfig = {
  name: "harness",
  topology: "staged",
  parallelBuilders: true,
  contract: true,
  layout: "cache_aware",
  warmCache: true,
  retrieval: "targeted",
  retrievalK: 4,
  compaction: "pinned",
  compactAt: 24_000,
  fixBudget: 1,
  testDepth: 1,
  testShards: 1,
  clarifyThreshold: 0.7,
  policyGate: true,
  reviewer: true,
  checkpoint: true,
  tiers: { proposal: "strong", architect: "strong", builder: "fast", reviewer: "strong", single: "strong" },
};

export function withOverrides(base: HarnessConfig, o: Partial<HarnessConfig> & { name: string }): HarnessConfig {
  return { ...base, ...o, tiers: { ...base.tiers, ...(o.tiers ?? {}) } };
}
