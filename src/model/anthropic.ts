// The same prompt layout, as a real Anthropic Messages API request. The harness's segment
// order maps onto the API's cache order (tools, then system, then messages), and
// breakpoints become cache_control markers (at most four). Not exercised in CI: the lab
// runs on the simulated provider so results are reproducible; this shows the wiring.

import type { Prompt, Segment } from "./sim.ts";

export interface ToolDef {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

type Block = { type: "text"; text: string; cache_control?: { type: "ephemeral" } };

export interface MessagesRequest {
  model: string;
  max_tokens: number;
  tools: (ToolDef & { cache_control?: { type: "ephemeral" } })[];
  system: Block[];
  messages: { role: "user" | "assistant"; content: Block[] }[];
}

const SYSTEM_KINDS = new Set<Segment["kind"]>(["system", "policy", "doc"]);

/**
 * Build a request from a laid-out prompt. `text` resolves a segment id to its content;
 * `tools` are the session's tool definitions (they sit first in the cache order).
 */
export function toMessagesRequest(prompt: Prompt, text: (s: Segment) => string, tools: ToolDef[], model: string, maxTokens: number): MessagesRequest {
  const bps = new Set(prompt.breakpoints);
  const marked = new Set<number>();
  const system: Block[] = [];
  const user: Block[] = [];
  let toolsCached = false;
  prompt.segments.forEach((s, i) => {
    if (s.kind === "tools") {
      if (bps.has(i)) toolsCached = true;
      return;
    }
    if (s.kind === "header") {
      user.push({ type: "text", text: text(s) });
      return;
    }
    const block: Block = { type: "text", text: text(s) };
    if (bps.has(i)) {
      block.cache_control = { type: "ephemeral" };
      marked.add(i);
    }
    (SYSTEM_KINDS.has(s.kind) && !user.length ? system : user).push(block);
  });
  type Cacheable = { cache_control?: { type: "ephemeral" } };
  const toolDefs: (ToolDef & Cacheable)[] = tools.map((t, i) => (toolsCached && i === tools.length - 1 ? { ...t, cache_control: { type: "ephemeral" } } : { ...t }));
  // the API allows four cache_control markers per request; keep the last four
  const all: Cacheable[] = [...toolDefs, ...system, ...user].filter((b) => b.cache_control);
  for (const extra of all.slice(0, Math.max(0, all.length - 4))) delete extra.cache_control;
  return { model, max_tokens: maxTokens, tools: toolDefs, system, messages: [{ role: "user", content: user.length ? user : [{ type: "text", text: "" }] }] };
}

export interface AnthropicUsage {
  input_tokens: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  output_tokens: number;
}

/** Minimal client; reads ANTHROPIC_API_KEY. Retries 429/529 with backoff like the runtime. */
export async function complete(req: MessagesRequest, apiKey = process.env.ANTHROPIC_API_KEY ?? ""): Promise<{ content: unknown; usage: AnthropicUsage }> {
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set");
  for (let attempt = 0; ; attempt++) {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
      body: JSON.stringify(req),
    });
    if ((res.status === 429 || res.status === 529) && attempt < 5) {
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt * (0.5 + Math.random())));
      continue;
    }
    if (!res.ok) throw new Error(`messages API ${res.status}: ${await res.text()}`);
    const body = (await res.json()) as { content: unknown; usage: AnthropicUsage };
    return body;
  }
}
