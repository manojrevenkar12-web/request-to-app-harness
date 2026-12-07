# 0001 Simulate the provider and the estate

**Decision.** The lab runs on a simulated model provider and a simulated enterprise estate,
with ground truth for every request.

**Why.** A harness is judged on acceptance, cost, latency and compliance across hundreds of
builds and dozens of configs. Real model calls would make that slow, expensive and
unrepeatable, and there would be no ground truth to grade against. The simulation keeps the
mechanics that decide harness quality: missing or buried facts lower accuracy, irrelevant
context adds noise, cache hits depend on prefix layout and timing, errors and crashes happen.

**Cost.** The constants are mine, not measured. Absolute numbers do not transfer; the
direction and rough size of each effect is what the lab is for. `src/model/anthropic.ts`
keeps the real request shape next to the simulation.
