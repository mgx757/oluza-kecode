/** الخريطة المعمارية: ملفات المشروع وعلاقاتها كما هي مكتوبة في الكود (بدون نموذج)، وحساب اللي ينرسم منها */

export interface ArchSymbol {
  name: string;
  line: number;
}
/** مسار API: معرّف في الملف، أو الملف يستدعيه */
export interface ArchRoute {
  method: string;
  path: string;
  line: number;
}
export interface ArchFile {
  path: string;
  lines: number;
  /** component = واجهة، style = تنسيق، data = مخطط قاعدة بيانات */
  kind: "code" | "component" | "style" | "data";
  /** اللي يصدّره */
  symbols: ArchSymbol[];
  /** ملفات المشروع اللي يستخدمها */
  uses: string[];
  /** منها اللي للأنواع بس (import type): تختفي وقت التشغيل، فما تنحسب في الاعتماد الدائري */
  types?: string[];
  /** حزم خارجية */
  packages: string[];
  routes: ArchRoute[];
  calls: ArchRoute[];
  /** جداول يعرّفها أو يستعلم عنها */
  tables: { name: string; line: number; defines?: true }[];
}
export interface ArchMap {
  files: ArchFile[];
  at: number;
  /** ملفات ما دخلت لأن المشروع كبير */
  skipped?: number;
}

export type ArchLens = "code" | "api" | "data";
export interface ArchNode {
  /** مسار ملف، أو مجلد ينتهي بـ /، أو «METHOD /path»، أو «table:name» */
  id: string;
  label: string;
  kind: "folder" | "component" | "code" | "style" | "data" | "route" | "table";
  /** عدد الملفات في المجلد */
  files?: number;
}
export interface ArchEdge {
  from: string;
  to: string;
  /** كم علاقة ملف بملف داخلها */
  count: number;
}
export interface ArchView {
  nodes: ArchNode[];
  edges: ArchEdge[];
  /** ما انرسمت لأنها كثيرة: الأقل ارتباطاً */
  hidden: number;
}

/** أكثر مربعات تنقري مع بعض */
export const MAX_ARCH_NODES = 36;

const baseName = (p: string) => p.replace(/\/$/, "").split("/").at(-1) ?? p;

/** المجلد اللي نبدأ منه: نتخطى المجلدات اللي فيها مجلد واحد بس */
export function archRoot(files: readonly Pick<ArchFile, "path">[], at = ""): string {
  for (;;) {
    const next = new Set(files.filter((f) => f.path.startsWith(at)).map((f) => f.path.slice(at.length).split("/")).map((p) => (p.length > 1 ? `${p[0]}/` : "")));
    if (next.size !== 1 || next.has("")) return at;
    at += [...next][0];
  }
}

