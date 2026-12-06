# FEF-05 — Verify frontend lane independence

## Objective and scope

For [#50](https://github.com/nanonoir/Agendoxa/issues/50), verify that the two [frontend lanes](../../design-docs/target-architecture.md#71-frontend-work-lanes-and-entry-points-fef-01) can exercise their own route and consume the same HTTP adapter without changing the other lane or running NestJS or PostgreSQL. This does not check auth, permissions, or private endpoints.

## Execution and decisions

1. Use Node 24 and the FEF-04 mock. While #65 and #67 are open, combine them only in a detached local worktree; exclude #66.
2. Add a temporary catalog probe only to the Operation page and check both routes. Remove it, confirm the same clean baseline, then repeat only in Settings.
3. Remove all probes and disposable files. Document reproduction and evidence in the README; deliver a docs-only draft to `develop`.
4. After #65 and #67 land, repeat on updated `develop`. Check the unprobed route's status and baseline content on each run, then verify both baseline pages after removing the probes. Record the results, close this plan in the same PR, and switch from `Refs #50` to `Closes #50`.

## Progress and validation

- [x] Verified prerequisites and prepared a detached local worktree; #65 and #67 were open.
- [x] Preliminary run: both probes verified independently on Node `24.23.0`, starting each run with only its own page changed, on detached base `6753f5027e2572e2d22444aa1232cae0c7d23130` (`develop` `b1081da` + #65 + #67).
- [x] Removed both probes, generated files and the detached worktree; stopped both processes after each run.
- [x] Documented the local evidence for draft delivery.
- [x] Repeated on integrated `develop` `9d0c613b45dfa0691098ca8f50d89ff3d6832ba6` (#65, #66 and #67 merged). See the [README results](../../../README.md#verificar-que-los-carriles-del-crm-trabajan-por-separado-fef-05).

## Final implementation outcome

- **Environment:** Node `24.23.0`, pnpm `12.16.1`, Next.js `16.4.6` with `next dev` on `127.0.0.1:3100`, and the FEF-04 mock on `127.0.0.1:3101` (`API_BASE_URL=http://127.0.0.1:3101`). The run used a detached disposable worktree of that `develop` commit after `pnpm install --frozen-lockfile` and `pnpm --filter @agendoxa/shared build`. Neither NestJS nor PostgreSQL served the web; nothing listened on 3001.
- **Operation:** with a probe calling `listPublicServices("demo-barber")` only in `crm/[tenantId]/page.tsx`, `/crm/<tenantId>` returned 200 with «Corte de prueba». `/crm/<tenantId>/settings` returned 200 with its original title and text and without the value. `git status --short` listed only that page.
- **Configuration:** after the first probe was removed and the clean baseline confirmed, the same probe only in `crm/[tenantId]/settings/page.tsx` gave the symmetric result.
- **No interference:** the baseline captured before, between and after the runs was identical for both pages, with status, `<h1>`, description, no probe value and both navigation links. The shared layout was never edited.
- **Clean tree:** both probes were removed by restoring the saved page files. The web and mock processes were stopped, and the worktree and its generated files (`.next`, `next-env.d.ts`, `node_modules`, `dist`) were deleted. No probe or generated file is part of this PR.
- **Not verified:** authentication, permissions and private endpoints, which do not exist yet; the real API; and browser rendering beyond the server HTML.
- **Deviations:** none. #66 was merged before the repeat run, so it was included because it is part of `develop`.
