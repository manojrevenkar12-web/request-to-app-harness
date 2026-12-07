import { describe, expect, it } from "vitest";
import { Runtime, type SessionGen } from "../src/harness/runtime.ts";
import { buildApp } from "../src/harness/build.ts";
import { BASE, withOverrides } from "../src/harness/config.ts";
import { makeRequests } from "../src/world/requests.ts";
import type { Prompt } from "../src/model/sim.ts";

const prompt: Prompt = { segments: [{ id: "sys", kind: "system", tokens: 4000, facts: [] }], breakpoints: [0] };

describe("runtime", () => {
  it("parallel sessions overlap in time; sequential ones add up", () => {
    const job = function* (): SessionGen {
      yield { type: "tool", seconds: 60, label: "work" };
    };
    const par = new Runtime(1, "r", true).run([0, 1, 2].map((i) => ({ name: `s${i}`, role: "x", tier: "fast" as const, start: 0, make: job })));
    expect(par).toBe(60);
    const rt = new Runtime(1, "r", true);
    let t = 0;
    for (let i = 0; i < 3; i++) t = rt.run([{ name: `s${i}`, role: "x", tier: "fast", start: t, make: job }]);
    expect(t).toBe(180);
  });

  it("retries provider errors and records them", () => {
    let retries = 0;
    for (let seed = 0; seed < 200; seed++) {
      const rt = new Runtime(seed, "r", true);
      rt.run([{ name: "s", role: "x", tier: "fast", start: 0, make: function* (): SessionGen { for (let i = 0; i < 5; i++) yield { type: "model", tier: "fast", prompt, out: 100, label: "call" }; } }]);
      retries += rt.totals.retries;
      expect(rt.totals.modelCalls).toBeGreaterThanOrEqual(5);
    }
    expect(retries).toBeGreaterThan(0);
  });

  it("without checkpoints a crash throws away the session's spend", () => {
    let wastedWith = 0;
    let wastedWithout = 0;
    for (let seed = 0; seed < 300; seed++) {
      for (const cp of [true, false]) {
        const rt = new Runtime(seed, "r", cp);
        rt.run([{ name: "s", role: "x", tier: "strong", start: 0, make: function* (): SessionGen { for (let i = 0; i < 20; i++) yield { type: "model", tier: "strong", prompt, out: 300, label: "call" }; } }]);
        if (cp) wastedWith += rt.totals.wastedUsd;
        else wastedWithout += rt.totals.wastedUsd;
      }
    }
    expect(wastedWithout).toBeGreaterThan(2 * wastedWith);
  });
});

describe("build", () => {
  const reqs = makeRequests(3, 14);

  it("is deterministic for the same request and config", () => {
    const a = buildApp(reqs[0], BASE);
    const b = buildApp(reqs[0], BASE);
    expect(a.costUsd).toBe(b.costUsd);
    expect(a.accepted).toBe(b.accepted);
    expect(a.leadSeconds).toBe(b.leadSeconds);
  });

  it("the policy gate never lets a write without approval reach production", () => {
    for (const r of reqs) expect(buildApp(r, BASE).grade.unapprovedWrite).toBe(false);
  });

  it("parallel builders finish sooner than sequential ones with the same decisions", () => {
    const seq = withOverrides(BASE, { name: "seq", parallelBuilders: false });
    let par = 0;
    let s = 0;
    for (const r of reqs) {
      const a = buildApp(r, BASE);
      const b = buildApp(r, seq);
      par += a.agentSeconds;
      s += b.agentSeconds;
    }
    expect(par).toBeLessThan(s);
  });

  it("the staged harness accepts more apps than one long-context agent, for less", () => {
    const single = withOverrides(BASE, { name: "single", topology: "single", retrieval: "full_dump", layout: "none", compaction: "truncate", compactAt: 40000 });
    const h = reqs.map((r) => buildApp(r, BASE));
    const s = reqs.map((r) => buildApp(r, single));
    expect(h.filter((x) => x.accepted).length).toBeGreaterThan(s.filter((x) => x.accepted).length);
    expect(h.reduce((a, x) => a + x.costUsd, 0)).toBeLessThan(s.reduce((a, x) => a + x.costUsd, 0));
  });

  it("asks the requester about vague thresholds when the score clears the threshold", () => {
    const eager = withOverrides(BASE, { name: "eager", clarifyThreshold: 0.3 });
    const asked = reqs.map((r) => buildApp(r, eager)).reduce((a, x) => a + x.questions, 0);
    const never = reqs.map((r) => buildApp(r, withOverrides(BASE, { name: "never", clarifyThreshold: 2 }))).reduce((a, x) => a + x.questions, 0);
    expect(asked).toBeGreaterThan(0);
    expect(never).toBe(0);
  });
});
