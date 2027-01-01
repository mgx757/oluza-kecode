import { useEffect, useMemo, useRef, useState } from "react";
import { apiLinks, ARCH_BOX, archLayout, archRoot, archView, fileCycles, type ArchFile, type ArchLens, type ArchMap, type ArchNode, type ClientCommand } from "@seework/shared";
import { composerText as tx, serverText } from "../composerLocale";
import { relTime } from "../sidebarModel";

/** الخريطة المعمارية: مجلدات المشروع وملفاته وعلاقاتها. السهم من اللي يستخدم إلى اللي يعتمد عليه */

export interface ArchState {
  map?: ArchMap;
  busy?: boolean;
  error?: string;
}

const parent = (at: string) => at.replace(/[^/]+\/$/, "");
const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);
const KIND: Record<ArchNode["kind"], () => string> = {
  folder: () => tx("مجلد", "Folder"),
  component: () => tx("مكوّن واجهة", "Component"),
  code: () => tx("ملف كود", "Code file"),
  style: () => tx("تنسيق", "Styles"),
  data: () => tx("مخطط بيانات", "Data schema"),
  route: () => tx("مسار API", "API route"),
  table: () => tx("جدول", "Table"),
};

export interface ArchHit {
  path: string;
  /** اسم دالة أو مكوّن داخله */
  symbol?: string;
}
/** بحث بالملفات أولاً ثم بالأسماء المصدّرة */
export function searchArch(files: readonly ArchFile[], query: string, max = 10): ArchHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const base = (p: string) => p.slice(p.lastIndexOf("/") + 1).toLowerCase();
  const byFile = files.filter((f) => f.path.toLowerCase().includes(q)).sort((a, b) => Number(!base(a.path).startsWith(q)) - Number(!base(b.path).startsWith(q)) || a.path.length - b.path.length).map((f): ArchHit => ({ path: f.path }));
  const bySymbol = files.flatMap((f) => f.symbols.filter((s) => s.name.toLowerCase().includes(q)).map((s): ArchHit => ({ path: f.path, symbol: s.name }))).sort((a, b) => a.symbol!.length - b.symbol!.length);
  return [...byFile.slice(0, Math.ceil(max / 2)), ...bySymbol].slice(0, max);
}

/** وش يستخدم العنصر، ومين يستخدمه، بأسماء الملفات. المجلد: من برّاه بس */
export function archRelations(files: readonly ArchFile[], id: string): { uses: string[]; usedBy: string[] } {
  const mine = (p: string) => (id.endsWith("/") ? p.startsWith(id) : p === id);
  const uses = new Set<string>();
  const usedBy = new Set<string>();
  for (const f of files) {
    if (mine(f.path)) for (const u of f.uses) if (!mine(u)) uses.add(u);
    if (!mine(f.path) && f.uses.some(mine)) usedBy.add(f.path);
  }
  return { uses: [...uses].sort(), usedBy: [...usedBy].sort() };
}

function Links(props: { title: string; items: readonly string[]; onPick: (path: string) => void }) {
  const [all, setAll] = useState(false);
  if (!props.items.length) return null;
  const shown = all ? props.items : props.items.slice(0, 8);
  return (
    <div>
      <h4>{props.title} ({props.items.length})</h4>
      <ul>{shown.map((p) => <li key={p}><button type="button" className="auto-link" onClick={() => props.onPick(p)}><bdi dir="ltr">{p}</bdi></button></li>)}</ul>
      {props.items.length > shown.length && <button type="button" className="auto-link small-text" onClick={() => setAll(true)}>{tx("اعرض الكل", "Show all")}</button>}
    </div>
  );
}

