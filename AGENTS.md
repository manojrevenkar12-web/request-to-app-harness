# AGENTS.md

Rules for anyone (person or agent) changing this repository.

## Invariants

1. **The model reads, code decides.** Agents fill slots in a declarative app spec. Executing,
   testing, grading, the policy gate and deploy are code. Never let a model's output decide
   whether an app is accepted.
2. **Same luck for every design.** Every random draw comes from `coin(seed, ...names)` keyed by
   request, slot, attempt or session op, never by call order. A design change must not change
   another design's draws.
3. **Held-out runs once.** Seeds in `configs/lab.json` `heldoutSeeds` are only touched by
   `src/cli.ts heldout`, which refuses to rerun without `--force "<reason>"`. Claims in
   `configs/evals.json` are committed before that run and never edited after it.
4. **Results are generated.** `results/*.json`, `README.md`, `configs/shipped.json` and
   `web/public/data/report.json` come from the CLI. Edit `docs/README.template.md`, never
   `README.md`.
5. **Settings live in config.** Harness behaviour is `HarnessConfig`; lab settings, designs,
   ablations and claims are JSON in `configs/`. No magic numbers in the lab code.
6. **The prompt cache is a layout contract.** In `cache_aware` layout nothing volatile may sit
   before the last stable breakpoint, and there are at most four breakpoints. Tests enforce this.
7. **Say what is simulated.** Any new mechanic gets a line in the README's "What is simulated".

## Commands

```bash
npm ci && npm run typecheck && npm test
npx tsx src/cli.ts dev        # dev study + hillclimbs, writes results/dev.json, configs/shipped.json
npx tsx src/cli.ts readme     # README + console data from results
cd web && npm ci && npm test && npm run build
```

## Conventions

- TypeScript, ES modules, `strict`. Imports use `.ts` extensions (run with `tsx`).
- Floats in results are rounded to 6 decimals so files are byte-stable across machines.
- Commits are authored by Manoj Kumar Prakash; keep the co-author lines.
