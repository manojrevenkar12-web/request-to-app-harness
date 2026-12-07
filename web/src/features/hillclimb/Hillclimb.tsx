import type { Report } from "../../data/types";

const knob = (k: string, from: unknown, to: unknown) => `${k} ${String(from)} → ${String(to)}`;

export function Hillclimb({ report }: { report: Report }) {
  const trail = report.dev.hillclimb.gate.trail;
  const shipped = trail.filter((s) => s.shipped);
  const refused = trail.filter((s) => !s.passes && s.delta.mean > 0.02).slice(0, 4);
  const rows = [...shipped.map((s) => ({ s, ok: true })), ...refused.map((s) => ({ s, ok: false }))].sort((a, b) => a.s.round - b.s.round);
  const max = Math.max(...rows.map((r) => r.s.delta.hi), 0.05);
  const x = (v: number) => `${((v + 0.05) / (max + 0.05)) * 100}%`;
  const moves = report.heldout.moves.gate;
  return (
    <section aria-labelledby="hc-title" className="block">
      <h2 id="hc-title">Hillclimbing the harness</h2>
      <p className="muted">
        One-knob moves on {report.dev.apps} dev requests. A move ships when the 95% lower bound on its gain clears zero, violations do not rise and p95 agent time stays within 1.2× of v0.
      </p>
      <ol className="climb">
        {rows.map(({ s, ok }) => (
          <li key={`${s.round}-${s.knob}-${String(s.to)}`} className={ok ? "climb__row" : "climb__row climb__row--refused"}>
            <span className="climb__round">Round {s.round}</span>
            <span className="climb__move">
              <code>{knob(s.knob, s.from, s.to)}</code>
              <span className="small muted">{ok ? "shipped" : s.reason}</span>
            </span>
            <span className="whisker" aria-label={`gain ${s.delta.mean.toFixed(3)}, interval ${s.delta.lo.toFixed(3)} to ${s.delta.hi.toFixed(3)}`}>
              <span className="whisker__zero" style={{ left: x(0) }} />
              <span className="whisker__ci" style={{ left: x(s.delta.lo), width: `calc(${x(s.delta.hi)} - ${x(s.delta.lo)})` }} />
              <span className="whisker__dot" style={{ left: x(s.delta.mean) }} />
            </span>
          </li>
        ))}
      </ol>
      <p className="small muted">
        On held-out, {moves.filter((m) => !m.hurt).length} of {moves.length} shipped moves still improved the objective.
      </p>
    </section>
  );
}
