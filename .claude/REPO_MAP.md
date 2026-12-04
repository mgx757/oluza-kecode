# Repo map: oluza-kecode
<!-- fingerprint: 0b5577c642ae | generated: 2026-10-16T05:03 -->

**Stack:** TypeScript, Vitest, React, Vite · **PM:** pnpm · **Files:** 835
**Git:** ui/approved-design · last: e67a8a6 fix(web): محاذاة مسارات الملفات، وعنوان بديل أقصر للجلسة، وشبكة المحرّكات في الإعدادات (6 minutes ago)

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
  server/
    package.json, tsconfig.json, vitest.config.ts
    scripts/
    src/
    test/
  web/
    dev-token.ts, index.html, package.json, tsconfig.json, vite.config.ts
    src/
    test/
design/
  approved/
    Main.dc.html, NewSession.dc.html, Welcome.dc.html
packages/
  shared/
    package.json, tsconfig.json
    src/
scripts/
  dev.mjs
```

## Notes
- (hand-written facts go here; kept across regenerations)
