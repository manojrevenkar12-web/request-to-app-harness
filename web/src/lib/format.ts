export const pct = (x: number, d = 0) => `${(100 * x).toFixed(d)}%`;
export const usd = (x: number) => `$${x.toFixed(2)}`;
export const mins = (s: number) => `${(s / 60).toFixed(1)} min`;
export const pts = (x: number) => `${x >= 0 ? "+" : "−"}${Math.abs(100 * x).toFixed(1)} pts`;
export const tokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

export const DESIGN_LABEL: Record<string, string> = {
  single_agent: "One agent",
  single_agent_cached: "One agent, cached",
  pipeline_v0: "Pipeline v0",
  harness_v0: "Harness v0",
  mean_rule_final: "Climbed on mean",
  shipped: "Shipped harness",
};

export const FAMILY_LABEL: Record<string, string> = {
  late_po_watch: "Late purchase orders",
  churn_watch: "Dropping usage",
  new_joiners: "New joiners",
  deal_risk: "Deals at risk",
  stale_incident: "Stale incidents",
  reorder: "Reorder stock",
  supplier_spend: "Supplier spend",
};
