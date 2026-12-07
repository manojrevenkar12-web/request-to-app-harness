import type { Summary } from "../../data/types";
import { pts, usd } from "../../lib/format";

const ROWS: [string, string][] = [
  ["full_estate_dump", "Whole estate in context"],
  ["no_clarifying_questions", "Never ask the requester"],
  ["no_policy_gate", "No policy-as-code gate"],
  ["no_reviewer", "No compliance reviewer"],
  ["no_contract", "No pinned contract"],
  ["naive_compaction", "Free-text compaction"],
  ["strong_builders", "Stronger builder model"],
  ["no_prompt_caching", "No cache breakpoints"],
  ["volatile_header_first", "Timestamp before cached blocks"],
  ["sequential_builders", "Builders one at a time"],
  ["no_checkpoint", "No checkpoints"],
];

export function Ablations({ summaries }: { summaries: Record<string, Summary> }) {
  const base = summaries.shipped;
  const scale = 0.15; // ±15 points spans the half-width
  return (
    <section aria-labelledby="ab-title" className="block">
      <h2 id="ab-title">What each part is worth</h2>
      <p className="muted">Remove one thing from the shipped harness and rerun the held-out requests.</p>
      <table className="ablations">
        <thead>
          <tr>
            <th>Removed</th>
            <th>Acceptance change</th>
            <th className="num">Violations</th>
            <th className="num">Cost per app</th>
            <th className="num">Agent min p50</th>
          </tr>
        </thead>
        <tbody>
          {ROWS.filter(([k]) => summaries[k]).map(([k, label]) => {
            const s = summaries[k];
            const d = s.acceptance - base.acceptance;
            const w = Math.min(Math.abs(d) / scale, 1) * 50;
            const costUp = s.costPerApp / base.costPerApp - 1;
            return (
              <tr key={k}>
                <td>{label}</td>
                <td>
                  <span className="diverge" aria-hidden>
                    <span className={d < 0 ? "diverge__bar neg" : "diverge__bar pos"} style={d < 0 ? { right: "50%", width: `${w}%` } : { left: "50%", width: `${w}%` }} />
                  </span>
                  <span className="diverge__label">{pts(d)}</span>
                </td>
                <td className="num">{(100 * s.violationRate).toFixed(1)}%</td>
                <td className="num">
                  {usd(s.costPerApp)} <span className="muted small">({costUp >= 0 ? "+" : "−"}{Math.abs(costUp * 100).toFixed(0)}%)</span>
                </td>
                <td className="num">{s.agentP50Min.toFixed(1)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
