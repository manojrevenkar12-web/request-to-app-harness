export interface Interval { mean: number; lo: number; hi: number }

export interface Summary {
  design: string;
  apps: number;
  acceptance: number;
  violationRate: number;
  brokenRate: number;
  costPerApp: number;
  costPerAccepted: number;
  cacheHitRate: number;
  agentP50Min: number;
  agentP95Min: number;
  wastedUsdPer100: number;
  forgottenPerApp: number;
}

export interface Op {
  type: "model" | "tool" | "human";
  label: string;
  t0: number;
  t1: number;
  tier?: string;
  input?: number;
  cacheRead?: number;
  cacheWrite?: number;
  output?: number;
  costUsd?: number;
  error?: string;
}

export interface Session { name: string; role: string; tier: string; start: number; end: number; ops: Op[]; retries: number; crashes: number; restarts: number }

export interface BuildEvent { t: number; stage: string; kind: string; slot?: string; ok?: boolean }

export interface Trace {
  requestId: string;
  family: string;
  design: string;
  accepted: boolean;
  grade: { violation: boolean; broken: boolean; rowsExact: boolean; actionsExact: boolean; piiLeaks: number; unapprovedWrite: boolean };
  costUsd: number;
  leadSeconds: number;
  agentSeconds: number;
  cacheHitRate: number;
  questions: number;
  wrongAtEnd: { slot: string; kind: string; origin: string }[];
  sessions: Session[];
  events: BuildEvent[];
}

export interface Step { round: number; knob: string; from: unknown; to: unknown; delta: Interval; acceptanceDelta: number; costDelta: number; p95Ratio: number; passes: boolean; shipped: boolean; reason: string }

export interface Claim { id: string; text: string; held: boolean; observed: number; metric: string }

export interface Report {
  heldout: {
    apps: number;
    summaries: Record<string, Summary>;
    claims: Claim[];
    moves: Record<string, { knob: string; to: unknown; dev: Interval; heldout: Interval; hurt: boolean }[]>;
  };
  dev: { apps: number; hillclimb: { gate: { trail: Step[] } } };
  traces: Record<string, Trace[]>;
  requests: Record<string, string>;
}