export function ArchMapView(props: { sessionId: string; state: ArchState | undefined; connected: boolean; send: (cmd: ClientCommand) => boolean | void; onAsk: (text: string) => void }) {
  const { sessionId, state, connected, send } = props;
  const map = state?.map;
  const load = () => void send({ type: "arch-map", sessionId });
  useEffect(() => {
    if (connected && !state) load();
  }, [connected, sessionId, !state]); // eslint-disable-line react-hooks/exhaustive-deps

  const files = useMemo(() => map?.files ?? [], [map]);
  const root = useMemo(() => archRoot(files), [files]);
  const [lens, setLens] = useState<ArchLens>("code");
  const [folder, setFolder] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [zoom, setZoom] = useState(1);
  const [showCycles, setShowCycles] = useState(false);
  // مجلد انحذف بعد تحديث الخريطة: نرجع للبداية
  const at = folder !== null && files.some((f) => f.path.startsWith(folder)) ? folder : root;
  const view = useMemo(() => archView(files, lens, at, picked ?? undefined), [files, lens, at, picked]);
  const layout = useMemo(() => archLayout(view), [view]);
  const loops = useMemo(() => fileCycles(files), [files]);
  const has = useMemo(() => ({ api: files.some((f) => f.routes.length), data: files.some((f) => f.tables.length) }), [files]);

  const canvas = useRef<HTMLDivElement>(null);
  const spot = layout.nodes.find((n) => n.id === picked);
  // ملف جاء من البحث أو من قائمة العلاقات ممكن يكون برا الشاشة؛ اللي ظاهر ما نحركه
  useEffect(() => {
    const el = canvas.current;
    if (!el || !spot) return;
    const [x, y] = [spot.x * zoom, spot.y * zoom];
    if (x < el.scrollLeft || x + ARCH_BOX.width * zoom > el.scrollLeft + el.clientWidth) el.scrollLeft = x - (el.clientWidth - ARCH_BOX.width * zoom) / 2;
    if (y < el.scrollTop || y + ARCH_BOX.height * zoom > el.scrollTop + el.clientHeight) el.scrollTop = y - (el.clientHeight - ARCH_BOX.height * zoom) / 2;
  }, [spot?.id, spot?.x, spot?.y]); // eslint-disable-line react-hooks/exhaustive-deps

  const again = <button type="button" className="btn small" disabled={!connected || state?.busy} onClick={load}>{state?.busy ? tx("جارٍ القراءة…", "Reading…") : tx("إعادة القراءة", "Read again")}</button>;
  if (!map) return state?.error ? <><p className="muted" role="status">{serverText(state.error)}</p>{again}</> : <p className="muted" role="status">{tx("جارٍ قراءة كود المشروع…", "Reading the project's code…")}</p>;
  if (!files.length) return <><p className="muted">{tx("لم نجد ملفات كود نعرف لغتها في هذا المشروع.", "We found no code files in a language we know.")}</p>{again}</>;

  const go = (path: string) => {
    setLens("code");
    setFolder(path.endsWith("/") ? parent(path) : folderOf(path));
    setPicked(path);
    setQuery("");
    setShowCycles(false);
  };
  const enter = (id: string) => {
    setFolder(id);
    setPicked(null);
  };
  const near = new Set(picked ? view.edges.flatMap((e) => (e.from === picked ? [e.to] : e.to === picked ? [e.from] : [])) : []);
  const placed = new Map(layout.nodes.map((n) => [n.id, n]));
  const node = view.nodes.find((n) => n.id === picked);
  const file = files.find((f) => f.path === picked);
  const relations = node && (node.kind === "folder" || file) ? archRelations(files, node.id) : null;
  const callers = node?.kind === "route" ? apiLinks(files).filter((l) => `${l.route.method} ${l.route.path}` === node.id).map((l) => l.from) : [];
  const hits = searchArch(files, query);
  const crumbs = at.slice(root.length).split("/").filter(Boolean);

  return (
    <div className="arch">
      <div className="arch-bar">
        <div role="group" aria-label={tx("ما الذي يُعرض", "What to show")} className="arch-lens">
          {([["code", tx("الكود", "Code"), true], ["api", "API", has.api], ["data", tx("البيانات", "Data"), has.data]] as const).filter(([, , on]) => on).map(([id, label]) => (
            <button key={id} type="button" className="btn small" aria-pressed={lens === id} onClick={() => { setLens(id); setPicked(null); }}>{label}</button>
          ))}
        </div>
        <div className="arch-search">
          <input type="search" className="input" dir={query ? "auto" : undefined} aria-label={tx("ابحث عن ملف أو دالة", "Find a file or function")} placeholder={tx("ابحث عن ملف أو دالة", "Find a file or function")} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => {
            if (e.key === "Enter" && hits[0]) go(hits[0].path);
            if (e.key === "Escape") setQuery("");
          }} />
          {query.trim() && (
            <ul>{hits.length ? hits.map((h) => <li key={`${h.path}:${h.symbol ?? ""}`}><button type="button" onClick={() => go(h.path)}>{h.symbol && <strong dir="ltr">{h.symbol}</strong>}<bdi dir="ltr" className="muted">{h.path}</bdi></button></li>) : <li className="muted">{tx("لا توجد نتائج.", "No results.")}</li>}</ul>
          )}
        </div>
        {loops.length > 0 && <button type="button" className="btn small" aria-pressed={showCycles} onClick={() => { setShowCycles(!showCycles); setPicked(null); }}>{tx(`اعتماد دائري (${loops.length})`, `Circular (${loops.length})`)}</button>}
        <button type="button" className="btn small" aria-label={tx("تصغير", "Zoom out")} disabled={zoom <= 0.5} onClick={() => setZoom((z) => Math.round((z - 0.25) * 100) / 100)}>−</button>
        <button type="button" className="btn small" aria-label={tx("تكبير", "Zoom in")} disabled={zoom >= 1.5} onClick={() => setZoom((z) => Math.round((z + 0.25) * 100) / 100)}>+</button>
        <button type="button" className="btn small" disabled={!connected || state?.busy} onClick={load} title={tx(`آخر قراءة ${relTime(map.at)}`, `Last read ${relTime(map.at)}`)}>{state?.busy ? tx("جارٍ القراءة…", "Reading…") : tx("حدّث", "Refresh")}</button>
      </div>
      {state?.error && <p className="form-error" role="alert">{serverText(state.error)}</p>}
      {lens === "code" && (
        <nav className="arch-path" dir="ltr" aria-label={tx("المجلد الحالي", "Current folder")}>
          <button type="button" className="auto-link" disabled={!crumbs.length} onClick={() => enter(root)}>{root || "/"}</button>
          {crumbs.map((c, i) => <button key={i} type="button" className="auto-link" disabled={i === crumbs.length - 1} onClick={() => enter(`${root}${crumbs.slice(0, i + 1).join("/")}/`)}>{c}/</button>)}
        </nav>
      )}
      <div className="arch-main">
        <div className="arch-canvas" dir="ltr" ref={canvas}>
          <svg width={layout.width * zoom} height={layout.height * zoom} viewBox={`0 0 ${layout.width} ${layout.height}`} role="group" aria-label={tx("خريطة المشروع", "Project map")}>
            <defs>
              {["", "-on"].map((s) => <marker key={s} id={`arch-arrow${s}`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0L8 4L0 8Z" className={`arch-head${s}`} /></marker>)}
            </defs>
            {view.edges.map((e) => {
              const [a, b] = [placed.get(e.from), placed.get(e.to)];
              if (!a || !b) return null;
              const on = picked === e.from || picked === e.to;
              const down = b.y > a.y;
              const [x1, x2] = [a.x + ARCH_BOX.width / 2, b.x + ARCH_BOX.width / 2];
              const [y1, y2] = down ? [a.y + ARCH_BOX.height, b.y] : [a.y, b.y + ARCH_BOX.height];
              // نفس الصف: قوس من فوق
              const d = a.y === b.y ? `M${x1} ${a.y}C${x1} ${a.y - 34} ${x2} ${b.y - 34} ${x2} ${b.y}` : `M${x1} ${y1}C${x1} ${(y1 + y2) / 2} ${x2} ${(y1 + y2) / 2} ${x2} ${y2}`;
              return <path key={`${e.from}>${e.to}`} d={d} className={`arch-edge ${on ? "on" : picked ? "dim" : ""}`} strokeWidth={1 + Math.min(3, Math.log2(e.count))} markerEnd={`url(#arch-arrow${on ? "-on" : ""})`} />;
            })}
            {layout.nodes.map((n) => {
              const on = n.id === picked;
              const label = n.label.length > 21 ? `${n.label.slice(0, 20)}…` : n.label;
              return (
                <g key={n.id} role="button" tabIndex={0} aria-pressed={on} aria-label={`${KIND[n.kind]()}: ${n.label}`} transform={`translate(${n.x} ${n.y})`} className={`arch-node ${n.kind} ${on ? "on" : ""} ${picked && !on && !near.has(n.id) ? "dim" : ""}`}
                  onClick={() => { setPicked(on ? null : n.id); setShowCycles(false); }}
                  onDoubleClick={() => n.kind === "folder" && enter(n.id)}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter" && e.key !== " ") return;
                    e.preventDefault();
                    if (e.key === "Enter" && on && n.kind === "folder") enter(n.id);
                    else setPicked(on ? null : n.id);
                  }}>
                  <title>{n.id}</title>
                  <rect width={ARCH_BOX.width} height={ARCH_BOX.height} rx={8} />
                  <text x={12} y={n.kind === "folder" ? 20 : 28}>{label}</text>
                  {n.kind === "folder" && <text x={12} y={36} className="sub">{tx(`\u2067${n.files} ملف\u2069`, `${n.files} files`)}</text>}
                </g>
              );
            })}
          </svg>
        </div>
        <aside className="arch-side" aria-label={tx("التفاصيل", "Details")}>
          {showCycles ? (
            <>
              <h3>{tx("اعتماد دائري", "Circular dependencies")}</h3>
              <p className="muted small-text">{tx("كل مجموعة ملفاتها تعتمد على بعضها في حلقة، فيصعب تعديل أحدها وحده.", "The files in each group depend on each other in a loop, which makes one hard to change alone.")}</p>
              {loops.slice(0, 20).map((c) => <Links key={c[0]} title={tx("حلقة", "Loop")} items={c} onPick={go} />)}
            </>
          ) : !node ? (
            <p className="muted">{lens === "code" ? tx("السهم يبدأ من الملف الذي يستخدم غيره. اختر مربعاً لترى علاقاته.", "An arrow starts at the file that uses another. Pick a box to see how it's connected.") : tx("اختر مربعاً لترى علاقاته.", "Pick a box to see how it's connected.")}</p>
          ) : (
            <>
              <h3><bdi dir="ltr">{node.label}</bdi></h3>
              <p className="muted small-text">{KIND[node.kind]()}{file && <> · {tx(`${file.lines} سطر`, `${file.lines} lines`)}</>}</p>
              <div className="arch-actions">
                {node.kind === "folder" && <button type="button" className="btn small primary" onClick={() => enter(node.id)}>{tx("ادخل المجلد", "Open the folder")}</button>}
                {(file || node.kind === "folder") && <button type="button" className="btn small" onClick={() => props.onAsk(`${node.id}\n`)}>{tx("اسأل الوكيل عنه", "Ask the agent about it")}</button>}
                {lens !== "code" && file && <button type="button" className="btn small" onClick={() => go(file.path)}>{tx("مكانه في الكود", "Show in the code")}</button>}
              </div>
              {node.kind === "route" && <Links title={tx("تستدعيه", "Called by")} items={[...new Set(callers)]} onPick={go} />}
              {node.kind === "route" && <Links title={tx("معرّف في", "Defined in")} items={files.filter((f) => f.routes.some((r) => `${r.method} ${r.path}` === node.id)).map((f) => f.path)} onPick={go} />}
              {node.kind === "table" && ([[true, tx("معرّف في", "Defined in")], [undefined, tx("يُستعلم عنه في", "Queried in")]] as const).map(([defines, title]) => <Links key={title} title={title} items={files.filter((f) => f.tables.some((t) => `table:${t.name.toLowerCase()}` === node.id && t.defines === defines)).map((f) => f.path)} onPick={go} />)}
              {relations && <Links title={tx("يستخدمه", "Used by")} items={relations.usedBy} onPick={go} />}
              {relations && <Links title={tx("يستخدم", "Uses")} items={relations.uses} onPick={go} />}
              {file && file.symbols.length > 0 && (
                <div>
                  <h4>{tx("يصدّر", "Exports")} ({file.symbols.length})</h4>
                  <ul dir="ltr">{file.symbols.slice(0, 30).map((s) => <li key={`${s.name}:${s.line}`}><code>{s.name}</code> <span className="muted small-text">:{s.line}</span></li>)}</ul>
                </div>
              )}
              {file && file.packages.length > 0 && <div><h4>{tx("حزم خارجية", "Packages")}</h4><p dir="ltr" className="small-text">{file.packages.join(", ")}</p></div>}
            </>
          )}
        </aside>
      </div>
      <p className="muted small-text">
        {view.hidden > 0 && <>{tx(`لا تظهر ${view.hidden} ملفات أقل ارتباطاً؛ تجدها بالبحث. `, `${view.hidden} less connected files aren't drawn; find them with search. `)}</>}
        {map.skipped ? <>{tx(`المشروع كبير، فلم يُقرأ ${map.skipped} ملف. `, `The project is large, so ${map.skipped} files weren't read. `)}</> : null}
        {tx("الخريطة من نص الكود، فلا يظهر فيها ما يُحمّل بمتغير وقت التشغيل.", "The map comes from the code's text, so anything loaded by a variable at run time doesn't appear.")}
      </p>
    </div>
  );
}
