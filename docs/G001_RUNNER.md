# G-001 RUNNER EVIDENCE

## Manifest and selection
- Manifest: `scripts/g001-test-manifest.json`, 158 suite nella selection seriale.
- Categories observed: {'unit': 83, 'integration': 65, 'fault': 6, 'e2e': 3, 'benchmark': 1}.
- `live-smoke` is excluded by default and requires an explicit live option.
- `pnpm test`, `pnpm test:benchmark` and `pnpm test:live` were checked with `--list --json`.

## Automatic classification
- A temporary unclassified `.test.ts` file was refused with exit code 2 and an explicit manifest error.
- The current tree has no unclassified test files.

## Report isolation
- Two concurrent invocations using the same output root produced two distinct `run-*` directories and two valid `report.json` files.
- Serial full CI: 158/158 passed; report `/tmp/g001-pnpm-full/run-b2vIIK/report.json`.

## Fixed ports and flaky suites
- The port audit moved hardcoded-port suites to `fixed`; ephemeral-port rigs remain `dynamic`.
- A concurrency-2 check of `ordis-d-realwitness`, `ordis-d-rg-runtime-guarantees`, `ords-d04-scoped-surface` and `qr` passed 4/4 without `EADDRINUSE`.
- Twenty repetitions of those four suites completed with 4/4 passed in every repetition (80/80 suite executions).

## Concurrent CI
- `OH_G001_CONCURRENCY=2 bash scripts/g001-ci.sh` completed with exit code 0.
- Categories: unit 83/83, integration 65/65, fault 6/6, benchmark 1/1, E2E 3/3; total 158/158.
- Reports: `/tmp/g001-ci-unit/run-BTreqq/report.json`, `/tmp/g001-ci-integration/run-qroP7L/report.json`, `/tmp/g001-ci-fault/run-KtHEeP/report.json`, `/tmp/g001-ci-benchmark/run-W9Ma33/report.json`, `/tmp/g001-ci-e2e/run-kfyLCw/report.json`.

## CI categories
- `unit`, `integration`, `fault`, `benchmark` and `e2e` are separate manifest categories.
- `scripts/g001-ci.sh` supports `OH_G001_CONCURRENCY`; the default is 1.
- The GitHub Actions workflow is not required for this phase: the versioned local CI script is the evidence path.

## Limits
- `live-smoke` was not run in the default CI; it remains an explicit opt-in.
- Real-platform validation and production cutover remain separate gates.
