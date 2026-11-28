# 01 — Plan usage without a session + typecheck + commit  (model: Sonnet)

Repo: SeeWork (pnpm monorepo). Branch: chore/rename-seework. UI language: Arabic/RTL — keep all user-facing strings Arabic.

## A. Session-independent plan usage
Today the topbar meter (`apps/web/src/shell/PlanMeter.tsx`, wired in `App.tsx` → `AppShell.tsx` → `Topbar.tsx`) only works through `get-usage` on a live Claude session (`apps/server/src/server.ts` case "get-usage", `session.ts#planUsage`, `engines/claude.ts#planUsage`).
1. Add a global command in `packages/shared/src/index.ts`: `{ type: "plan-usage-get" }` → event `{ type: "plan-usage"; plan: { subscription: string | null; limits: PlanLimit[] } | null; error?: string; at: number }`.
2. Server: handle it without a session. Reuse the Claude adapter's usage call via a short-lived probe (same pattern as `CodexAdapter.probeModels`). Cache 60s; dedupe concurrent calls; 15s timeout; log failures with `log.warn`. Return `plan: null` for API-key auth (no plan).
3. Web: in `useServer.ts` store the latest `plan-usage`; in `App.tsx` replace the session-based `planSid`/`get-usage` effect with `plan-usage-get` on connect + every 5 min. Keep `PlanMeter` UI unchanged.
4. Tests: server unit test for cache + dedupe + API-key → null (see `apps/server/test/claude-commands.test.ts`, `fake-adapter.ts`).

## B. Verify and commit everything pending
1. `pnpm typecheck` and `pnpm test`. Fix only real errors; do not restyle.
2. Uncommitted UI work to include (already done by hand, review briefly): `apps/web/src/{Overview.tsx,overview.css,overviewModel.ts,Parallel.tsx,App.tsx,SettingsPage.tsx,glass.css}`, `apps/web/src/shell/*` (Sidebar, Topbar, AppShell, CommandBar, InlineSearch, shellIcons, PlanMeter.tsx new, shell-vx.css), `packages/shared/src/settings.ts`, `docs/`.
3. Never commit `.env*` (except `.env.example`), `*.dump`, `.oluza-upgrade-backups/`.
4. Commit in 3 logical commits: `feat(shell): …`, `feat(overview): …`, `feat(usage): …`. Report a short summary + any test you had to change and why.
