import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { BRAIN_INJECT_MAX_BYTES, BRAIN_MAX_BYTES, BRAIN_MAX_DOCS, type BrainApplied, type BrainBudget, type BrainDoc, type BrainImport, type BrainScope, type ClientCommand, type SessionInfo } from "@seework/shared";
import { IconChevron } from "./icons";
import { SOURCE_LABEL, addDoc, addFilled, docBytes, kb, budgetKb, tokensLabel, brainDirty, brainProblem, brainUsage, deleteDoc, duplicateDoc, editDoc, moveDocTo, pickSelected, renameDoc } from "./brainModel";
import { BrainDocs, type MoveTarget } from "./BrainDocs";
import { InjectionBar } from "./BrainInjection";
import { Markdown } from "./markdown";
import { lsGet, lsSet } from "./sessionUi";

const BrainMd = lazy(() => import("./BrainMd"));
const MODE_KEY = "seework.brain.mode";
type EditMode = "write" | "preview" | "split";
const EDIT_MODES: { id: EditMode; icon: string; label: string }[] = [
  { id: "write", icon: "✎", label: "كتابة" },
  { id: "preview", icon: "👁", label: "معاينة" },
  { id: "split", icon: "◫", label: "جنباً إلى جنب" },
];
import { BrainRail, type BrainSel } from "./BrainRail";
import "./brain.css";
import { folderName, groupProjects, projectKey } from "./sidebarModel";
import type { BrainState } from "./useServer";

/**
 * الوثائق والمحرر لنطاق واحد: يشتغلون على مسودة محلية (الترتيب والعناوين والمحتوى والإضافة والحذف)،
 * وCtrl+S أو «حفظ» يرسل القائمة كاملة (ترتيبها = ترتيب الحقن). `saved` هو المحفوظ عند الخادم؛ لو تغيّر تُعاد المسودة منه.
 */
