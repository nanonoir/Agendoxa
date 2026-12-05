# FEF-05 — Verify frontend lane independence

## Objective and scope

For [#50](https://github.com/nanonoir/Agendoxa/issues/50), verify that the two [frontend lanes](../../design-docs/target-architecture.md#71-frontend-work-lanes-and-entry-points-fef-01) can exercise their own route and consume the same HTTP adapter without changing the other lane or running NestJS or PostgreSQL. This does not check auth, permissions, or private endpoints.

## Execution and decisions

1. Use Node 24 and the FEF-04 mock. While #65 and #67 are open, combine them only in a detached local worktree; exclude #66.
2. Add a temporary catalog probe only to the Operation page and check both routes. Remove it, confirm the same clean baseline, then repeat only in Settings.
3. Remove all probes and disposable files. Document reproduction and evidence in the README; deliver a docs-only draft to `develop`.
4. After #65 and #67 land, repeat on updated `develop`. Check the unprobed route's status and baseline content on each run, then verify both baseline pages after removing the probes. Record the results, close this plan in the same PR, and switch from `Refs #50` to `Closes #50`.

## Progress and validation

- [x] Verified prerequisites and prepared a detached local worktree; #65 and #67 are open.
- [x] Verified both probes independently on Node `24.23.0`, starting each run with only its own page changed on detached base `6753f5027e2572e2d22444aa1232cae0c7d23130`. See the [README results](../../../README.md#verificar-que-los-carriles-del-crm-trabajan-por-separado-fef-05).
- [x] Removed both probes, generated files and the detached worktree; stopped both processes after each run.
- [x] Documented the local evidence for draft delivery.
- [ ] Repeat on integrated `develop`; still pending both prerequisite PRs.
