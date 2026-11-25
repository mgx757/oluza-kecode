import { Suspense, lazy, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { EditFile, SessionInfo } from "@seework/shared";
import type { CodeEditorHandle } from "./CodeEditor";
import { agentLines } from "./codePanelModel";
import { baseName, detectEol, installCloseGuard, unsavedCount, languageFor, rootReadOnly, toDisk, type Eol, type LangId } from "./editorModel";
import { fsStore } from "./fsStore";
import { IconClose, IconLock, IconWarn } from "./icons";
import { tabId, wsChip, writeRequest, type LineRange, type WsRef } from "./workspaceModel";

// CodeMirror ولغاته كبار: يتحمّلون أول ما ينفتح المحرر
const CodeEditor = lazy(() => import("./CodeEditor"));

interface Tab extends WsRef {
  /** tabId(ws, path): معرّف التبويب ومفتاح حالته في المحرر */
  id: string;
  path: string;
  /** المحتوى وقت الفتح (يُستخدم مرة لإنشاء حالة المحرر) */
  content: string;
  /** hash الملف على القرص وقت الفتح أو آخر حفظ (يُرسل مع الحفظ لكشف التعارض) */
  hash: string | null;
  eol: Eol;
  lang: LangId | null;
  dirty: boolean;
  loading?: boolean;
  /** تعذّر الفتح (كبير، ثنائي، غير موجود…) */
  error?: string;
  saving?: boolean;
  /** الملف تغيّر على القرص من بعد ما انفتح */
  conflict?: boolean;
  saveError?: string;
  /** انحفظ من هنا ولسا ما تغيّر بعدها */
  saved?: boolean;
  /** المحتوى المحفوظ لما يكون content مسودة رجعت من مخزن المسودات */
  base?: string;
}

/**
 * لوحة الكود في Kecode: نفس المحرر لكن القفل لكل ملف (اللي الوكيل يعدّله الحين بس)، وتبويبات الجلسة الحالية وحدها،
 * وأسطر الوكيل بالأخضر، والمحتوى يتحدّث لما ينزل تعديل.
 */
export interface SessionPane {
  /** ملفات الوكيل يعدّلها الحين */
  locked: ReadonlySet<string>;
  /** تعديلات الوكيل لكل ملف في هذي الجلسة */
  edits: ReadonlyMap<string, EditFile[]>;
  /** ملفات تغيّرت على القرص (null = أي ملف)؛ n يزيد مع كل تغيّر */
  landed: { n: number; paths: ReadonlySet<string> | null };
  /** دمج أو حذف شغّال على النسخة: كل شي للقراءة فقط */
  readOnly: boolean;
  onSaved: (path: string) => void;
}

/** مسودات لوحة الكود اللي ما انحفظت: تبقى لو انتقلت لصفحة ثانية ورجعت (بذاكرة الصفحة فقط) */
const drafts = new Map<string, Tab>();
const lf = (t: string) => t.replace(/\r\n/g, "\n");
const WAIT_SAVE = "الوكيل يعمل الحين، والحفظ ينفتح لما يخلص. تعديلك باقي هنا.";
const NO_EDITS: EditFile[] = [];

export const RO_BANNER = "الوكيل يعمل هنا — للقراءة فقط";

/**
 * تبويبات الملفات والمحرر: فتح من المستكشف (openPath)، نقطة للملف غير المحفوظ، Ctrl+S للحفظ،
 * وتعارض الحفظ يعرض «استبدال / إعادة تحميل». للقراءة فقط: شريط تنبيه والمحرر ما يقبل كتابة.
 */
export function EditorPane(props: { /** المساحة المختارة (الفتح من المستكشف يروح لها)؛ null = ما فيه */ workspace: WsRef | null; sessions: SessionInfo[]; openPath: string | null; /** يزيد مع كل نقرة فتح (حتى لنفس الملف) */ openSeq: number; /** سطر وعمود يُنقل لهما بعد الفتح (من رابط في الطرفية) */ openLine?: { line: number; col?: number } | null; /** الملف الحالي وتحديده (يغذّي سياق لوحة «مهام الوكلاء») */ onContext?: (ctx: { path: string; selection: LineRange | null } | null) => void; /** لوحة الكود في Kecode */ session?: SessionPane; /** أزرار تنضاف لآخر سطر المسار (لوحة الكود) */ toolbar?: React.ReactNode }) {
  const [sel, setSel] = useState<LineRange | null>(null);
  const [tabs, setTabs] = useState<Tab[]>(() => (props.session ? [...drafts.values()] : []));
  const [activeId, setActiveId] = useState<string | null>(null);
  const editor = useRef<CodeEditorHandle>(null);
  const patch = (id: string, p: Partial<Tab>) => setTabs((ts) => ts.map((t) => (t.id === id ? { ...t, ...p } : t)));

  // تحذير قبل إغلاق النافذة/التطبيق وفيه ملفات ما انحفظت (يقرأ آخر حالة للتبويبات لحظة الإغلاق)
  const tabsRef = useRef(tabs);
  /** التبويب المعروض (لردود القراءة المتأخرة) */
  const curRef = useRef<string | null>(null);
  tabsRef.current = tabs;
  useEffect(() => installCloseGuard(() => unsavedCount(tabsRef.current), window), []);
  const inSession = !!props.session;
  // قبل ما ينفك المحرر (useLayoutEffect: مرجعه لسا موجود) نحتفظ بالتعديلات اللي ما انحفظت
  useLayoutEffect(() => {
    if (!inSession) return;
    drafts.clear();
    return () => {
      for (const t of tabsRef.current) {
        if (!t.dirty) continue;
        const text = editor.current?.text(t.id) ?? t.content;
        drafts.set(t.id, { ...t, base: t.base ?? lf(t.content), content: text, saving: false });
      }
    };
  }, [inSession]);

  /** القراءة والحفظ دائماً من جذر التبويب نفسه (مو المساحة المختارة الحين) */
  const load = async (t: Tab) => {
    try {
      const r = await fsStore.request({ type: "fs-read", root: t.root, file: t.path });
      if (r.error || r.content === undefined) return patch(t.id, { loading: false, error: r.error ?? "تعذّر فتح الملف." });
      return { content: r.content, hash: r.hash ?? null };
    } catch (err) {
      patch(t.id, { loading: false, error: (err as Error).message });
    }
  };

  const open = async (w: WsRef, path: string) => {
    const id = tabId(w.ws, path);
    setActiveId(id);
    if (tabs.some((t) => t.id === id)) return;
    const tab: Tab = { ...w, id, path, content: "", hash: null, eol: "\n", lang: languageFor(path), dirty: false, loading: true };
    setTabs((ts) => (ts.some((t) => t.id === id) ? ts : [...ts, tab]));
    const r = await load(tab);
    if (r) patch(id, { loading: false, content: r.content, hash: r.hash, eol: detectEol(r.content) });
  };

  useEffect(() => {
    if (props.openPath && props.workspace) void open(props.workspace, props.openPath);
  }, [props.openPath, props.openSeq]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── لوحة الكود: تعديل نزل على القرص (أو خلص الدور) ──
  /** يعيد قراءة الملفات المفتوحة: بدون تعديلات = المحتوى الجديد مباشرة، ومعها = شريط التعارض (ما نستبدل تعديلك بصمت) */
  const refreshTabs = async (paths: ReadonlySet<string> | null) => {
    const ws = props.workspace?.ws;
    for (const t of tabsRef.current) {
      if (t.ws !== ws || t.loading || (paths && !paths.has(t.path))) continue;
      let r;
      try {
        r = await fsStore.request({ type: "fs-read", root: t.root, file: t.path });
      } catch {
        continue;
      }
      const cur = tabsRef.current.find((x) => x.id === t.id);
      // حفظ جارٍ أو خلص أثناء القراءة: رده هو الأحدث
      if (!cur || cur.saving || cur.hash !== t.hash) continue;
      const text = editor.current?.text(t.id);
      const dirty = cur.dirty || (!cur.error && text != null && text !== (cur.base ?? lf(cur.content)));
      if (r.error || r.content === undefined) {
        if (dirty) patch(t.id, { conflict: true });
        else patch(t.id, { error: r.error ?? "تعذّر فتح الملف.", hash: null });
        continue;
      }
      if (r.hash === cur.hash && !cur.error) continue;
      if (dirty) {
        patch(t.id, { conflict: true });
        continue;
      }
      if (t.id === curRef.current && !cur.error) editor.current?.reset(t.id, r.content);
      else editor.current?.drop(t.id);
      patch(t.id, { content: r.content, hash: r.hash ?? null, eol: detectEol(r.content), error: undefined, conflict: false, saveError: undefined, saved: false, base: undefined });
    }
  };
  useEffect(() => {
    if (props.session?.landed.n) void refreshTabs(props.session.landed.paths);
  }, [props.session?.landed.n]); // eslint-disable-line react-hooks/exhaustive-deps

  const close = (id: string) => {
    const t = tabs.find((x) => x.id === id);
    if (t?.dirty && !window.confirm(`«${baseName(t.path)}» فيه تعديلات ما انحفظت. تغلقه وتتخلى عنها؟`)) return;
    editor.current?.drop(id);
    const rest = tabs.filter((x) => x.id !== id);
    setTabs(rest);
    if (activeId === id) setActiveId(rest.at(-1)?.id ?? null);
  };

  const save = async (id: string, force = false) => {
    const t = tabs.find((x) => x.id === id);
    const text = editor.current?.text(id);
    if (!t || t.loading || t.error || t.saving || text == null) return;
    if (props.session) {
      if (props.session.readOnly || props.session.locked.has(t.path)) return;
      // الخادم يرفض الحفظ في نسخة وكيلها شغّال
      if (rootReadOnly(t.root, props.sessions)) return patch(id, { saveError: WAIT_SAVE });
    }
    if (rootReadOnly(t.root, props.sessions)) return patch(id, { saveError: RO_BANNER });
    patch(id, { saving: true, saveError: undefined });
    try {
      const r = await fsStore.request(writeRequest(t, toDisk(text, t.eol), force));
      if (r.ok) {
        patch(id, { saving: false, hash: r.hash ?? null, conflict: false, ...(props.session ? { content: text, saved: true, base: undefined } : {}) });
        editor.current?.markSaved(id, text);
        props.session?.onSaved(t.path);
      } else patch(id, { saving: false, conflict: !!r.conflict, saveError: r.conflict ? undefined : r.error });
    } catch (err) {
      patch(id, { saving: false, saveError: (err as Error).message });
    }
  };

  /** «إعادة تحميل» بعد تعارض: محتوى القرص يحل محل التعديلات */
  const reload = async (t: Tab) => {
    patch(t.id, { saving: true });
    const r = await load(t);
    if (!r) return;
    editor.current?.reset(t.id, r.content);
    patch(t.id, { content: r.content, base: undefined, saving: false, conflict: false, saveError: undefined, hash: r.hash, eol: detectEol(r.content), dirty: false });
  };

  // Ctrl+S بالمفتاح الفعلي (KeyS) فيشتغل مع لوحة المفاتيح العربية، ومن أي مكان داخل المحرر
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === "KeyS") {
      e.preventDefault();
      if (active) void save(active.id);
    }
  };

  // لوحة الكود: تبويبات الجلسة الحالية بس (تبويبات الجلسات الثانية تبقى محفوظة لين ترجع لها)
  const shown = props.session ? tabs.filter((t) => t.ws === props.workspace?.ws) : tabs;
  const active = shown.find((t) => t.id === activeId) ?? (props.session ? shown.at(-1) : null) ?? null;
  curRef.current = active?.id ?? null;
  const ready = active && !active.loading && !active.error;
  // الانتقال للسطر المطلوب أول ما يجهز الملف
  const gotoDone = useRef(-1);
  useEffect(() => {
    if (!ready || !props.openLine || gotoDone.current === props.openSeq) return;
    gotoDone.current = props.openSeq;
    const l = props.openLine;
    // بعد ما يركّب CodeMirror حالة التبويب
    requestAnimationFrame(() => requestAnimationFrame(() => editor.current?.goto(active.id, l.line, l.col)));
  }, [ready, active?.id, props.openSeq]); // eslint-disable-line react-hooks/exhaustive-deps
  // سياق الوكيل: الملف المفتوح الجاهز وتحديده؛ يتصفّر التحديد مع تبديل التبويب
  useEffect(() => setSel(null), [active?.id]);
  const onContext = useRef(props.onContext);
  onContext.current = props.onContext;
  const ctxPath = ready ? active.path : null;
  useEffect(() => {
    onContext.current?.(ctxPath ? { path: ctxPath, selection: sel } : null);
  }, [ctxPath, sel?.from, sel?.to]); // eslint-disable-line react-hooks/exhaustive-deps
  const busyRoot = !!active && rootReadOnly(active.root, props.sessions);
  const locked = !!active && !!props.session?.locked.has(active.path);
  const readOnly = props.session ? locked || props.session.readOnly : busyRoot;
  // الوكيل خلص: رسالة «الحفظ ينفتح لما يخلص» ما عاد لها داعي
  useEffect(() => {
    if (inSession && !busyRoot) setTabs((ts) => (ts.some((t) => t.saveError === WAIT_SAVE) ? ts.map((t) => (t.saveError === WAIT_SAVE ? { ...t, saveError: undefined } : t)) : ts));
  }, [busyRoot, inSession]);
  const agent = (ready && props.session?.edits.get(active.path)) || NO_EDITS;
  const savedText = active ? (active.base ?? active.content) : "";
  const lines = useMemo(() => (agent.length ? agentLines(agent, savedText) : []), [agent, savedText]);

  return (
    <div className="ed-pane" onKeyDown={onKeyDown}>
      {shown.length > 0 && (
        <div className="ed-tabs" role="tablist" aria-label="الملفات المفتوحة">
          {shown.map((t) => (
            <div key={t.id} className={`ed-tab ${t.id === active?.id ? "on" : ""}`} title={`${t.path} — ${wsChip(t)}`}>
              <button type="button" role="tab" aria-selected={t.id === active?.id} className="ed-tab-name" onClick={() => setActiveId(t.id)}>
                <span className="ed-tab-file">
                  <bdi dir="ltr">{baseName(t.path)}</bdi>
                  <bdi dir="ltr" className="ed-tab-ws">
                    {wsChip(t)}
                  </bdi>
                </span>
                {t.dirty && <span className="ed-dirty" aria-label="غير محفوظ" />}
              </button>
              <button type="button" className="icon-btn small ed-tab-close" aria-label={`إغلاق ${baseName(t.path)}`} onClick={() => close(t.id)}>
                <IconClose size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
      {readOnly && (
        <div className="ed-banner ro" role="status">
          {locked ? <IconLock size={14} /> : <IconWarn size={14} />}
          <span>{locked ? "الوكيل يعدّل هذا الملف الحين…" : RO_BANNER}</span>
        </div>
      )}
      {active?.conflict && (
        <div className="ed-banner conflict" role="alert">
          <IconWarn size={14} />
          <span>
            الملف <bdi dir="ltr">{baseName(active.path)}</bdi> تغيّر على القرص من بعد ما فتحته.
          </span>
          <button type="button" className="btn small danger push" disabled={active.saving || readOnly} onClick={() => void save(active.id, true)}>
            استبدال
          </button>
          <button type="button" className="btn small" disabled={active.saving} onClick={() => void reload(active)}>
            إعادة تحميل
          </button>
        </div>
      )}
      {active?.saveError && (
        <div className="ed-banner error" role="alert">
          <span>{active.saveError}</span>
        </div>
      )}
      {!active && props.toolbar && <div className="ed-path muted small-text">{props.toolbar}</div>}
      {active && (
        <div className="ed-path muted small-text">
          <bdi dir="ltr">{active.path}</bdi>
          <span className="ed-chip" title="مساحة العمل والفرع">
            <bdi dir="ltr">{wsChip(active)}</bdi>
          </span>
          {active.saving && <span> · جاري الحفظ…</span>}
          {props.session && ready && (
            <>
              <span className="kc-state" role="status">
                {readOnly || active.saving ? "" : active.dirty ? (busyRoot ? "غير محفوظ · الحفظ ينفتح لما يخلص الوكيل" : "غير محفوظ") : active.saved ? "محفوظ في نسخة الجلسة" : lines.length ? "الأخضر = تعديل الوكيل" : ""}
              </span>
              <button type="button" className="btn small kc-save" disabled={!active.dirty || active.saving || readOnly || busyRoot} aria-keyshortcuts="Control+S" onClick={() => void save(active.id)}>
                حفظ <kbd dir="ltr">Ctrl+S</kbd>
              </button>
            </>
          )}
          {props.toolbar}
        </div>
      )}
      <div className="ed-body">
        {!active && <div className="ed-empty muted">افتح ملفاً من المستكشف.</div>}
        {active?.loading && <div className="ed-empty muted">جاري فتح الملف…</div>}
        {active?.error && <div className="ed-empty muted">{active.error}</div>}
        <div className="ed-cm-wrap" hidden={!ready}>
          <Suspense fallback={<div className="ed-empty muted">جاري تحميل المحرر…</div>}>
            <CodeEditor ref={editor} active={ready ? { key: active.id, content: active.content, lang: active.lang, base: active.base } : null} readOnly={readOnly} onDirty={(id, dirty) => patch(id, dirty ? { dirty, saved: false } : { dirty })} onSelection={(id, r) => id === active?.id && setSel(r)} marks={props.session && ready && !active.dirty ? lines : undefined} />
          </Suspense>
        </div>
      </div>
    </div>
  );
}
