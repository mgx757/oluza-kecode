import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiLinks, fileCycles, type ArchMap } from "@seework/shared";
import { blankComments, buildArchMap, describeFile, resolveJs } from "../src/archMap.js";

/** الخريطة المعمارية: العلاقات من نص الكود، لكل لغة ندعمها */

let root = "";
const put = (files: Record<string, string>) => {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  }
};
const build = async (files: Record<string, string>): Promise<ArchMap> => {
  put(files);
  return buildArchMap(root);
};
const uses = (m: ArchMap) => Object.fromEntries(m.files.filter((f) => f.uses.length).map((f) => [f.path, f.uses]));
const at = (m: ArchMap, p: string) => m.files.find((f) => f.path === p)!;

beforeEach(() => void (root = mkdtempSync(path.join(os.tmpdir(), "seework-arch-"))));
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe("الاستيراد", () => {
  it("التعليقات تنمسح والنصوص والأسطر تبقى", () => {
    const src = 'a // x\n/* import "y"\n*/ "http://z" `// t`\n';
    const out = blankComments(src);
    expect(out).toHaveLength(src.length);
    expect(out).toBe('a     \n             \n   "http://z" `// t`\n');
  });

  it("TypeScript: نسبي و‎.js و‎index واختصار tsconfig وحزمة في المستودع وخارجية، والتعليق والاختبار ما ينحسبون", async () => {
    const m = await build({
      "package.json": '{"name":"root"}',
      "apps/web/tsconfig.json": '{ // تعليق\n "compilerOptions": { "paths": { "@/*": ["./src/*"] }, }, }',
      "apps/web/src/App.tsx": 'import React from "react";\nimport {\n  a,\n  b,\n} from "./lib";\nimport { c } from "@/util/c.js";\nimport "./app.css";\nimport { s } from "@org/shared";\nimport { d } from "@org/shared/deep";\n// import { no } from "./nope";\nexport { z } from "./z";\nconst L = () => import("./Lazy");\nexport function App() { return null }\nexport const helper = 1;\n',
      "apps/web/src/lib/index.ts": 'import fs from "node:fs";\nimport x from "lodash/get";\nexport const a = 1;',
      "apps/web/src/util/c.ts": "export type C = 1;",
      "apps/web/src/app.css": '@import "./base";',
      "apps/web/src/base.css": "",
      "apps/web/src/z.ts": "export const z = 1;",
      "apps/web/src/Lazy.tsx": "export default function Lazy() {}",
      "apps/web/src/App.test.tsx": 'import { App } from "./App";',
      "packages/shared/package.json": '{"name":"@org/shared"}',
      "packages/shared/src/index.ts": "export const s = 1;",
      "packages/shared/src/deep.ts": "export const d = 1;",
      "node_modules/react/index.js": "",
    });
    expect(uses(m)).toEqual({
      "apps/web/src/App.tsx": ["apps/web/src/lib/index.ts", "apps/web/src/z.ts", "apps/web/src/util/c.ts", "packages/shared/src/index.ts", "packages/shared/src/deep.ts", "apps/web/src/app.css", "apps/web/src/Lazy.tsx"].sort((a, b) => at(m, "apps/web/src/App.tsx").uses.indexOf(a) - at(m, "apps/web/src/App.tsx").uses.indexOf(b)),
      "apps/web/src/app.css": ["apps/web/src/base.css"],
    });
    expect(at(m, "apps/web/src/App.tsx")).toMatchObject({ kind: "component", packages: ["react"], symbols: [{ name: "App", line: 13 }, { name: "helper", line: 14 }] });
    expect(at(m, "apps/web/src/lib/index.ts")).toMatchObject({ kind: "code", packages: ["lodash"] });
    expect(m.files.map((f) => f.path)).not.toContain("apps/web/src/App.test.tsx");
  });

  it("استيراد الأنواع علاقة، بس ما يسوي اعتماداً دائرياً", async () => {
    const m = await build({
      "a.ts": 'import type { B } from "./b";\nimport { type C, type D as E } from "./c";\nimport { type F, g } from "./d";\nimport type from "./e";\n',
      "b.ts": 'import { a } from "./a";', "c.ts": 'import { a } from "./a";', "d.ts": 'import { a } from "./a";', "e.ts": "",
    });
    expect(at(m, "a.ts")).toMatchObject({ uses: ["b.ts", "c.ts", "e.ts"].concat("d.ts").sort((x, y) => at(m, "a.ts").uses.indexOf(x) - at(m, "a.ts").uses.indexOf(y)), types: ["b.ts", "c.ts"] });
    expect(fileCycles(m.files).map((c) => [...c].sort())).toEqual([["a.ts", "d.ts"]]);
  });

  it("Python وGo وJava وRust وPHP وRuby", async () => {
    const m = await build({
      "py/shop/__init__.py": "", "py/shop/cart.py": "from .models import Item, Cart\nfrom . import util\nfrom shop.db import conn\nimport requests\n", "py/shop/models.py": "class Item: pass", "py/shop/util.py": "", "py/shop/db.py": "",
      "go/go.mod": "module example.com/shop\n", "go/main.go": 'package main\nimport (\n\t"fmt"\n\t"example.com/shop/store"\n)\n', "go/store/store.go": "package store\nfunc Open() {}\n",
      "j/src/com/shop/App.java": "import com.shop.model.Cart;\nimport java.util.List;\npublic class App {}", "j/src/com/shop/model/Cart.java": "public class Cart {}",
      "r/src/main.rs": "mod store;\nuse crate::store::item::Item;\n", "r/src/store/mod.rs": "pub mod item;", "r/src/store/item.rs": "pub struct Item;",
      "p/app/Http/Home.php": "<?php\nuse App\\Models\\User;\n", "p/app/Models/User.php": "<?php class User {}",
      "b/a.rb": "require_relative 'lib/b'\n", "b/lib/b.rb": "",
    });
    expect(uses(m)).toEqual({
      "py/shop/cart.py": ["py/shop/models.py", "py/shop/util.py", "py/shop/db.py"],
      "go/main.go": ["go/store/store.go"],
      "j/src/com/shop/App.java": ["j/src/com/shop/model/Cart.java"],
      "r/src/main.rs": ["r/src/store/mod.rs", "r/src/store/item.rs"],
      "r/src/store/mod.rs": ["r/src/store/item.rs"],
      "p/app/Http/Home.php": ["p/app/Models/User.php"],
      "b/a.rb": ["b/lib/b.rb"],
    });
    expect(at(m, "py/shop/cart.py").packages).toEqual(["requests"]);
  });
});

