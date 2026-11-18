import { Suspense, lazy, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { FsRoot } from "@kecode/shared";
import type { CodeEditorHandle } from "./CodeEditor";
import { baseName, detectEol, languageFor, toDisk, type Eol, type LangId } from "./editorModel";
import { fsStore } from "./fsStore";
import { IconClose, IconWarn } from "./icons";

// CodeMirror ولغاته كبار: يتحمّلون أول ما ينفتح المحرر
const CodeEditor = lazy(() => import("./CodeEditor"));

interface Tab {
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
export function EditorPane(props: { root: FsRoot; readOnly: boolean; openPath: string | null; /** يزيد مع كل نقرة فتح (حتى لنفس الملف) */ openSeq: number; onDirtyCount: (n: number) => void }) {
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activePath, setActivePath] = useState<string | null>(null);
  const editor = useRef<CodeEditorHandle>(null);
  const patch = (path: string, p: Partial<Tab>) => setTabs((ts) => ts.map((t) => (t.path === path ? { ...t, ...p } : t)));

  const dirtyCount = tabs.filter((t) => t.dirty).length;
  useEffect(() => props.onDirtyCount(dirtyCount), [dirtyCount]); // eslint-disable-line react-hooks/exhaustive-deps

  // تحذير قبل إغلاق النافذة وفيه ملفات ما انحفظت
  useEffect(() => {
    if (!dirtyCount) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirtyCount]);

  const load = async (path: string) => {
    try {
      const r = await fsStore.request({ type: "fs-read", root: props.root, file: path });
      if (r.error || r.content === undefined) return patch(path, { loading: false, error: r.error ?? "تعذّر فتح الملف." });
      return { content: r.content, hash: r.hash ?? null };
    } catch (err) {
      patch(path, { loading: false, error: (err as Error).message });
    }
  };

  const open = async (path: string) => {
    setActivePath(path);
    if (tabs.some((t) => t.path === path)) return;
    setTabs((ts) => [...ts, { path, content: "", hash: null, eol: "\n", lang: languageFor(path), dirty: false, loading: true }]);
    const r = await load(path);
    if (r) patch(path, { loading: false, content: r.content, hash: r.hash, eol: detectEol(r.content) });
  };

  useEffect(() => {
    if (props.openPath) void open(props.openPath);
  }, [props.openPath, props.openSeq]); // eslint-disable-line react-hooks/exhaustive-deps

  const close = (path: string) => {
    const t = tabs.find((x) => x.path === path);
    if (t?.dirty && !window.confirm(`«${baseName(path)}» فيه تعديلات ما انحفظت. تغلقه وتتخلى عنها؟`)) return;
    editor.current?.drop(path);
    const rest = tabs.filter((x) => x.path !== path);
    setTabs(rest);
    if (activePath === path) setActivePath(rest.at(-1)?.path ?? null);
  };

  const save = async (path: string, force = false) => {
    const t = tabs.find((x) => x.path === path);
    const text = editor.current?.text(path);
    if (!t || t.loading || t.error || t.saving || text == null) return;
    if (props.readOnly) return patch(path, { saveError: RO_BANNER });
    patch(path, { saving: true, saveError: undefined });
    try {
      const r = await fsStore.request({ type: "fs-write", root: props.root, file: path, content: toDisk(text, t.eol), baseHash: t.hash, ...(force ? { force: true } : {}) });
      if (r.ok) {
        patch(path, { saving: false, hash: r.hash ?? null, conflict: false });
        editor.current?.markSaved(path, text);
      } else patch(path, { saving: false, conflict: !!r.conflict, saveError: r.conflict ? undefined : r.error });
    } catch (err) {
      patch(path, { saving: false, saveError: (err as Error).message });
    }
  };

  /** «إعادة تحميل» بعد تعارض: محتوى القرص يحل محل التعديلات */
  const reload = async (path: string) => {
    patch(path, { saving: true });
    const r = await load(path);
    if (!r) return;
    editor.current?.reset(path, r.content);
    patch(path, { saving: false, conflict: false, saveError: undefined, hash: r.hash, eol: detectEol(r.content), dirty: false });
  };

  // Ctrl+S بالمفتاح الفعلي (KeyS) فيشتغل مع لوحة المفاتيح العربية، ومن أي مكان داخل المحرر
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === "KeyS") {
      e.preventDefault();
      if (activePath) void save(activePath);
    }
  };

  const active = tabs.find((t) => t.path === activePath) ?? null;
  const ready = active && !active.loading && !active.error;

  return (
    <div className="ed-pane" onKeyDown={onKeyDown}>
      {tabs.length > 0 && (
        <div className="ed-tabs" role="tablist" aria-label="الملفات المفتوحة">
          {tabs.map((t) => (
            <div key={t.path} className={`ed-tab ${t.path === activePath ? "on" : ""}`} title={t.path}>
              <button type="button" role="tab" aria-selected={t.path === activePath} className="ed-tab-name" onClick={() => setActivePath(t.path)}>
                <bdi dir="ltr">{baseName(t.path)}</bdi>
                {t.dirty && <span className="ed-dirty" aria-label="غير محفوظ" />}
              </button>
              <button type="button" className="icon-btn small ed-tab-close" aria-label={`إغلاق ${baseName(t.path)}`} onClick={() => close(t.path)}>
                <IconClose size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
      {props.readOnly && (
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
          <button type="button" className="btn small danger push" disabled={active.saving || props.readOnly} onClick={() => void save(active.path, true)}>
            استبدال
          </button>
          <button type="button" className="btn small" disabled={active.saving} onClick={() => void reload(active.path)}>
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
          {active.saving && <span> · جاري الحفظ…</span>}
        </div>
      )}
      <div className="ed-body">
        {!active && <div className="ed-empty muted">افتح ملفاً من المستكشف.</div>}
        {active?.loading && <div className="ed-empty muted">جاري فتح الملف…</div>}
        {active?.error && <div className="ed-empty muted">{active.error}</div>}
        <div className="ed-cm-wrap" hidden={!ready}>
          <Suspense fallback={<div className="ed-empty muted">جاري تحميل المحرر…</div>}>
            <CodeEditor ref={editor} active={ready ? { key: active.path, content: active.content, lang: active.lang } : null} readOnly={props.readOnly} onDirty={(path, dirty) => patch(path, { dirty })} />
          </Suspense>
        </div>
      </div>
    </div>
  );
}
