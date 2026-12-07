import { motion, useReducedMotion } from "motion/react";
import { useMemo, useState } from "react";
import type { Op, Trace } from "../../data/types";
import { DESIGN_LABEL, FAMILY_LABEL, mins, pct, tokens, usd } from "../../lib/format";
import "./floor.css";

const DESIGNS = ["single_agent", "harness_v0", "shipped"] as const;

function why(t: Trace): string[] {
  const out: string[] = [];
  if (t.grade.broken) return ["Called a deprecated API, so the app fails in production"];
  if (!t.grade.rowsExact) out.push("Returned different rows from what the requester meant");
  if (!t.grade.actionsExact) out.push("Fired its write action on the wrong records");
  if (t.grade.piiLeaks) out.push("Showed PII unmasked");
  if (t.grade.unapprovedWrite) out.push("Writes without an approval step");
  return out;
}

function opClass(op: Op) {
  if (op.error) return "bar bar--fault";
  if (op.type === "human") return "bar bar--wait";
  if (op.type === "tool") return "bar bar--tool";
  return "bar bar--call";
}

function opText(lane: string, op: Op) {
  const secs = `${(op.t1 - op.t0).toFixed(1)} s`;
  if (op.error) return `${lane}: ${op.label}, ${op.error}`;
  if (op.type !== "model") return `${lane}: ${op.label}, ${secs}`;
  const cached = op.input ? op.cacheRead! / op.input : 0;
  return `${lane}: ${op.label}, ${secs}, ${tokens(op.input!)} prompt tokens (${pct(cached)} from cache), ${tokens(op.output!)} out, ${usd(op.costUsd!)}`;
}

export function BuildFloor({ traces, requests }: { traces: Record<string, Trace[]>; requests: Record<string, string> }) {
  const ids = traces.shipped?.map((t) => t.requestId) ?? [];
  const [requestId, setRequestId] = useState(ids[0]);
  const [design, setDesign] = useState<(typeof DESIGNS)[number]>("shipped");
  const [hover, setHover] = useState<string | null>(null);
  const reduce = useReducedMotion();

  const trace = traces[design]?.find((t) => t.requestId === requestId);
  // one time scale across designs for this request, so the lanes compare honestly
  const span = useMemo(
    () => Math.max(...DESIGNS.flatMap((d) => traces[d]?.filter((t) => t.requestId === requestId).map((t) => t.leadSeconds) ?? [0]), 1),
    [traces, requestId],
  );

  if (!ids.length || !trace) {
    return <p className="muted">No build traces in the results yet. Run the held-out study, then <code>npx tsx src/cli.ts readme</code>.</p>;
  }

  const calls = trace.sessions.flatMap((s) => s.ops).filter((o) => o.type === "model" && !o.error).length;
  const retries = trace.sessions.reduce((a, s) => a + s.retries, 0);
  const ticks = Array.from({ length: Math.floor(span / 60) + 1 }, (_, i) => i).filter((m) => (m * 60) / span < 0.9);
  const reasons = why(trace);

  return (
    <section className="floor" aria-labelledby="floor-title">
      <div className="floor__controls">
        <div role="group" aria-label="Request" className="seg">
          {ids.map((id) => (
            <button key={id} aria-pressed={id === requestId} onClick={() => setRequestId(id)}>
              {FAMILY_LABEL[traces.shipped.find((t) => t.requestId === id)!.family]}
            </button>
          ))}
        </div>
        <div role="group" aria-label="Design" className="seg">
          {DESIGNS.map((d) => (
            <button key={d} aria-pressed={d === design} onClick={() => setDesign(d)}>
              {DESIGN_LABEL[d]}
            </button>
          ))}
        </div>
      </div>

      <div className="floor__body">
        <div className="floor__chart">
          <h2 id="floor-title" className="sr-only">Sessions in time for this build</h2>
          {trace.sessions.map((s) => (
            <div className="lane" key={s.name}>
              <div className="lane__name">
                {s.name}
                <span className="lane__tier">{s.tier}</span>
              </div>
              <div className="lane__track">
                {s.ops.map((op, i) => {
                  const left = (op.t0 / span) * 100;
                  const width = Math.max(((op.t1 - op.t0) / span) * 100, 0.25);
                  const cached = op.type === "model" && op.input ? (op.cacheRead ?? 0) / op.input : 0;
                  const key = `${s.name}-${i}`;
                  return (
                    <motion.button
                      key={`${design}-${requestId}-${key}`}
                      className={opClass(op)}
                      style={{ left: `${left}%`, width: `${width}%`, ["--cached" as string]: `${cached * 100}%`, transformOrigin: "left center" }}
                      initial={reduce ? false : { scaleX: 0, opacity: 0 }}
                      animate={{ scaleX: 1, opacity: 1 }}
                      transition={{ duration: 0.22, delay: reduce ? 0 : (op.t0 / span) * 0.7, ease: [0.2, 0, 0, 1] }}
                      onMouseEnter={() => setHover(opText(s.name, op))}
                      onFocus={() => setHover(opText(s.name, op))}
                      onMouseLeave={() => setHover(null)}
                      onBlur={() => setHover(null)}
                      aria-label={opText(s.name, op)}
                    />
                  );
                })}
              </div>
            </div>
          ))}
          <div className="axis" aria-hidden>
            <div className="lane__name" />
            <div className="axis__track">
              {ticks.map((m) => (
                <span key={m} style={{ left: `${((m * 60) / span) * 100}%` }}>
                  {m}
                </span>
              ))}
              <span className="axis__unit">minutes</span>
            </div>
          </div>
          <p className="floor__hover small" aria-live="polite">
            {hover ?? "Point at a bar to see the call: tokens, how much came from the cache, cost."}
          </p>
          <ul className="legend small">
            <li><i className="sw sw--call" />Model call</li>
            <li><i className="sw sw--cached" />Share of the prompt read from cache</li>
            <li><i className="sw sw--tool" />Tests, gates, deploy</li>
            <li><i className="sw sw--wait" />Waiting on the requester</li>
            <li><i className="sw sw--fault" />Retry or crashed worker</li>
          </ul>
        </div>

        <aside className="ticket" aria-label="Request and outcome">
          <p className="ticket__request">“{requests[requestId]}”</p>
          <p className={trace.accepted ? "ticket__verdict good" : "ticket__verdict bad"}>{trace.accepted ? "Accepted" : "Not accepted"}</p>
          {!trace.accepted && (
            <ul className="ticket__why small">
              {reasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          )}
          <dl className="ticket__facts">
            <div><dt>Cost</dt><dd>{usd(trace.costUsd)}</dd></div>
            <div><dt>Agent time</dt><dd>{mins(trace.agentSeconds)}</dd></div>
            <div><dt>From cache</dt><dd>{pct(trace.cacheHitRate)}</dd></div>
            <div><dt>Model calls</dt><dd>{calls}</dd></div>
            <div><dt>Retries</dt><dd>{retries}</dd></div>
            <div><dt>Sessions</dt><dd>{trace.sessions.length}</dd></div>
          </dl>
          {trace.wrongAtEnd.length > 0 && (
            <>
              <h3 className="small">Decisions still wrong at deploy</h3>
              <ul className="ticket__wrong small">
                {trace.wrongAtEnd.map((w) => (
                  <li key={w.slot}>
                    <code>{w.slot}</code> {w.kind.replace("_", " ")}, set by {w.origin}
                  </li>
                ))}
              </ul>
            </>
          )}
        </aside>
      </div>
    </section>
  );
}
