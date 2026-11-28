# 03 — Unify the design across remaining pages  (model: Opus)

Same reference style as prompt 02 (Overview: `overview.css`, `glass.css`, sidebar active style in `shell/shell-vx.css`).
Pages, in order (commit after each): Projects (`Projects.tsx`), Team (`Team.tsx`, `team.css`), Settings (`SettingsPage.tsx`, `Settings.tsx`, `settings.css`, `appSettings.css`), Agents (`Agents.tsx`, `agents.css`), Skills (`Skills.tsx`, `SkillsRail.tsx`, `skills.css`), Activity (`Activity*.tsx`, `activity.css`), Brain (`Brain*.tsx`, `brain.css`), Review (`Review*.tsx`, `review.css`).
Rules: shared card/header/row/pill/button primitives — extract them to `apps/web/src/ui.css` (+ tiny `PageParts.tsx` helpers if needed) and make Overview use them too, so there is ONE source. Radii 12/16/20, 8px spacing grid, no filled-accent active states, Inter for numbers, RTL. No behavior changes. `pnpm typecheck` per page. Commit `style(<page>): unify design`.