/** شكل واحد لمسار API: المتغيرات «*»، وبدون الخادم والاستعلام */
export function routeKey(path: string): string {
  const p = path.replace(/\$\{[^}]*\}/g, "*").replace(/^https?:\/\/[^/]+/i, "").replace(/[?#].*$/, "").replace(/:\w+\??|\{[^}]*\}|<[^>]*>|\[\[?\.{0,3}[\w-]+\]?\]/g, "*").replace(/\/+/g, "/").replace(/\/$/, "");
  return p || "/";
}

interface ApiLink {
  from: string;
  to: string;
  route: ArchRoute;
}
/** الواجهة تعيد الرسم مع كل اختيار، والعلاقات ما تتغيّر إلا مع قراءة جديدة */
const linked = new WeakMap<readonly ArchFile[], ApiLink[]>();

/** ملفات تستدعي مساراً معرّفاً في ملف ثاني */
export function apiLinks(files: readonly ArchFile[]): ApiLink[] {
  const known = linked.get(files);
  if (known) return known;
  const routes = files.flatMap((f) => f.routes.map((route) => {
    const key = routeKey(route.path);
    return { file: f.path, route, key, parts: key.split("/").slice(1) };
  }));
  const found = new Map<string, (typeof routes)[number] | undefined>();
  const find = (c: ArchRoute) => {
    const key = routeKey(c.path);
    const id = `${c.method} ${key}`;
    if (found.has(id)) return found.get(id);
    const parts = key.split("/").slice(1);
    const open = routes.filter((r) => c.method === "ANY" || r.route.method === "ANY" || c.method === r.route.method);
    const hit = open.find((r) => r.key === key)
      // الخادم ممكن يركّب مساراته تحت بادئة (/api)، وما تبان في ملف التعريف
      ?? open.find((r) => r.key !== "/" && key.endsWith(r.key))
      // ‎/users/42 يستدعي ‎/users/:id
      ?? open.find((r) => r.key.includes("*") && r.parts.some((p) => p !== "*") && r.parts.length <= parts.length && r.parts.every((p, i) => p === "*" || p === parts[parts.length - r.parts.length + i]));
    found.set(id, hit);
    return hit;
  };
  const out = files.flatMap((f) => f.calls.flatMap((c) => {
    const r = find(c);
    return r ? [{ from: f.path, to: r.file, route: r.route }] : [];
  }));
  linked.set(files, out);
  return out;
}

function trim(nodes: ArchNode[], edges: ArchEdge[], keep?: string): ArchView {
  if (nodes.length <= MAX_ARCH_NODES) return { nodes, edges, hidden: 0 };
  const degree = new Map<string, number>();
  for (const e of edges) for (const id of [e.from, e.to]) degree.set(id, (degree.get(id) ?? 0) + e.count);
  const score = (n: ArchNode) => (n.id === keep ? Infinity : (n.kind === "folder" ? 1e6 : 0) + (degree.get(n.id) ?? 0));
  const shown = new Set([...nodes].sort((a, b) => score(b) - score(a) || a.id.localeCompare(b.id)).slice(0, MAX_ARCH_NODES).map((n) => n.id));
  return { nodes: nodes.filter((n) => shown.has(n.id)), edges: edges.filter((e) => shown.has(e.from) && shown.has(e.to)), hidden: nodes.length - shown.size };
}

/** وش ينرسم داخل مجلد: مجلداته وملفاته والعلاقات بينها. keep = ملف مختار ما ينحذف لو كثرت */
export function archView(files: readonly ArchFile[], lens: ArchLens, at = "", keep?: string): ArchView {
  const edges = new Map<string, ArchEdge>();
  const link = (from: string, to: string) => {
    if (from === to) return;
    const key = `${from}\n${to}`;
    const e = edges.get(key);
    if (e) e.count++;
    else edges.set(key, { from, to, count: 1 });
  };
  const nodes = new Map<string, ArchNode>();
  const fileNode = (f: ArchFile) => nodes.set(f.path, { id: f.path, label: baseName(f.path), kind: f.kind });
  if (lens === "api") {
    const byPath = new Map(files.map((f) => [f.path, f]));
    const id = (r: ArchRoute) => `${r.method} ${r.path}`;
    for (const f of files) for (const r of f.routes) {
      nodes.set(id(r), { id: id(r), label: id(r), kind: "route" });
      fileNode(f);
      link(id(r), f.path);
    }
    for (const l of apiLinks(files)) {
      fileNode(byPath.get(l.from)!);
      link(l.from, id(l.route));
    }
    return trim([...nodes.values()], [...edges.values()], keep);
  }
  if (lens === "data") {
    for (const f of files) for (const t of f.tables) {
      const id = `table:${t.name.toLowerCase()}`;
      nodes.set(id, { id, label: t.name, kind: "table" });
      fileNode(f);
      link(f.path, id);
    }
    return trim([...nodes.values()], [...edges.values()], keep);
  }
  const place = (path: string): string | null => {
    if (!path.startsWith(at)) return null;
    const rest = path.slice(at.length);
    const cut = rest.indexOf("/");
    return cut < 0 ? path : `${at}${rest.slice(0, cut + 1)}`;
  };
  for (const f of files) {
    const id = place(f.path);
    if (!id) continue;
    if (id.endsWith("/")) nodes.set(id, { id, label: baseName(id), kind: "folder", files: (nodes.get(id)?.files ?? 0) + 1 });
    else fileNode(f);
    for (const u of f.uses) {
      const to = place(u);
      if (to) link(id, to);
    }
  }
  return trim([...nodes.values()], [...edges.values()].filter((e) => nodes.has(e.from) && nodes.has(e.to)), keep);
}

/** مجموعات تعتمد على بعضها في حلقة (Tarjan، بدون تكرار ذاتي للدالة: المشاريع الكبيرة سلاسلها طويلة) */
export function cycles(ids: readonly string[], out: ReadonlyMap<string, readonly string[]>): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const on = new Set<string>();
  const stack: string[] = [];
  const found: string[][] = [];
  for (const start of ids) {
    if (index.has(start)) continue;
    const work: { id: string; next: number }[] = [{ id: start, next: 0 }];
    while (work.length) {
      const top = work.at(-1)!;
      if (top.next === 0) {
        index.set(top.id, index.size);
        low.set(top.id, index.get(top.id)!);
        stack.push(top.id);
        on.add(top.id);
      }
      const to = (out.get(top.id) ?? [])[top.next++];
      if (to !== undefined) {
        if (!index.has(to)) work.push({ id: to, next: 0 });
        else if (on.has(to)) low.set(top.id, Math.min(low.get(top.id)!, index.get(to)!));
        continue;
      }
      // خلصت علاقاته؛ next زاد واحد بعد الآخر، فما يرجع لأول مرة
      work.pop();
      const up = work.at(-1);
      if (up) low.set(up.id, Math.min(low.get(up.id)!, low.get(top.id)!));
      if (low.get(top.id) === index.get(top.id)) {
        const group: string[] = [];
        for (let x = ""; x !== top.id;) {
          x = stack.pop()!;
          on.delete(x);
          group.push(x);
        }
        if (group.length > 1) found.push(group.reverse());
      }
    }
  }
  return found;
}

