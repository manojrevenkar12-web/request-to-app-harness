import { describe, expect, it } from "vitest";
import { PromptCache, decisionProbability, priceCall, type Prompt, type Segment } from "../src/model/sim.ts";
import { makeRequests } from "../src/world/requests.ts";
import { toMessagesRequest } from "../src/model/anthropic.ts";
import { layout } from "../src/harness/context.ts";
import { BASE } from "../src/harness/config.ts";

const seg = (id: string, tokens: number, facts: string[] = [], kind: Segment["kind"] = "doc"): Segment => ({ id, kind, tokens, facts });

describe("prompt cache", () => {
  const prompt = (tail: string): Prompt => ({ segments: [seg("sys", 3000, [], "system"), seg("docs", 5000), seg(tail, 500, [], "history")], breakpoints: [0, 1] });

  it("misses first, hits once the write is readable, expires after the TTL", () => {
    const c = new PromptCache();
    expect(c.lookupAndWrite("fast", prompt("a"), 0)).toEqual({ read: 0, write: 8000 });
    expect(c.lookupAndWrite("fast", prompt("b"), 0.1).read).toBe(0); // concurrent request: not yet readable
    expect(c.lookupAndWrite("fast", prompt("c"), 10).read).toBe(8000);
    expect(c.lookupAndWrite("fast", prompt("d"), 10 + 301).read).toBe(0);
  });

  it("a changed block early in the prefix invalidates everything after it", () => {
    const c = new PromptCache();
    const p1: Prompt = { segments: [seg("header:t=1", 60, [], "header"), seg("sys", 3000, [], "system")], breakpoints: [1] };
    const p2: Prompt = { segments: [seg("header:t=2", 60, [], "header"), seg("sys", 3000, [], "system")], breakpoints: [1] };
    c.lookupAndWrite("strong", p1, 0);
    const r = c.lookupAndWrite("strong", p2, 30);
    expect(r.read).toBe(0);
    expect(r.write).toBe(3060); // pays the write premium again
  });

  it("cache reads are cheaper and faster than plain input; writes cost more", () => {
    const plain = priceCall("strong", 100_000, 0, 0, 500);
    const cached = priceCall("strong", 100_000, 90_000, 0, 500);
    const written = priceCall("strong", 100_000, 0, 90_000, 500);
    expect(cached.costUsd).toBeLessThan(plain.costUsd * 0.3);
    expect(cached.seconds).toBeLessThan(plain.seconds);
    expect(written.costUsd).toBeGreaterThan(plain.costUsd);
  });
});

describe("decision accuracy", () => {
  const req = makeRequests(1, 1)[0];
  const slot = req.slots.find((s) => s.id === "f_due")!; // needs glossary:SAP and schema:SAP.PurchaseOrder
  const base = [seg("sys", 2000, [], "system"), seg("glossary:SAP", 3000, ["glossary:SAP"]), seg("schema:SAP.PurchaseOrder", 2600, ["schema:SAP.PurchaseOrder"]), seg("req", 200, ["request"], "request")];

  it("drops when a needed fact is missing", () => {
    const full = decisionProbability(slot, { tier: "fast", prompt: { segments: base, breakpoints: [] } });
    const missing = decisionProbability(slot, { tier: "fast", prompt: { segments: base.filter((s) => s.id !== "glossary:SAP"), breakpoints: [] } });
    expect(missing).toBeLessThan(full * 0.6);
  });

  it("drops when the context is flooded with irrelevant documents", () => {
    const noisy = [...base.slice(0, 1), ...Array.from({ length: 25 }, (_, i) => seg(`noise${i}`, 2600)), ...base.slice(1)];
    expect(decisionProbability(slot, { tier: "fast", prompt: { segments: noisy, breakpoints: [] } })).toBeLessThan(
      decisionProbability(slot, { tier: "fast", prompt: { segments: base, breakpoints: [] } }) - 0.1,
    );
  });

  it("a fact in the middle of a long context is recalled worse than at the end", () => {
    const filler = Array.from({ length: 20 }, (_, i) => seg(`h${i}`, 4000, [], "history"));
    const middle = [base[0], ...filler.slice(0, 10), base[1], base[2], ...filler.slice(10), base[3]];
    const end = [base[0], ...filler, base[1], base[2], base[3]];
    expect(decisionProbability(slot, { tier: "strong", prompt: { segments: middle, breakpoints: [] } })).toBeLessThan(
      decisionProbability(slot, { tier: "strong", prompt: { segments: end, breakpoints: [] } }),
    );
  });

  it("an error message that points at the problem raises the chance of a fix", () => {
    const p = { segments: base.filter((s) => s.id !== "glossary:SAP"), breakpoints: [] };
    expect(decisionProbability(slot, { tier: "fast", prompt: p, hint: 0.6 })).toBeGreaterThan(decisionProbability(slot, { tier: "fast", prompt: p }));
  });
});

describe("layout", () => {
  const req = makeRequests(1, 1)[0];
  const parts = { role: "builder:SAP", toolsTokens: 4200, policy: true, docs: [{ id: "glossary:SAP", system: "SAP" as const, tokens: 3000 }], request: req, contract: null, notes: null, history: [seg("h0", 900, [], "history")], now: 12.5 };

  it("cache-aware layout puts stable blocks first, at most four breakpoints, task restated last", () => {
    const p = layout(BASE, parts);
    expect(p.segments[0].kind).toBe("system");
    expect(p.breakpoints.length).toBeLessThanOrEqual(4);
    expect(p.segments.at(-1)!.facts).toContain("request");
  });

  it("the volatile layout starts with a header that changes every turn", () => {
    const p = layout({ ...BASE, layout: "volatile_first" }, parts);
    expect(p.segments[0].kind).toBe("header");
    expect(layout({ ...BASE, layout: "volatile_first" }, { ...parts, now: 99 }).segments[0].id).not.toBe(p.segments[0].id);
  });

  it("maps onto a Messages API request with cache_control on the stable blocks", () => {
    const p = layout(BASE, parts);
    const r = toMessagesRequest(p, (s) => `<${s.id}>`, [{ name: "read_schema", description: "", input_schema: {} }], "claude-sonnet-4-5", 1024);
    const markers = [...r.tools, ...r.system, ...r.messages[0].content].filter((b) => "cache_control" in b && b.cache_control);
    expect(markers.length).toBeGreaterThan(0);
    expect(markers.length).toBeLessThanOrEqual(4);
    expect(r.system.some((b) => b.cache_control)).toBe(true); // tools and system sit inside the cached prefix
    expect(r.system[0].text).toContain("system:builder");
  });
});
