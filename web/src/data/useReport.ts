import { useCallback, useEffect, useState } from "react";
import type { Report } from "./types";

export type ReportState = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; report: Report };

export function useReport(url = "data/report.json") {
  const [state, setState] = useState<ReportState>({ status: "loading" });
  const load = useCallback(() => {
    setState({ status: "loading" });
    fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error(`The results file returned ${r.status}. Run \`npx tsx src/cli.ts readme\` to generate it.`);
        return r.json() as Promise<Report>;
      })
      .then((report) => setState({ status: "ready", report }))
      .catch((e: Error) => setState({ status: "error", message: e.message }));
  }, [url]);
  useEffect(load, [load]);
  return { state, reload: load };
}