export function BrainWorkspace(props: {
  saved: BrainDoc[];
  error?: string;
  connected: boolean;
  onSave: (docs: BrainDoc[]) => void;
  scopeTitle: string;
  emptyHint: string;
  dropped: ReadonlySet<string>;
  imports: BrainImport[];
  moveTargets: MoveTarget[];
  onMove: (doc: BrainDoc, target: MoveTarget) => void;
  onDirty?: (dirty: boolean) => void;
}) {
  const [draft, setDraft] = useState(props.saved);
  const [sel, setSel] = useState<string | null>(props.saved[0]?.id ?? null);
  const [renaming, setRenaming] = useState(false);
  const savedKey = useMemo(() => JSON.stringify(props.saved), [props.saved]);
  const lastSaved = useRef(savedKey);
  const titleRef = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<EditMode>(() => (EDIT_MODES.some((m) => m.id === lsGet(MODE_KEY)) ? (lsGet(MODE_KEY) as EditMode) : "write"));
  const setEditMode = (m: EditMode) => {
    setMode(m);
    lsSet(MODE_KEY, m);
  };
  const focusEditor = () => requestAnimationFrame(() => document.querySelector<HTMLElement>(".br-cm .cm-content")?.focus());
  // «إعادة تسمية» (من القائمة أو وثيقة جديدة): التركيز على العنوان
  useEffect(() => {
    if (renaming) requestAnimationFrame(() => titleRef.current?.select());
  }, [renaming, sel]);

  // رد جديد من الخادم بوثائق مختلفة: نرجع المسودة منه (الرفض يرجّع نفس المحفوظ فيبقى عمل المستخدم)
  useEffect(() => {
    if (savedKey === lastSaved.current) return;
    lastSaved.current = savedKey;
    setDraft(props.saved);
    setSel((s) => pickSelected(props.saved, s));
  }, [savedKey, props.saved]);

  const dirty = brainDirty(props.saved, draft);
  const onDirty = props.onDirty;
  useEffect(() => onDirty?.(dirty), [dirty, onDirty]);
  const problem = brainProblem(draft);
  const usage = brainUsage(draft);
  const current = draft.find((d) => d.id === sel) ?? null;
  const canSave = dirty && !problem && props.connected;
  const canAdd = draft.length < BRAIN_MAX_DOCS;
  // تنبيهات الحجم: الوثيقة أكبر من سقف الحقن، أو المخزن قرب حدّه
  const warnings: string[] = [];
  if (current && docBytes(current) > BRAIN_INJECT_MAX_BYTES) warnings.push(`الوثيقة (${kb(docBytes(current))}) أكبر من سقف الحقن (${kb(BRAIN_INJECT_MAX_BYTES)}): ما بتنحقن، ووثائق بعدها بعد.`);
  if (usage.bytes <= BRAIN_MAX_BYTES && usage.bytes > BRAIN_MAX_BYTES * 0.85) warnings.push(`قربت من حد هذا المخزن: ${kb(usage.bytes)} من ${kb(BRAIN_MAX_BYTES)}.`);
  const save = () => {
    if (canSave) props.onSave(draft);
  };
  const saveRef = useRef(save);
  saveRef.current = save;

  // Ctrl+S (و⌘S) يحفظ بدل حفظ المتصفح للصفحة
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        saveRef.current();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const select = (next: BrainDoc[], id: string, rename = false) => {
    setDraft(next);
    setSel(id);
    setRenaming(rename);
  };
  const add = () => {
    const next = addDoc(draft);
    select(next, next[next.length - 1]!.id, true);
  };
  const remove = (d: BrainDoc) => {
    if (!window.confirm(`حذف «${d.title}»؟ ما ينحذف فعلياً إلا لما تحفظ.`)) return;
    const next = deleteDoc(draft, d.id);
    setDraft(next);
    setSel(pickSelected(next, null));
  };
  const move = (d: BrainDoc, t: MoveTarget) => {
    if (dirty) return window.alert("احفظ التغييرات (Ctrl+S) قبل نقل الوثيقة.");
    if (!props.saved.some((x) => x.id === d.id)) return window.alert("الوثيقة ما انحفظت بعد.");
    if (window.confirm(`نقل «${d.title}» إلى ${t.label}؟`)) props.onMove(d, t);
  };

  return (
    <div className="br-work">
      <BrainDocs
        title={props.scopeTitle}
        docs={draft}
        saved={props.saved}
        sel={sel}
        dropped={props.dropped}
        canAdd={canAdd}
        imports={props.imports}
        moveTargets={props.moveTargets}
        onSel={(id) => {
          setSel(id);
          setRenaming(false);
        }}
        onOpen={(id) => {
          setSel(id);
          setRenaming(false);
          if (mode === "preview") setEditMode("write");
          focusEditor();
        }}
        onAdd={add}
        onTemplate={(t) => {
          const next = addFilled(draft, t.title, t.content);
          select(next, next[next.length - 1]!.id);
        }}
        onImport={(im) => {
          const next = addFilled(draft, im.name, im.content);
          select(next, next[next.length - 1]!.id);
        }}
        onReorder={(id, to) => setDraft(moveDocTo(draft, id, to))}
        onRename={(id) => {
          setSel(id);
          setRenaming(true);
        }}
        onDuplicate={(id) => {
          const next = duplicateDoc(draft, id);
          const i = next.findIndex((d) => d.id === id);
          select(next, next[i + 1]!.id);
        }}
        onDelete={remove}
        onMove={move}
      />

      <div className="br-editor">
        {current ? (
          <>
            <header className="br-ed-head">
              <input
                ref={titleRef}
                className="br-title"
                aria-label="عنوان الوثيقة"
                dir="auto"
                placeholder="بدون عنوان"
                value={current.title}
                onChange={(e) => setDraft(renameDoc(draft, current.id, e.target.value))}
                onBlur={() => setRenaming(false)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" && e.key !== "Escape") return;
                  e.preventDefault();
                  setRenaming(false);
                  focusEditor();
                }}
              />
              <span className={`br-status ${dirty ? "dirty" : ""}`} role="status">
                {dirty && <span className="br-dirty" aria-hidden="true" />}
                {dirty ? "غير محفوظ" : "محفوظ"}
              </span>
              <div className="seg br-mode" role="radiogroup" aria-label="طريقة العرض">
                {EDIT_MODES.map((m) => (
                  <button key={m.id} type="button" role="radio" aria-checked={mode === m.id} className={`seg-btn ${mode === m.id ? "on" : ""}`} title={m.label} onClick={() => setEditMode(m.id)}>
                    <span aria-hidden="true">{m.icon}</span> {m.label}
                  </button>
                ))}
              </div>
              <button type="button" className="btn primary small" disabled={!canSave} onClick={save} title={problem ?? (props.connected ? "Ctrl+S" : "الخادم غير متصل")}>
                حفظ
              </button>
            </header>
            {warnings.length > 0 && (
              <ul className="br-warn" role="alert">
                {warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            )}
            <div className={`br-ed-body mode-${mode}`}>
              {mode !== "preview" && (
                <Suspense fallback={<p className="muted br-cm-loading">جارٍ تحميل المحرر…</p>}>
                  <BrainMd docKey={current.id} value={current.content} label={`محتوى ${current.title}`} onChange={(v) => setDraft((d) => editDoc(d, current.id, v))} />
                </Suspense>
              )}
              {mode !== "write" && (
                <div className="br-preview" role="region" aria-label="معاينة" dir="auto">
                  {current.content.trim() ? <Markdown source={current.content} /> : <p className="muted">ما فيه محتوى للمعاينة.</p>}
                </div>
              )}
            </div>
          </>
        ) : (
          <p className="muted brain-empty">{props.emptyHint}</p>
        )}
        <div className="brain-foot">
          <span className="muted" dir="auto">
            {usage.count}/{BRAIN_MAX_DOCS} وثيقة · {(usage.bytes / 1024).toFixed(1)}/{BRAIN_MAX_BYTES / 1024} كيلوبايت
          </span>
          {(problem || props.error) && (
            <span className="brain-error" role="alert">
              {problem ?? props.error}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * صفحة عقل المشروع: شريط النطاق (العامة/المشاريع) · الوثائق · المحرر · شريط الحقن.
 * المشروع «الحالي» للحقن هو آخر مشروع اخترته (أو مشروع الجلسة النشطة)، ويبقى لما تفتح القواعد العامة.
 */
export function BrainPage(props: { sessions: SessionInfo[]; brain: BrainState | null; connected: boolean; send: (c: ClientCommand) => boolean; activeDir?: string | null; initialGlobal?: boolean }) {
  const projects = useMemo(() => groupProjects(props.sessions), [props.sessions]);
  const activeKey = props.activeDir ? projectKey(props.activeDir) : null;
  const [sel, setSel] = useState<BrainSel>(() => (props.initialGlobal ? { kind: "global" } : { kind: "project", dir: props.activeDir ?? "" }));
  const [projectDirSel, setProjectDirSel] = useState<string | null>(props.activeDir ?? null);
  const { send, connected } = props;
  useEffect(() => {
    if (props.initialGlobal) setSel({ kind: "global" });
  }, [props.initialGlobal]);
  /** مشروع الحقن: المختار، وإلا مشروع الجلسة النشطة، وإلا الأحدث */
  const current = projects.find((p) => p.dir === projectDirSel) ?? projects.find((p) => p.key === activeKey) ?? projects[0];
  const curDir = current?.dir;
  const dirs = useMemo(() => projects.map((p) => p.dir), [projects]);

  useEffect(() => {
    if (connected) send({ type: "brain-get", ...(curDir ? { path: curDir } : {}), counts: dirs });
  }, [curDir, connected, send, dirs.join("|")]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (s: BrainSel) => {
    if (s.kind === "project") setProjectDirSel(s.dir);
    setSel(s);
  };
  const view: BrainSel = sel.kind === "project" && current ? { kind: "project", dir: current.dir } : { kind: "global" };
  // ما نعرض وثائق مشروع ثاني لحد ما يوصل رد المشروع المختار
  const fresh = !!props.brain && (view.kind === "global" || (!!props.brain.path && projectKey(props.brain.path) === projectKey(view.dir)));
  const counts = useMemo(() => {
    const c = { ...(props.brain?.counts ?? {}) };
    if (props.brain?.path && curDir && projectKey(props.brain.path) === projectKey(curDir)) c[curDir] = props.brain.project.length;
    return c;
  }, [props.brain, curDir]);

  const [dirty, setDirty] = useState(false);
  /** الميزانية للمشروع الحالي فقط (ما نعرض ميزانية مشروع سابق) */
  const budgetFresh = !!(props.brain?.path && curDir && projectKey(props.brain.path) === projectKey(curDir));
  /** «لم تُحقن»: المسقَط من الميزانية لهذا المصدر */
  const droppedIds = (scope: BrainScope) => new Set((props.brain?.budget?.dropped ?? []).filter((d) => d.source === scope).map((d) => d.id));
  /** «نقل إلى»: العامة (من مشروع) ومشاريع ثانية */
  const moveTargets: MoveTarget[] = [
    ...(view.kind === "project" ? [{ id: "global", label: "القواعد العامة" }] : []),
    ...projects.filter((p) => view.kind === "global" || p.key !== projectKey(view.dir)).map((p) => ({ id: p.dir, label: p.name })),
  ];

  return (
    <div className="br-page">
      <BrainRail sel={view} onSel={pick} globalCount={props.brain ? props.brain.global.length : null} projects={projects} counts={counts} activeKey={activeKey} />
      <section className="br-main" aria-label={view.kind === "global" ? "القواعد العامة" : `وثائق ${current ? folderName(current.dir) : ""}`}>
        {!fresh ? (
          <p className="muted br-loading">جارٍ التحميل…</p>
        ) : (
          <BrainWorkspace
            key={view.kind === "global" ? "global" : view.dir}
            saved={view.kind === "global" ? props.brain!.global : props.brain!.project}
            error={props.brain!.error}
            connected={connected}
            scopeTitle={view.kind === "global" ? "وثائق القواعد العامة" : `وثائق ${folderName(view.dir)}`}
            emptyHint={view.kind === "global" ? "ما فيه قواعد عامة بعد. أضف وثيقة (مثلاً: أسلوب الكتابة، ما تبي الوكيل يسويه)." : `ما فيه وثائق لمشروع ${folderName(view.dir)} بعد. ابدأ بقالب.`}
            dropped={droppedIds(view.kind)}
            imports={view.kind === "project" ? (props.brain!.imports ?? []) : []}
            moveTargets={moveTargets}
            onMove={(doc, t) =>
              send({
                type: "brain-move",
                id: doc.id,
                from: view.kind === "global" ? { scope: "global" } : { scope: "project", path: view.dir },
                to: t.id === "global" ? { scope: "global" } : { scope: "project", path: t.id },
                ...(curDir ? { path: curDir } : {}),
              })
            }
            onDirty={setDirty}
            onSave={(docs) => send(view.kind === "global" ? { type: "brain-save", scope: "global", ...(curDir ? { path: curDir } : {}), docs } : { type: "brain-save", scope: "project", path: view.dir, docs })}
          />
        )}
      </section>
      <InjectionBar budget={budgetFresh ? props.brain!.budget : undefined} injection={budgetFresh ? props.brain!.injection : undefined} project={current ? folderName(current.dir) : undefined} dirty={dirty} />
    </div>
  );
}

/** «القواعد المطبّقة» (قابلة للطي): كل وثيقة ومصدرها، بنفس ترتيب الحقن */
export function AppliedRules(props: { applied: BrainApplied[] | null; budget?: BrainBudget | null }) {
  const [open, setOpen] = useState(false);
  const list = props.applied;
  const budget = props.budget;
  return (
    <section className="applied-rules">
      <button type="button" className="applied-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <IconChevron size={14} />
        <span>القواعد المطبّقة{list ? ` (${list.length})` : ""}</span>
        {budget && budget.injectedBytes > 0 && <span className="muted">· {tokensLabel(budget)}</span>}
      </button>
      {budget?.over && (
        <p className="note" role="alert">
          تعدّت وثائق العقل سقف الحقن ({budgetKb(budget.capBytes)} كيلوبايت لكل العامة والمشروع). الجلسة تبدأ، لكن ما بتُحقن إلا الوثائق اللي تدخل تحت السقف (العامة أولاً). لم تُحقن: {budget.dropped.map((d) => `${d.title} (${SOURCE_LABEL[d.source]})`).join("، ")}. قلّل حجمها أو احذف وثائق.
        </p>
      )}
      {open &&
        (list === null ? (
          <p className="muted">جارٍ التحميل…</p>
        ) : list.length ? (
          <ul className="applied-list">
            {list.map((a) => (
              <li key={`${a.source}:${a.id}`}>
                <span>{a.title}</span>
                <span>
                  {a.dropped && <span className="badge tone-danger">لم تُحقن</span>} <span className={`badge ${a.source === "global" ? "tone-accent" : ""}`}>{SOURCE_LABEL[a.source]}</span>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">ما فيه قواعد أو وثائق مطبّقة على هذي الجلسة.</p>
        ))}
    </section>
  );
}
