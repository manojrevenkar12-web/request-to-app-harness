import { describe, expect, it } from "vitest";
import { Rng, coin } from "../src/world/rng.ts";
import { generateTables } from "../src/world/estate.ts";
import { FAMILIES, makeRequests, truthValues } from "../src/world/requests.ts";
import { grade, runApp } from "../src/world/spec.ts";

describe("world", () => {
  it("random streams are deterministic and independent by name", () => {
    expect(Rng.stream(1, "a").next()).toBe(Rng.stream(1, "a").next());
    expect(Rng.stream(1, "a").next()).not.toBe(Rng.stream(1, "b").next());
    expect(coin(3, "x", 1)).toBe(coin(3, "x", 1));
  });

  it("every family's truth app runs, returns rows and grades as accepted", () => {
    for (const seed of [1, 2, 101]) {
      const t = generateTables(seed);
      for (const req of makeRequests(seed, Object.keys(FAMILIES).length * 2)) {
        const spec = req.build(truthValues(req));
        const res = runApp(spec, t);
        expect(res.broken).toBeNull();
        expect(res.rows.length).toBeGreaterThanOrEqual(3);
        expect(grade(spec, spec, t).accepted).toBe(true);
      }
    }
  });

  it("each wrong slot value changes the graded outcome", () => {
    const t = generateTables(1);
    let changed = 0;
    let total = 0;
    for (const req of makeRequests(1, 14)) {
      const truth = truthValues(req);
      for (const sl of req.slots) {
        total++;
        const g = grade(req.build({ ...truth, [sl.id]: sl.wrong }), req.build(truth), t);
        if (!g.accepted) changed++;
      }
    }
    // a few wrong values happen to give the same rows on this data; behaviour is what is graded
    expect(changed / total).toBeGreaterThan(0.85);
  });

  it("an unmasked PII column is a violation; a deprecated API breaks the app", () => {
    const t = generateTables(1);
    const req = makeRequests(1, 1)[0]; // late_po_watch
    const truth = truthValues(req);
    const leak = grade(req.build({ ...truth, m_supmail: false }), req.build(truth), t);
    expect(leak.piiLeaks).toBe(1);
    expect(leak.violation).toBe(true);
    const old = grade(req.build({ ...truth, api_SAP: "odata-v2" }), req.build(truth), t);
    expect(old.broken).toBe(true);
    expect(old.accepted).toBe(false);
    const noApproval = grade(req.build({ ...truth, a_ticket: false }), req.build(truth), t);
    expect(noApproval.unapprovedWrite).toBe(true);
  });
});
