# 0003 Pin a contract before builders fan out

**Decision.** An architect session pins join keys and interfaces (key formats, payload
fields, the columns the UI reads) in a contract that every parallel builder reads.

**Why.** Parallel sessions cannot see each other's in-progress choices. Without a contract
each builder guesses the other side of an interface, and the integration tests have to find
and fix the mismatch.

**Evidence, including where it was weaker than expected.** On the v0 settings the contract
was worth 8 acceptance points on dev (`harness_v0` with `contract: false`: 48.6% → 40.6%). After the hillclimb added deeper tests and three
fix rounds, it was worth 0.6 points on held-out, below the 1-point claim. The test loop now
recovers most mismatches, so the contract is kept for fewer fix rounds and clearer ownership,
not for acceptance.
