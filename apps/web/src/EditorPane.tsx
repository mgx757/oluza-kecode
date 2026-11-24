import { Suspense, lazy, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { ProjectEntry, SessionInfo } from "@seework/shared";
import type { CodeEditorHandle } from "./CodeEditor";
import { baseName, detectEol, installCloseGuard, unsavedCount, languageFor, rootReadOnly, toDisk, type Eol, type LangId } from "./editorModel";
import { fsStore } from "./fsStore";
import { IconClose, IconWarn } from "./icons";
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
}

export const RO_BANNER = "الوكيل يعمل هنا — للقراءة فقط";

/**
 * تبويبات الملفات والمحرر: فتح من المستكشف (openPath)، نقطة للملف غير المحفوظ، Ctrl+S للحفظ،
 * وتعارض الحفظ يعرض «استبدال / إعادة تحميل». للقراءة فقط: شريط تنبيه والمحرر ما يقبل كتابة.
 */
export function EditorPane(props: { /** المساحة المختارة (الفتح من المستكشف يروح لها)؛ null = ما فيه */ workspace: WsRef | null; sessions: SessionInfo[]; openPath: string | null; /** يزيد مع كل نقرة فتح (حتى لنفس الملف) */ openSeq: number; /** سطر وعمود يُنقل لهما بعد الفتح (من رابط في الطرفية) */ openLine?: { line: number; col?: number } | null; /** الملف الحالي وتحديده (يغذّي سياق لوحة «مهام الوكلاء») */ onContext?: (ctx: { path: string; selection: LineRange | null } | null) => void }) {
  const [sel, setSel] = useState<LineRange | null>(null);
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const editor = useRef<CodeEditorHandle>(null);
  const patch = (id: string, p: Partial<Tab>) => setTabs((ts) => ts.map((t) => (t.id === id ? { ...t, ...p } : t)));

  // تحذير قبل إغلاق النافذة/التطبيق وفيه ملفات ما انحفظت (يقرأ آخر حالة للتبويبات لحظة الإغلاق)
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  useEffect(() => installCloseGuard(() => unsavedCount(tabsRef.current), window), []);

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
    setTabs((ts) => [...ts, tab]);
    const r = await load(tab);
    if (r) patch(id, { loading: false, content: r.content, hash: r.hash, eol: detectEol(r.content) });
  };

  useEffect(() => {
    if (props.openPath && props.workspace) void open(props.workspace, props.openPath);
  }, [props.openPath, props.openSeq]); // eslint-disable-line react-hooks/exhaustive-deps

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
    if (rootReadOnly(t.root, props.sessions)) return patch(id, { saveError: RO_BANNER });
    patch(id, { saving: true, saveError: undefined });
    try {
      const r = await fsStore.request(writeRequest(t, toDisk(text, t.eol), force));
      if (r.ok) {
        patch(id, { saving: false, hash: r.hash ?? null, conflict: false });
        editor.current?.markSaved(id, text);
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
    patch(t.id, { saving: false, conflict: false, saveError: undefined, hash: r.hash, eol: detectEol(r.content), dirty: false });
  };

  // Ctrl+S بالمفتاح الفعلي (KeyS) فيشتغل مع لوحة المفاتيح العربية، ومن أي مكان داخل المحرر
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === "KeyS") {
      e.preventDefault();
      if (activeId) void save(activeId);
    }
  };

  const active = tabs.find((t) => t.id === activeId) ?? null;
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
  useEffect(() => setSel(null), [activeId]);
  const onContext = useRef(props.onContext);
  onContext.current = props.onContext;
  const ctxPath = ready ? active.path : null;
  useEffect(() => {
    onContext.current?.(ctxPath ? { path: ctxPath, selection: sel } : null);
  }, [ctxPath, sel?.from, sel?.to]); // eslint-disable-line react-hooks/exhaustive-deps
  const readOnly = !!active && rootReadOnly(active.root, props.sessions);

  return (
    <div className="ed-pane" onKeyDown={onKeyDown}>
      {tabs.length > 0 && (
        <div className="ed-tabs" role="tablist" aria-label="الملفات المفتوحة">
          {tabs.map((t) => (
            <div key={t.id} className={`ed-tab ${t.id === activeId ? "on" : ""}`} title={`${t.path} — ${wsChip(t)}`}>
              <button type="button" role="tab" aria-selected={t.id === activeId} className="ed-tab-name" onClick={() => setActiveId(t.id)}>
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
          <IconWarn size={14} />
          <span>{RO_BANNER}</span>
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
      {active && (
        <div className="ed-path muted small-text">
          <bdi dir="ltr">{active.path}</bdi>
          <span className="ed-chip" title="مساحة العمل والفرع">
            <bdi dir="ltr">{wsChip(active)}</bdi>
          </span>
          {active.saving && <span> · جاري الحفظ…</span>}
        </div>
      )}
      <div className="ed-body">
        {!active && <div className="ed-empty muted">افتح ملفاً من المستكشف.</div>}
        {active?.loading && <div className="ed-empty muted">جاري فتح الملف…</div>}
        {active?.error && <div className="ed-empty muted">{active.error}</div>}
        <div className="ed-cm-wrap" hidden={!ready}>
          <Suspense fallback={<div className="ed-empty muted">جاري تحميل المحرر…</div>}>
            <CodeEditor ref={editor} active={ready ? { key: active.id, content: active.content, lang: active.lang } : null} readOnly={readOnly} onDirty={(id, dirty) => patch(id, { dirty })} onSelection={(id, r) => id === activeId && setSel(r)} />
          </Suspense>
        </div>
      </div>
    </div>
  );
}
