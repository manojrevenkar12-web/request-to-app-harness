# 0002 Lay prompts out for the cache

**Decision.** Stable blocks first (system prompt, tools, policy, retrieved documents) with
breakpoints after them, then the request and contract, then history; the task is restated at
the very end. Builders fan out a few seconds after the first, so its cache write is readable.

**Why.** Prefix caching only pays when the prefix is byte-identical. Putting a timestamp or a
relevance-ordered document list first means every call pays the write premium and never
reads. Restating the task at the end keeps the instruction where long-context recall is best.

**Evidence.** Held-out: no breakpoints costs 1.49× per app; a timestamp header first costs
more than no caching at all.
