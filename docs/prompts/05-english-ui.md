# 05 — English UI (i18n)  (model: Opus)

No i18n exists yet; all strings are inline Arabic in `apps/web/src/**` and some in `packages/shared/src` (labels like `APPROVAL_MODE_LABEL`, settings registry in `settings.ts`).
1. Add a tiny typed i18n layer (no heavy deps): `apps/web/src/i18n/{index.ts,ar.ts,en.ts}`, `t(key, vars?)` + `useT()`; keys typed from `ar.ts` so a missing `en` key is a type error.
2. Language setting in `packages/shared/src/settings.ts` (ar default, en), shown in Settings. Switching sets `<html lang dir>` and works live.
3. RTL/LTR: replace physical CSS (left/right, margin-left…) with logical properties where it breaks LTR; check sidebar (fixed on the right in RTL → left in LTR), topbar order, floating AI button, popovers.
4. Migrate page by page (commit per page): shell, Overview, Workspace/Kecode, Tasks, Projects, Team, Settings, then the rest. Shared labels move to keys too.
5. Dates/numbers via `Intl` with the active locale.
`pnpm typecheck` + tests per step. Report remaining untranslated strings (script that greps Arabic letters outside i18n files).
