# SKILLS.md

Repeatable tasks in this repository.

## Add a request family

1. Write a `Family` in `src/world/requests.ts`: request text (with a vague variant if it has a
   threshold), slots with their needed facts and fallbacks, and `build(values)` returning an
   `AppSpec`. Give every field a `confusable` so a model without the glossary has a plausible
   wrong answer.
2. Register it in `FAMILIES`. `makeRequests` redraws parameters until the truth app returns
   at least three rows.
3. `npm test`: the world tests check that every family's truth app runs and grades as accepted.
4. Rerun `npx tsx src/cli.ts dev`. Do not rerun held-out for a new family; note it as future work.

## Add a harness knob

1. Add the field to `HarnessConfig` and `BASE` in `src/harness/config.ts`; implement it in
   `src/harness/build.ts` or `context.ts`.
2. Add candidate values under `hillclimb.knobs` in `configs/lab.json`, and an ablation in
   `configs/designs.json` if removing it is a question worth answering.
3. `npm test && npx tsx src/cli.ts dev`.

## Add an ablation

Add `"name": { overrides }` to `ablations` in `configs/designs.json` and a label in
`ABLATION_TEXT` in `src/lab/report.ts`. Ablations override the shipped config.

## Regenerate the README and console data

`npx tsx src/cli.ts readme`. Then `cd web && npm run build` and, for screenshots,
`python3 docs/screenshots/shoot.py` with the preview server running on port 4330.

## Rerun held-out (only with a reason)

`npx tsx src/cli.ts heldout --force "<why>"`. The reason is appended to
`docs/HELDOUT_LOG.md`. Claims stay as committed.

## Inspect one build

`npx tsx src/cli.ts trace s101-r000 shipped` prints the sessions, every model call (tokens,
cache reads and writes, cost, retries) and every decision, detection and fix.
