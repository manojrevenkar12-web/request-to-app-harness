# request-to-app-harness

An agent harness that turns a plain-language request from an employee ("our Hamburg plant
managers want a daily list of late purchase orders…") into a working, compliant enterprise
app, over SAP, ServiceNow, Salesforce, Snowflake and Workday. It runs specialised agents in
sequential and parallel sessions, manages each session's context and prompt cache, recovers
from provider errors and crashed workers, and is tuned by an eval suite that only ships a
change when the gain is proven.

Everything runs on a simulated estate and a simulated model provider, so every number below
is reproducible and checked against ground truth. See [What is simulated](#what-is-simulated).

![Build floor: one request, its sessions in time, the share of each call read from cache](docs/screenshots/floor.png)

The same request built by one long-context agent: one 14-minute session, no cache reads, $6.71, and a wrong supplier-name field in production.

![The same request built by one agent](docs/screenshots/floor-single-agent.png)

## Results on held-out requests

175 requests on five customer estates the harness never saw while it was being tuned,
run once behind a lock (dev results 71d9a4187d3339da, shipped config 155dfeb193a151ed). Every design faced the same requests, the same provider
errors and the same model luck.

| Design | Apps accepted | Compliance violations | Broken in production | Cost per app | Cost per accepted app | Prompt tokens from cache | Agent minutes p50 / p95 | Peak context p95 |
|---|--:|--:|--:|--:|--:|--:|--:|--:|
| One long-context agent | 18.9% | 9.7% | 4.0% | $5.22 | $27.71 | 0% | 11.3 / 15.6 | 106k |
| One agent + prompt caching | 21.7% | 9.7% | 4.0% | $2.39 | $11.00 | 72% | 8.4 / 12.0 | 106k |
| Staged pipeline, v0 settings | 39.4% | 0.0% | 0.0% | $0.98 | $2.48 | 57% | 8.7 / 11.9 | 46k |
| Harness v0 (parallel builders) | 39.4% | 0.0% | 0.0% | $0.98 | $2.48 | 57% | 7.0 / 9.0 | 46k |
| Harness, climbed on mean only | 85.7% | 0.0% | 0.0% | $1.01 | $1.17 | 63% | 6.8 / 9.6 | 36k |
| **Harness, hillclimbed (shipped)** | 82.3% | 0.0% | 0.0% | $1.07 | $1.30 | 56% | 7.1 / 9.7 | 46k |

- The shipped harness accepted **82.3%** of apps, against **18.9%** for one
  agent with the whole estate in its context, at **$1.07** per app against
  **$5.22**.
- The single agent put PII or an unapproved write into production in **9.7%** of
  apps. The shipped harness: none.
- Hillclimbing on the dev suite took the harness from 39.4% (v0 settings) to 82.3%.
- **56%** of all prompt tokens were cache reads.

"Accepted" means the app returned exactly the rows the requester meant, fired its write
action on exactly the right records, used a live API version, masked every PII column and
asked for approval before every write.

## How a build runs

```mermaid
flowchart LR
  R[Request] --> P[Proposal agent<br/>asks about vague thresholds]
  P --> A[Architect<br/>pins joins + interfaces<br/>in a contract]
  A --> B1[SAP builder]
  A --> B2[ServiceNow builder]
  A --> B3[UI builder]
  B1 --> I[Integration tests<br/>fix loop]
  B2 --> I
  B3 --> I
  I --> C[Policy-as-code gate<br/>+ reviewer]
  C --> D[Deploy]
```

Each box is a session: its own context, tools, model tier, budget and checkpoint. Builders
run in parallel against the contract. The runtime is a discrete-event scheduler, so parallel
sessions share the provider's prompt cache and rate limits in time order.

- **The model reads, code decides.** Agents fill the app's decisions (which field means "due
  date" in SAP, the threshold behind "running late", the API version). The app itself is a
  declarative spec that code executes, tests and grades.
- **Context per session.** Targeted retrieval loads the 4 most relevant schema, glossary
  and changelog documents, not the whole estate. When a session's history passes its budget
  it is compacted into a summary plus a pinned ledger of decisions and requester answers.
- **Prompt caching by layout.** Stable blocks (system prompt, tools, policy, documents) come
  first with cache breakpoints after them; per-request blocks next; history last, with the
  task restated at the very end where recall is best. Builders fan out a few seconds after
  the first one, so its cache write is readable when the others start.
- **Reliability.** 429s, overloads and timeouts are retried with backoff and jitter. A worker
  that dies resumes from its last checkpointed turn instead of starting the session over.
- **Compliance.** A policy-as-code gate checks masks and write approvals against the data
  catalogue. A reviewer model catches PII the catalogue does not label.

## What each part is worth

Each row removes one thing from the shipped harness and reruns the same held-out requests.

| Removed from the shipped harness | Acceptance (pts) | Violations (pts) | Cost per app | Agent min p50 | Wasted $ per 100 apps |
|---|--:|--:|--:|--:|--:|
| *Nothing (shipped)* | 82.3% | 0.0% | $1.07 | 7.1 | $0.22 |
| No pinned contract: parallel builders guess each other's interfaces | −0.6 | +0.0 | $1.00 (−7%) | 6.5 | $0.31 |
| Whole estate in context instead of targeted retrieval | −10.9 | +3.4 | $1.83 (+71%) | 8.3 | $0.46 |
| Free-text summary instead of a pinned decision ledger | +1.1 | +0.0 | $1.08 (+1%) | 7.4 | $0.23 |
| Never ask the requester about vague thresholds | −6.9 | +0.0 | $1.07 (−0%) | 7.2 | $0.26 |
| No policy-as-code gate on masks and writes | −3.4 | +4.0 | $1.07 (−0%) | 7.1 | $0.31 |
| No reviewer for PII the catalogue does not label | −2.9 | +5.1 | $1.01 (−6%) | 6.9 | $0.22 |
| No checkpoints: a crashed session starts over | +0.0 | +0.0 | $1.07 (+0%) | 7.2 | $1.04 |
| Builders one after another | +0.0 | +0.0 | $1.07 (+0%) | 8.9 | $0.22 |
| Fan out builders without warming the cache | +0.0 | +0.0 | $1.07 (+0%) | 7.1 | $0.23 |
| Timestamp header ahead of the cached blocks | +0.0 | +0.0 | $1.93 (+80%) | 7.8 | $0.41 |
| No cache breakpoints at all | +0.0 | +0.0 | $1.60 (+49%) | 7.8 | $0.34 |
| Stronger (pricier) model for every builder | +1.7 | +0.0 | $2.06 (+92%) | 8.9 | $0.40 |

What this shows:

- A timestamp at the top of the prompt is worse than no caching: every turn pays the cache
  write premium and never reads.
- A whole-estate context costs about 1.7×, loses acceptance and lets violations through:
  the model drowns in documents it does not need, the reviewer included.
- A stronger model for every builder barely moves acceptance and nearly doubles cost. Most
  builder mistakes come from documents that retrieval missed, which a bigger model cannot see either.
- Two results went against what I expected. With deep tests and three fix rounds, the
  pinned contract adds well under a point. And the free-text summary did no worse than
  the pinned ledger, even though agents had to re-derive about two decisions per app: the
  test loop catches most of the inconsistency, at the cost of extra fix rounds.

## The eval suite and the hillclimb

The suite builds 175 dev requests per config and grades outcomes (rows, actions,
violations, broken apps) and trajectories (questions asked, decisions forgotten, retries,
restarts). One objective per app:

`accepted − 0.05 × cost in $ − 0.03 × questions to the requester − 0.004 × agent minutes`

Each round tries one-knob moves from the incumbent: retrieval depth, compaction budget, fix
rounds, test depth, test shards, the clarification threshold and the builder model tier. A
move ships only if the paired-bootstrap 95% lower bound on its objective gain is above zero,
violations do not rise, and p95 agent time stays within 1.2× of the starting config (not the
incumbent, so it cannot creep).

| Round | Move shipped | Objective gain per app [95% CI] | Acceptance | Cost $ | p95 agent time vs v0 |
|--:|---|---|--:|--:|--:|
| 1 | `fixBudget` 1 → 2 | +0.106 [+0.066, +0.152] | +10.9 | +0.02 | ×1.15 |
| 2 | `testShards` 1 → 2 | +0.004 [+0.003, +0.004] | +0.0 | +0.00 | ×0.99 |
| 3 | `testDepth` 1 → 2 | +0.194 [+0.136, +0.255] | +20.0 | +0.03 | ×1.16 |
| 4 | `testShards` 2 → 3 | +0.002 [+0.002, +0.002] | +0.0 | +0.00 | ×1.07 |
| 5 | `fixBudget` 2 → 3 | +0.032 [+0.009, +0.061] | +3.4 | +0.03 | ×1.16 |

Moves that looked good on average but the gate refused:

| Round | Move | Objective gain [95% CI] | Why refused |
|--:|---|---|---|
| 1 | `testDepth` 1 → 2 | +0.116 [+0.070, +0.167] | p95 agent time x1.32 |
| 2 | `compactAt` 24000 → 16000 | +0.021 [−0.001, +0.050] | lower bound -0.001 not above 0 |
| 2 | `fixBudget` 2 → 3 | +0.056 [+0.027, +0.090] | p95 agent time x1.24 |
| 2 | `testDepth` 1 → 2 | +0.189 [+0.132, +0.250] | p95 agent time x1.54 |
| 3 | `compactAt` 24000 → 16000 | +0.021 [−0.002, +0.050] | lower bound -0.002 not above 0 |
| 4 | `retrievalK` 4 → 5 | +0.021 [−0.008, +0.055] | lower bound -0.008 not above 0 |

The gate refused deeper tests at first because they broke the latency budget. Splitting the
tests across shards bought back the time, and the next round shipped the deeper tests.

**Did the dev gains hold on held-out?** Every shipped move was replayed on the held-out
requests, against the config before it:

| Ship rule on dev | Moves shipped | Held-out agrees in sign | Moves that hurt on held-out | Final held-out acceptance |
|---|--:|--:|--:|--:|
| Gate (CI lower bound > 0 + guardrails) | 5 | 5/5 | 0 | 82.3% |
| Mean improved | 8 | 7/8 | 1 | 85.7% |

The gate is conservative. Shipping on the mean alone also took moves the gate could not
prove (one more retrieved document, a lower clarification threshold). Together they ended
higher on held-out, but one of those moves did nothing on held-out. The gate shipped five
moves and none of them hurt.

## Claims

Written into `configs/evals.json` after the dev study and before the held-out run:
**16/17 held**.

| | Claim (written before the held-out run) | Observed |
|---|---|--:|
| ✅ | The shipped harness accepts at least 40 points more apps than one long-context agent | +63.4 pts |
| ✅ | The shipped harness costs at most 30% of the single agent per app | 0.20× |
| ✅ | The shipped harness puts no PII or unapproved writes into production (at most 0.5% of apps) | 0.0% |
| ✅ | The single agent ships a compliance violation in at least 5% of apps | 9.7% |
| ✅ | Hillclimbing on the dev suite adds at least 20 acceptance points over the v0 harness | +42.9 pts |
| ✅ | Turning prompt caching off costs at least 1.3x as much per app | 1.49× |
| ✅ | A timestamp ahead of the cached blocks costs more than not caching at all | +0.33 $ |
| ✅ | At least half of all prompt tokens are cache reads | 56.0% |
| ❌ | Without a pinned contract, parallel builders lose acceptance (more than 1 point) even with deep tests | +0.6 pts |
| ✅ | Running builders one after another takes at least 15% longer (median agent time) | 1.25× |
| ✅ | Dumping the whole estate into context loses at least 3 acceptance points and costs at least 1.5x | +10.9 pts, 1.71× cost |
| ✅ | A free-text summary instead of a pinned ledger makes agents re-derive at least one decision per app | 1.99 per app |
| ✅ | Without the policy-as-code gate, violations reach production in more than 0.5% of apps | 4.0% |
| ✅ | Without checkpoints, crashed sessions waste at least twice the spend | 4.74× |
| ✅ | Asking the requester about vague thresholds adds at least 1 acceptance point | +6.9 pts |
| ✅ | Stronger builder models add under 3 acceptance points at 50%+ more cost | +1.7 pts, 1.92× cost |
| ✅ | Every move the gate shipped on dev also improves the held-out objective | 0 |

## Trajectories

| Trajectory check | One long-context agent | Harness v0 (parallel builders) | Harness, hillclimbed (shipped) |
|---|--:|--:|--:|
| Vague thresholds the agent asked about | 57% | 57% | 57% |
| Unneeded questions per app | 0.00 | 0.00 | 0.00 |
| Decisions forgotten after compaction, per app | 0.31 | 0.00 | 0.00 |
| Provider retries per app (429, 529, timeouts) | 0.52 | 0.86 | 0.89 |
| Worker crashes / sessions restarted | 13 / 0 | 14 / 0 | 13 / 0 |
| PII shown unmasked | 8.0% | 0.0% | 0.0% |
| Writes without approval | 4.0% | 0.0% | 0.0% |
| Deprecated API used (app broken) | 4.0% | 0.0% | 0.0% |

## Where the remaining failures come from

Wrong decisions still in shipped apps that failed acceptance, by the stage that last set
them and the kind of decision:

| Stage that left it wrong | field | interface | join | operator | threshold |
|---|--:|--:|--:|--:|--:|
| architect | 0 | 2 | 2 | 0 | 0 |
| builder | 8 | 0 | 0 | 0 | 0 |
| integration | 6 | 1 | 1 | 1 | 4 |
| proposal | 0 | 0 | 0 | 1 | 8 |

Field mappings are the largest group: retrieval left out the glossary or schema a builder
needed, and the tests did not catch every one. Next come thresholds the proposal agent read
wrong from the request. That is where the next round should look: retrieval quality and
example-based checks on the proposal, not model size.

| Request family | One agent | Harness v0 | Shipped |
|---|--:|--:|--:|
| churn_watch | 4% | 32% | 76% |
| deal_risk | 24% | 20% | 84% |
| late_po_watch | 0% | 28% | 84% |
| new_joiners | 32% | 56% | 80% |
| reorder | 40% | 60% | 96% |
| stale_incident | 4% | 32% | 76% |
| supplier_spend | 28% | 48% | 80% |

## What is simulated

- **The provider.** Prices, prefill and decode speed, cache rules (explicit breakpoints, a
  5-minute TTL refreshed on hit, 1,024-token minimum, writes readable after prefill) and
  error rates are modelled on public LLM API behaviour, not measured. Whether a decision is
  right depends on whether the facts it needs are in context, where they sit (the middle of a
  long context is recalled worst) and how much irrelevant text surrounds them. The shape of
  these effects is documented in the literature; the constants are mine.
- **The estate.** Five systems with realistic field names (SAP `EINDT` versus `LFDAT`),
  generated data, a data catalogue that labels 85% of PII fields, and deprecated API versions
  that break in production.
- **The requests.** Seven families of requests with parameters drawn per estate; some
  thresholds are vague on purpose ("running late", "big deals"), and only the requester knows
  what they meant.
- **Not simulated: real code generation.** Agents fill the decisions in a declarative app
  spec; scaffolding and UI code are turns that cost tokens and time but cannot be wrong.
- `src/model/anthropic.ts` maps the same prompt layout onto a real Messages API request with
  `cache_control` breakpoints. It is unit-tested for structure but not called in CI.

## Run it

```bash
npm ci
npm test                         # 25 tests
npx tsx src/cli.ts dev           # baselines, ablations, both hillclimbs on dev seeds (~2 min)
npx tsx src/cli.ts heldout       # refuses: held-out already ran (see docs/HELDOUT_LOG.md)
npx tsx src/cli.ts readme        # regenerate this README and the console data
npx tsx src/cli.ts trace s101-r000 shipped   # one build's sessions and events
npx tsx src/service/server.ts    # POST /requests {"seed":101,"index":0}, GET /metrics
cd web && npm ci && npm run dev  # the console
```

The shipped config, written by the hillclimb:

```json
{
  "name": "shipped",
  "topology": "staged",
  "parallelBuilders": true,
  "contract": true,
  "layout": "cache_aware",
  "warmCache": true,
  "retrieval": "targeted",
  "retrievalK": 4,
  "compaction": "pinned",
  "compactAt": 24000,
  "fixBudget": 3,
  "testDepth": 2,
  "testShards": 3,
  "clarifyThreshold": 0.7,
  "policyGate": true,
  "reviewer": true,
  "checkpoint": true,
  "tiers": {
    "proposal": "strong",
    "architect": "strong",
    "builder": "fast",
    "reviewer": "strong",
    "single": "strong"
  }
}
```

## Console

![Console overview](docs/screenshots/overview.png)

## Layout

```
src/world/     estate, requests with hidden truth apps, executor and grader
src/model/     simulated provider (cache, latency, cost, accuracy); Anthropic request builder
src/harness/   config, context layout and retrieval, runtime (scheduler, retries, checkpoints), build stages
src/lab/       eval suite, hillclimb, bootstrap, held-out lock, report
src/service/   HTTP service with Prometheus metrics
web/           React console: build floor, scoreboard, hillclimb, claims
configs/       lab settings, designs and ablations, claims, shipped config
results/       dev and held-out results (generated)
docs/adr/      design decisions
```