export const fileCycles = (files: readonly ArchFile[]): string[][] => cycles(files.map((f) => f.path), new Map(files.map((f) => [f.path, f.types ? f.uses.filter((u) => !f.types!.includes(u)) : f.uses])));

export interface ArchPlaced extends ArchNode {
  x: number;
  y: number;
}
export const ARCH_BOX = { width: 168, height: 46, gapX: 22, gapY: 62, perRow: 7 } as const;

/** صفوف من فوق لتحت: اللي يستخدم غيره فوق، واللي يعتمد عليه الباقي تحت. الحلقة كلها في صف واحد */
export function archLayout(view: Pick<ArchView, "nodes" | "edges">): { nodes: ArchPlaced[]; width: number; height: number } {
  const ids = view.nodes.map((n) => n.id);
  const out = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const e of view.edges) out.get(e.from)?.push(e.to);
  const group = new Map(ids.map((id) => [id, id]));
  for (const c of cycles(ids, out)) for (const id of c) group.set(id, c[0]!);
  // عمق كل مجموعة: أطول سلسلة توصل لها
  const down = new Map<string, Set<string>>();
  const indegree = new Map<string, number>([...new Set(group.values())].map((g) => [g, 0]));
  for (const e of view.edges) {
    const [a, b] = [group.get(e.from), group.get(e.to)];
    if (!a || !b || a === b) continue;
    const set = down.get(a) ?? new Set();
    if (!set.has(b)) indegree.set(b, indegree.get(b)! + 1);
    down.set(a, set.add(b));
  }
  const rank = new Map<string, number>();
  const ready = [...indegree].filter(([, n]) => !n).map(([g]) => g).sort();
  for (const g of ready) rank.set(g, 0);
  for (let i = 0; i < ready.length; i++) for (const b of down.get(ready[i]!) ?? []) {
    rank.set(b, Math.max(rank.get(b) ?? 0, rank.get(ready[i]!)! + 1));
    indegree.set(b, indegree.get(b)! - 1);
    if (!indegree.get(b)) ready.push(b);
  }
  const alone = new Set(ids.filter((id) => !view.edges.some((e) => e.from === id || e.to === id)));
  const layers: ArchNode[][] = [];
  for (const n of view.nodes) if (!alone.has(n.id)) (layers[rank.get(group.get(n.id)!) ?? 0] ??= []).push(n);
  // ترتيب كل صف حسب متوسط مكان اللي فوقه: خطوط أقل تقاطعاً
  const slot = new Map<string, number>();
  const rows: ArchNode[][] = [];
  for (const layer of layers) {
    if (!layer) continue;
    const pull = (n: ArchNode) => {
      const up = view.edges.filter((e) => e.to === n.id && slot.has(e.from)).map((e) => slot.get(e.from)!);
      return up.length ? up.reduce((a, b) => a + b, 0) / up.length : 0.5;
    };
    const sorted = layer.map((n) => ({ n, p: pull(n) })).sort((a, b) => a.p - b.p || a.n.id.localeCompare(b.n.id)).map((x) => x.n);
    for (let i = 0; i < sorted.length; i += ARCH_BOX.perRow) rows.push(sorted.slice(i, i + ARCH_BOX.perRow));
    sorted.forEach((n, i) => slot.set(n.id, (i % ARCH_BOX.perRow + 0.5) / Math.min(sorted.length, ARCH_BOX.perRow)));
  }
  // اللي ما له علاقات هنا في الآخر
  const rest = view.nodes.filter((n) => alone.has(n.id)).sort((a, b) => a.id.localeCompare(b.id));
  for (let i = 0; i < rest.length; i += ARCH_BOX.perRow) rows.push(rest.slice(i, i + ARCH_BOX.perRow));
  const wide = Math.max(1, ...rows.map((r) => r.length));
  const width = wide * (ARCH_BOX.width + ARCH_BOX.gapX) + ARCH_BOX.gapX;
  const nodes = rows.flatMap((r, y) => {
    const start = (width - r.length * (ARCH_BOX.width + ARCH_BOX.gapX) + ARCH_BOX.gapX) / 2;
    return r.map((n, i) => ({ ...n, x: start + i * (ARCH_BOX.width + ARCH_BOX.gapX), y: ARCH_BOX.gapX + y * (ARCH_BOX.height + ARCH_BOX.gapY) }));
  });
  return { nodes, width, height: ARCH_BOX.gapX * 2 + rows.length * (ARCH_BOX.height + ARCH_BOX.gapY) - ARCH_BOX.gapY };
}
