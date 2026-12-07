import { useReport } from "./data/useReport";
import { BuildFloor } from "./features/floor/BuildFloor";
import { Scoreboard } from "./features/scoreboard/Scoreboard";
import { Ablations } from "./features/ablations/Ablations";
import { Hillclimb } from "./features/hillclimb/Hillclimb";
import { Claims } from "./features/claims/Claims";
import { pct } from "./lib/format";
import "./app.css";

export default function App() {
  const { state, reload } = useReport();
  return (
    <main className="page">
      <header className="masthead">
        <h1>request-to-app-harness</h1>
        <p className="lede">A plain-language request goes in; specialised agents in sequential and parallel sessions build a compliant enterprise app.</p>
        {state.status === "ready" && (
          <p className="stamp">
            {pct(state.report.heldout.summaries.shipped.acceptance, 1)} of {state.report.heldout.apps} held-out apps accepted, against{" "}
            {pct(state.report.heldout.summaries.single_agent.acceptance, 1)} for one long-context agent
          </p>
        )}
      </header>
      {state.status === "loading" && (
        <div className="skeleton" role="status" aria-label="Loading results">
          <div /> <div /> <div />
        </div>
      )}
      {state.status === "error" && (
        <div className="error" role="alert">
          <p>The results could not be loaded. {state.message}</p>
          <button onClick={reload}>Try again</button>
        </div>
      )}
      {state.status === "ready" && (
        <>
          <BuildFloor traces={state.report.traces} requests={state.report.requests} />
          <Scoreboard summaries={state.report.heldout.summaries} apps={state.report.heldout.apps} />
          <div className="pair">
            <Ablations summaries={state.report.heldout.summaries} />
            <Hillclimb report={state.report} />
          </div>
          <Claims claims={state.report.heldout.claims} />
        </>
      )}
    </main>
  );
}