describe("API والبيانات", () => {
  it("المسارات ومن يستدعيها، والطلب ما ينحسب تعريفاً", async () => {
    const m = await build({
      "server/users.ts": 'app.get("/users/:id", (q, r) => {});\nrouter.post("/users", save);\n',
      "app/api/(shop)/orders/[id]/route.ts": "export async function GET() {}\nexport const DELETE = 1;\n",
      "server/main.py": '@app.get("/health")\ndef health(): pass\n',
      "web/api.ts": 'export const user = (id) => fetch(`${BASE}/api/users/${id}`);\nfetch("/api/users", { method: "POST" });\naxios.delete<Order>(`/api/orders/${id}`);\nfetch("https://other.example.com/users");\nfetch(url);\n',
    });
    expect(at(m, "server/users.ts").routes).toEqual([{ method: "GET", path: "/users/:id", line: 1 }, { method: "POST", path: "/users", line: 2 }]);
    expect(at(m, "app/api/(shop)/orders/[id]/route.ts").routes.map((r) => `${r.method} ${r.path}`)).toEqual(["GET /api/orders/[id]", "DELETE /api/orders/[id]"]);
    expect(at(m, "server/main.py").routes).toEqual([{ method: "GET", path: "/health", line: 1 }]);
    expect(at(m, "web/api.ts").routes).toEqual([]);
    expect(at(m, "web/api.ts").calls).toHaveLength(3);
    expect(apiLinks(m.files).map((l) => [l.to, `${l.route.method} ${l.route.path}`])).toEqual([["server/users.ts", "GET /users/:id"], ["server/users.ts", "POST /users"], ["app/api/(shop)/orders/[id]/route.ts", "DELETE /api/orders/[id]"]]);
  });

  it("مسار برقم صريح يطابق المتغير، والجذر، وطلبان بدون فاصلة منقوطة", async () => {
    const file = (path: string, routes: [string, string][], calls: [string, string][]) => ({ path, lines: 1, kind: "code" as const, symbols: [], uses: [], packages: [], types: [], tables: [], routes: routes.map(([method, p]) => ({ method, path: p, line: 1 })), calls: calls.map(([method, p]) => ({ method, path: p, line: 1 })) });
    const files = [file("s.ts", [["GET", "/users/:id"], ["GET", "/users/me"], ["GET", "/"]], []), file("c.ts", [], [["GET", "/api/users/42"], ["GET", "/users/me"], ["GET", "/"], ["GET", "/other/42"], ["GET", "/users/${user?.id}"]])];
    expect(apiLinks(files as never).map((l) => l.route.path)).toEqual(["/users/:id", "/users/me", "/", "/users/:id"]);
    const r = describeFile({ known: new Set(), packages: new Map(), aliases: [], goModules: [] } as never, "a.ts", 'fetch("/")\nfetch("/users")\nfetch("/orders", { method: "POST" })\n');
    expect(r.calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /", "GET /users", "POST /orders"]);
    const known = { known: new Set(["foo.ts", "foo.mts", "foo.cts", "bar.tsx"]), packages: new Map(), aliases: [], goModules: [] };
    expect(["./foo.js", "./foo.mjs", "./foo.cjs", "./bar.js", "./bar.jsx"].map((x) => resolveJs(known, "a.ts", x).file)).toEqual(["foo.ts", "foo.mts", "foo.cts", "bar.tsx", "bar.tsx"]);
    expect(resolveJs(known, "a.ts", "./foo.jsx").file).toBe("foo.ts");
    const sql = describeFile({ known: new Set(), packages: new Map(), aliases: [], goModules: [] } as never, "a.sql", "-- CREATE TABLE retired (id int);\nCREATE TABLE public.users (note text default '-- x');\n");
    expect(sql.tables.map((t) => [t.name, t.line])).toEqual([["users", 2]]);
  });

  it("الجداول: التعريف والاستعلام، وكلام عادي فيه from ما ينحسب", async () => {
    const m = await build({
      "db/init.sql": "CREATE TABLE IF NOT EXISTS public.users (id int);\ncreate table orders (id int);",
      "schema.prisma": "model Invoice {\n id Int\n}",
      "src/q.ts": 'const a = db.query("SELECT * FROM users JOIN orders");\nconst t = "taken from somewhere";\nprisma.invoice.findMany();',
    });
    expect(at(m, "db/init.sql")).toMatchObject({ kind: "data", tables: [{ name: "users", line: 1, defines: true }, { name: "orders", line: 2, defines: true }] });
    expect(at(m, "src/q.ts").tables).toEqual([{ name: "users", line: 1 }, { name: "orders", line: 1 }, { name: "Invoice", line: 3 }]);
  });
});
