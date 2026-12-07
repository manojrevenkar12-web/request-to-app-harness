import type { Summary } from "../../data/types";
import { DESIGN_LABEL, pct, usd } from "../../lib/format";

const ORDER = ["single_agent", "single_agent_cached", "pipeline_v0", "harness_v0", "mean_rule_final", "shipped"];

export function Scoreboard({ summaries, apps }: { summaries: Record<string, Summary>; apps: number }) {
  const best = summaries.shipped;
  return (
    <section aria-labelledby="sb-title" className="block">
      <h2 id="sb-title">Designs on {apps} held-out requests</h2>
      <p className="muted">Same requests, same provider errors, same model luck for every row.</p>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>Design</th>
              <th className="num">Accepted</th>
              <th className="num">Violations</th>
              <th className="num">Broken</th>
              <th className="num">Cost per app</th>
              <th className="num">From cache</th>
              <th className="num">Agent min p50</th>
            </tr>
          </thead>
          <tbody>
            {ORDER.filter((k) => summaries[k]).map((k) => {
              const s = summaries[k];
              return (
                <tr key={k} className={s === best ? "row--shipped" : undefined}>
                  <td>{DESIGN_LABEL[k]}</td>
                  <td className="num">
                    <span className="meter" aria-hidden>
                      <span style={{ width: pct(s.acceptance) }} />
                    </span>
                    {pct(s.acceptance, 1)}
                  </td>
                  <td className="num">{pct(s.violationRate, 1)}</td>
                  <td className="num">{pct(s.brokenRate, 1)}</td>
                  <td className="num">{usd(s.costPerApp)}</td>
                  <td className="num">{pct(s.cacheHitRate)}</td>
                  <td className="num">{s.agentP50Min.toFixed(1)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
