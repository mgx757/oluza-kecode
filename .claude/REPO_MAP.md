# Repo map: oluza-kecode
<!-- fingerprint: e1f44702d18d | generated: 2026-12-03T22:36 -->

**Stack:** Electron, TypeScript, Vitest, React, Vite · **PM:** pnpm · **Files:** 1085
**Git:** feat/opencode-engine · last: 5477396 feat: migrate UI icons to Fluent Regular (75 minutes ago)

## Packages & commands
- **(root)** `kecode`
  - dev: `node scripts/dev.mjs`
  - build: `pnpm -r build`
  - typecheck: `pnpm -r typecheck`
  - test: `pnpm -r --if-present test`
- **apps/server** `@kecode/server`
  - dev: `tsx watch src/index.ts`
  - build: `esbuild src/index.ts --bundle --platform=node --format=esm --target=node20 --outfile=dist/`
  - start: `node dist/index.js`
  - typecheck: `tsc --noEmit`
  - test: `vitest run`
- **apps/server/src/engines/codex-protocol** 
- **apps/web** `@kecode/web`
  - dev: `vite`
  - build: `tsc --noEmit && vite build`
  - typecheck: `tsc --noEmit`
  - test: `vitest run`
- **packages/shared** `@kecode/shared`
  - typecheck: `tsc --noEmit`

## Config at root
package.json, pnpm-workspace.yaml

## Entry points
- apps/server/src/index.ts
- apps/server/src/server.ts
- apps/server/src/engines/index.ts
- apps/web/src/main.tsx
- packages/shared/src/index.ts

## Structure (depth 3)
```
apps/
  desktop/
    main.cjs, preload.cjs, prepare.cjs
  server/
    package.json, tsconfig.json, vitest.config.ts
    scripts/
    src/
    test/
  web/
    dev-token.ts, index.html, package.json, THIRD_PARTY_NOTICES.md, tsconfig.json, vite.config.ts
    public/
    src/
    test/
brand/
  favicon.ico, favicon.svg, kecode-icon.svg, kecode-mark-dark.svg, kecode-mark.svg, preview.png
  png/
    kecode-icon-1024.png, kecode-icon-128.png, kecode-icon-16.png, kecode-icon-180.png, kecode-icon-192.png, kecode-icon-256.png, +6
design/
  approved/
    Main.dc.html, NewSession.dc.html, Welcome.dc.html
docs/
  audit-2026-10.md, claude-code-compat.md, review-2026-10-25.md
  design/
    command-composer-reference.html
  ui-shots/
    dark-1-home-after-reload.png, dark-2-empty-session.png, dark-3-session-menu-open.png, light-1-home-after-reload.png, light-2-empty-session.png, light-3-session-menu-open.png
    facelift-v2/
    v2-round2/
    v2-round3/
packages/
  shared/
    package.json, tsconfig.json
    src/
scripts/
  dev.mjs
```

## Notes
- (hand-written facts go here; kept across regenerations)
