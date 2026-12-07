# 0004 Ship harness changes through a gate

**Decision.** The hillclimb ships a one-knob move only when the paired-bootstrap 95% lower
bound on the objective gain is above zero, violations do not rise, and p95 agent time stays
within 1.2× of the starting config.

**Why.** Eval noise makes averages lie. A mean-only rule ships moves that do nothing or hurt.
Holding the latency guardrail to the starting config stops it creeping a little each round.

**Evidence.** All five gate moves held on held-out. The mean rule shipped eight; one did
nothing on held-out. The mean rule also ended higher on held-out (85.7% against 82.3%),
because it took small real gains the gate could not prove with 175 dev apps. A larger dev
suite is the fix, not a looser gate.
