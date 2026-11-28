# 02 — Organize Workspace (Kecode) and Tasks pages  (model: Opus)

Goal: bring «مساحة العمل» (Kecode) and «المهام» to the same visual language as the Overview page, without changing behavior.

Reference style: `apps/web/src/overview.css` (`.ov-card`, `.ov-head`, `.ov-row`, `.ov-pill`, `.ov-btn`), glass rules in `apps/web/src/glass.css` (`:root[data-glass="on"]`), tokens in `tokens.css`. RTL Arabic. Accent `--accent` #168DCD. Inter for numbers.

Files:
- Workspace: `Parallel.tsx`, `parallel.css`, `kecode.css`, `Composer.tsx`, `SessionPicker.tsx`, `NewSessionPopover.tsx`.
- Tasks: `Tasks.tsx`, `TasksList.tsx`, `TasksRail.tsx`, `TaskDrawer.tsx`, `tasks.css`.

Do:
1. One consistent page header pattern (title + count pill + actions on the inline-end), same height/spacing as Overview cards. No greeting text.
2. Rails (sessions list / task lists): glass panel, 8px row rhythm, active row = the sidebar's style (light glass bg + 2px accent underline, NOT a filled accent block), hover = 5% white.
3. Empty states: centered, icon + one line + one primary button; no long paragraphs.
4. Tasks list rows: aligned columns (status dot, title, project chip, due, owner), group headers sticky inside the scroll area, quick-add field styled like the Overview inputs.
5. Remove visual noise: duplicate borders, nested cards inside cards, mixed radii (use 12/16/20 only).
6. Mobile ≤700px: rails collapse above content.
Constraints: CSS + markup only unless a component split is clearly needed; keep all ids/aria; no new deps. Run `pnpm typecheck`. Commit `style(workspace,tasks): unify with overview design`. Report before/after summary per page.
