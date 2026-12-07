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

{{apps}} requests on five customer estates the harness never saw while it was being tuned,
run once behind a lock ({{lock}}). Every design faced the same requests, the same provider
errors and the same model luck.

{{scoreboard}}

- The shipped harness accepted **{{accShipped}}** of apps, against **{{accSingle}}** for one
  agent with the whole estate in its context, at **{{costShipped}}** per app against
  **{{costSingle}}**.
- The single agent put PII or an unapproved write into production in **{{violSingle}}** of
  apps. The shipped harness: none.
- Hillclimbing on the dev suite took the harness from {{accV0}} (v0 settings) to {{accShipped}}.
- **{{hitShipped}}** of all prompt tokens were cache reads.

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

{{ablations}}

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

The suite builds {{devApps}} dev requests per config and grades outcomes (rows, actions,
violations, broken apps) and trajectories (questions asked, decisions forgotten, retries,
restarts). One objective per app:

`accepted − 0.05 × cost in $ − 0.03 × questions to the requester − 0.004 × agent minutes`

Each round tries one-knob moves from the incumbent: retrieval depth, compaction budget, fix
rounds, test depth, test shards, the clarification threshold and the builder model tier. A
move ships only if the paired-bootstrap 95% lower bound on its objective gain is above zero,
violations do not rise, and p95 agent time stays within 1.2× of the starting config (not the
incumbent, so it cannot creep).

{{climb}}

The gate refused deeper tests at first because they broke the latency budget. Splitting the
tests across shards bought back the time, and the next round shipped the deeper tests.

**Did the dev gains hold on held-out?** Every shipped move was replayed on the held-out
requests, against the config before it:

{{moves}}

The gate is conservative. Shipping on the mean alone also took moves the gate could not
prove (one more retrieved document, a lower clarification threshold). Together they ended
higher on held-out, but one of those moves did nothing on held-out. The gate shipped five
moves and none of them hurt.

## Claims

Written into `configs/evals.json` after the dev study and before the held-out run:
**{{claimsHeld}} held**.

{{claims}}

## Trajectories

{{trajectory}}

## Where the remaining failures come from

Wrong decisions still in shipped apps that failed acceptance, by the stage that last set
them and the kind of decision:

{{attribution}}

Field mappings are the largest group: retrieval left out the glossary or schema a builder
needed, and the tests did not catch every one. Next come thresholds the proposal agent read
wrong from the request. That is where the next round should look: retrieval quality and
example-based checks on the proposal, not model size.

{{family}}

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

{{shippedConfig}}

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
