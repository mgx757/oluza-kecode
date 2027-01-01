import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { archLayout, archRoot, archView, cycles, fileCycles, MAX_ARCH_NODES, routeKey, type ArchFile } from "@seework/shared";
import { ArchMapView, archRelations, searchArch } from "../src/seework/ArchMapView";

const file = (path: string, uses: string[] = [], over: Partial<ArchFile> = {}): ArchFile => ({ path, lines: 1, kind: "code", symbols: [], uses, packages: [], routes: [], calls: [], tables: [], ...over });
const files = [
  file("src/ui/App.tsx", ["src/ui/Cart.tsx", "src/lib/money.ts"], { kind: "component", symbols: [{ name: "App", line: 3 }] }),
  file("src/ui/Cart.tsx", ["src/lib/money.ts", "src/lib/api.ts"]),
  file("src/lib/money.ts", [], { symbols: [{ name: "formatMoney", line: 1 }] }),
  file("src/lib/api.ts", ["src/lib/log.ts"], { calls: [{ method: "GET", path: "/api/users/${id}", line: 1 }] }),
  file("src/lib/log.ts", ["src/lib/api.ts"]),
  file("src/server.ts", [], { routes: [{ method: "GET", path: "/users/:id", line: 1 }], tables: [{ name: "Users", line: 2, defines: true }] }),
];

describe("حساب الخريطة", () => {
  it("المجلد الوحيد ينتخطى، والعلاقات تتجمع على مستوى المجلد", () => {
    expect(archRoot(files)).toBe("src/");
    const v = archView(files, "code", "src/");
    expect(v.nodes.map((n) => [n.id, n.files])).toEqual([["src/ui/", 2], ["src/lib/", 3], ["src/server.ts", undefined]]);
    expect(v.edges).toEqual([{ from: "src/ui/", to: "src/lib/", count: 3 }]);
    expect(archView(files, "code", "src/ui/").edges).toEqual([{ from: "src/ui/App.tsx", to: "src/ui/Cart.tsx", count: 1 }]);
  });

  it("API: من يستدعي ← المسار ← ملفه، حتى مع بادئة", () => {
    expect([routeKey("/users/:id"), routeKey("https://x.y/users/${a.b}?q=1"), routeKey("/a/[id]/"), routeKey("/")]).toEqual(["/users/*", "/users/*", "/a/*", "/"]);
    expect(archView(files, "api").edges).toEqual([{ from: "GET /users/:id", to: "src/server.ts", count: 1 }, { from: "src/lib/api.ts", to: "GET /users/:id", count: 1 }]);
    expect(archView(files, "data").nodes.map((n) => n.id)).toEqual(["table:users", "src/server.ts"]);
  });

  it("الحلقات، ومنها سلسلة طويلة ما توقف الحساب", () => {
    expect(fileCycles(files)).toEqual([["src/lib/api.ts", "src/lib/log.ts"]]);
    const ids = Array.from({ length: 20_000 }, (_, i) => `n${i}`);
    expect(cycles(ids, new Map(ids.map((id, i) => [id, [`n${(i + 1) % ids.length}`]])))[0]).toHaveLength(20_000);
  });

  it("الرسم: اللي يستخدم فوق اللي يعتمد عليه، وبدون تراكب، والكثير ينقص ويبقى المختار", () => {
    const { nodes } = archLayout(archView(files, "code", "src/"));
    const y = (id: string) => nodes.find((n) => n.id === id)!.y;
    expect(y("src/ui/")).toBeLessThan(y("src/lib/"));
    expect(new Set(nodes.map((n) => `${n.x},${n.y}`)).size).toBe(nodes.length);
    const many = Array.from({ length: 80 }, (_, i) => file(`a/f${i}.ts`, i ? ["a/f0.ts"] : []));
    const v = archView(many, "code", "a/", "a/f79.ts");
    expect([v.nodes.length, v.hidden]).toEqual([MAX_ARCH_NODES, 80 - MAX_ARCH_NODES]);
    expect(v.nodes.map((n) => n.id)).toEqual(expect.arrayContaining(["a/f0.ts", "a/f79.ts"]));
    expect(archLayout({ nodes: [], edges: [] }).nodes).toEqual([]);
  });
});

describe("صفحة الخريطة", () => {
  it("البحث بالملف وبالدالة، والعلاقات من برّا المجلد", () => {
    expect(searchArch(files, "money")).toEqual([{ path: "src/lib/money.ts" }, { path: "src/lib/money.ts", symbol: "formatMoney" }]);
    expect(searchArch(files, " ")).toEqual([]);
    expect(archRelations(files, "src/lib/")).toEqual({ uses: [], usedBy: ["src/ui/App.tsx", "src/ui/Cart.tsx"] });
    expect(archRelations(files, "src/ui/Cart.tsx")).toEqual({ uses: ["src/lib/api.ts", "src/lib/money.ts"], usedBy: ["src/ui/App.tsx"] });
  });

  it("تنرسم، وتقول لو فشلت القراءة أو ما فيه كود", () => {
    const html = (state: Parameters<typeof ArchMapView>[0]["state"]) => renderToStaticMarkup(<ArchMapView sessionId="s" state={state} connected send={vi.fn()} onAsk={vi.fn()} />);
    expect(html({ map: { files, at: 1 } })).toContain("اعتماد دائري (1)");
    expect(html({ map: { files, at: 1 } })).toContain('aria-label="مجلد: ui"');
    expect(html({ error: "سبب" })).toContain("سبب");
    expect(html(undefined)).toContain("جارٍ قراءة كود المشروع");
    expect(html({ map: { files: [], at: 1 } })).toContain("لم نجد");
  });
});
