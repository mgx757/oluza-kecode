import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FsEntry, FsRoot, GitMark } from "@seework/shared";
import { fsStore } from "./fsStore";
import { IconChevron, IconChevronStart, IconFile, IconFolder, IconLock, IconRetry } from "./icons";
import { MARK_LABEL, MARK_LETTER, changedDirs, rootKey, treeChildren, type TreeEntry } from "./editorModel";

type DirState = { entries: FsEntry[] } | { error: string } | "loading";

/**
 * مستكشف الملفات: شجرة تُحمّل كل مجلد لما ينفتح، مع علامات git (A/M/D/U) والمحذوف مشطوب.
 * «تحديث» يعيد قراءة المجلدات المفتوحة وحالة git. لما يخلص الوكيل (للقراءة فقط → قابل للتعديل) نحدّث تلقائياً.
 */
export function Explorer(props: { root: FsRoot; readOnly: boolean; selected: string | null; onOpen: (path: string) => void; /** ملفات الوكيل يعدّلها الحين (علامة قفل) */ locked?: ReadonlySet<string>; /** يزيد = نحدّث العلامات والمجلدات المفتوحة */ refreshKey?: number; /** يفتح مجلدات الملف المختار */ reveal?: boolean }) {
  const key = rootKey(props.root);
  const [dirs, setDirs] = useState<Record<string, DirState>>({});
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set([""]));
  const [marks, setMarks] = useState<Record<string, GitMark>>({});
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // ردود متأخرة لجذر قديم ما تنكتب
  const current = useRef(key);
  current.current = key;

  const loadDir = useCallback(
    async (dir: string) => {
      const k = key;
      setDirs((d) => ({ ...d, [dir]: d[dir] && d[dir] !== "loading" ? d[dir] : "loading" }));
      try {
        const r = await fsStore.request({ type: "fs-list", root: props.root, dir });
        if (current.current !== k) return;
        setDirs((d) => ({ ...d, [dir]: r.error ? { error: r.error } : { entries: r.entries } }));
      } catch (err) {
        if (current.current === k) setDirs((d) => ({ ...d, [dir]: { error: (err as Error).message } }));
      }
    },
    [key], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const loadStatus = useCallback(async () => {
    const k = key;
    try {
      const r = await fsStore.request({ type: "fs-status", root: props.root });
      if (current.current !== k) return;
      setMarks(r.files);
      setStatusNote(r.error ?? (r.truncated ? "تغييرات كثيرة؛ بعض العلامات ما تظهر." : null));
    } catch (err) {
      if (current.current === k) setStatusNote((err as Error).message);
    }
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = useCallback(
    async (open: Set<string>) => {
      setLoading(true);
      await Promise.all([loadStatus(), ...[...open].map(loadDir)]);
      setLoading(false);
    },
    [loadDir, loadStatus],
  );

  // جذر جديد: نبدأ من الصفر
  useEffect(() => {
    const open = new Set([""]);
    setDirs({});
    setMarks({});
    setStatusNote(null);
    setExpanded(open);
    void refresh(open);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  // الوكيل خلص: الملفات غالباً تغيّرت
  const wasReadOnly = useRef(props.readOnly);
  useEffect(() => {
    if (wasReadOnly.current && !props.readOnly) void refresh(expanded);
    wasReadOnly.current = props.readOnly;
  }, [props.readOnly]); // eslint-disable-line react-hooks/exhaustive-deps

  // تعديل نزل أو ملف انحفظ: العلامات والمجلدات المفتوحة تتحدّث بهدوء
  const lastRefresh = useRef(props.refreshKey);
  useEffect(() => {
    if (lastRefresh.current === props.refreshKey) return;
    lastRefresh.current = props.refreshKey;
    void refresh(expanded);
  }, [props.refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // الملف المختار من برا الشجرة (بطاقة تعديل): نفتح مجلداته
  useEffect(() => {
    if (!props.reveal || !props.selected) return;
    const parts = props.selected.split("/").slice(0, -1);
    const parents = parts.map((_, i) => parts.slice(0, i + 1).join("/"));
    setExpanded((s) => new Set([...s, ...parents]));
    for (const p of parents) void loadDir(p);
  }, [props.selected, key]); // eslint-disable-line react-hooks/exhaustive-deps

  const dirtyDirs = useMemo(() => changedDirs(marks), [marks]);

  /** deleted = مجلد موجود في git بس (محتواه من العلامات، ما نطلبه من الخادم) */
  const toggle = (path: string, deleted?: boolean) => {
    const opening = !expanded.has(path);
    setExpanded((s) => {
      const next = new Set(s);
      if (opening) next.add(path);
      else next.delete(path);
      return next;
    });
    const st = dirs[path];
    if (opening && !deleted && (!st || (st !== "loading" && "error" in st))) void loadDir(path);
  };

  const renderDir = (dir: string, depth: number): JSX.Element | null => {
    const st = dirs[dir];
    if (st === undefined || st === "loading") return <li className="ed-tree-note muted" style={{ paddingInlineStart: 8 + depth * 14 }}>جاري التحميل…</li>;
    // مجلد محذوف بالكامل: ما له محتوى على القرص، عناصره من git فقط
    const entries = "error" in st ? [] : st.entries;
    const items = treeChildren(dir, entries, marks);
    return (
      <>
        {"error" in st && !items.length && (
          <li className="ed-tree-note error-text" style={{ paddingInlineStart: 8 + depth * 14 }}>
            {st.error}
          </li>
        )}
        {items.map((e) => renderItem(e, depth))}
        {!items.length && !("error" in st) && (
          <li className="ed-tree-note muted" style={{ paddingInlineStart: 8 + depth * 14 }}>
            فاضي
          </li>
        )}
      </>
    );
  };

  const renderItem = (e: TreeEntry, depth: number) => {
    const open = e.dir && expanded.has(e.path);
    const pad = { paddingInlineStart: 8 + depth * 14 };
    const cls = `ed-node ${e.deleted ? "deleted" : ""} ${e.mark ? `mark-${e.mark}` : ""} ${props.selected === e.path ? "selected" : ""}`;
    return (
      <li key={e.path} role="treeitem" aria-expanded={e.dir ? open : undefined} aria-selected={props.selected === e.path}>
        <button
          type="button"
          className={cls}
          style={pad}
          disabled={!e.dir && e.deleted}
          title={e.mark ? `${e.path} · ${MARK_LABEL[e.mark]}` : e.path}
          onClick={() => (e.dir ? toggle(e.path, e.deleted) : props.onOpen(e.path))}
        >
          <span className="ed-node-icon">{e.dir ? open ? <IconChevron size={12} /> : <IconChevronStart size={12} /> : <IconFile size={13} />}</span>
          {e.dir && (
            <span className="ed-node-icon muted">
              <IconFolder size={13} />
            </span>
          )}
          <bdi dir="ltr" className="ed-node-name">
            {e.name}
          </bdi>
          {!e.dir && props.locked?.has(e.path) ? (
            <span className="ed-mark ed-lock" role="img" aria-label="الوكيل يعدّله الحين" title="الوكيل يعدّله الحين">
              <IconLock size={11} />
            </span>
          ) : e.mark ? (
            <span className={`ed-mark mark-${e.mark}`} aria-label={MARK_LABEL[e.mark]}>
              {MARK_LETTER[e.mark]}
            </span>
          ) : e.dir && dirtyDirs.has(e.path) ? (
            <span className="ed-dir-dot" aria-label="فيه تغييرات" />
          ) : null}
        </button>
        {open && (
          <ul role="group" className="ed-tree">
            {e.deleted ? renderDeletedDir(e.path, depth + 1) : renderDir(e.path, depth + 1)}
          </ul>
        )}
      </li>
    );
  };

  /** مجلد محذوف بالكامل: محتواه من علامات git فقط (ما نطلبه من الخادم) */
  const renderDeletedDir = (dir: string, depth: number) => <>{treeChildren(dir, [], marks).map((e) => renderItem(e, depth))}</>;

  return (
    <div className="ed-explorer-body">
      <div className="ed-explorer-bar">
        <span className="muted small-text">الملفات</span>
        <button type="button" className="icon-btn small push" aria-label="تحديث المستكشف" title={loading ? "جاري التحديث…" : "تحديث"} disabled={loading} onClick={() => void refresh(expanded)}>
          <IconRetry size={13} />
        </button>
      </div>
      {statusNote && <p className="muted small-text ed-pad">{statusNote}</p>}
      <ul className="ed-tree" role="tree" aria-label="ملفات مساحة العمل">
        {renderDir("", 0)}
      </ul>
    </div>
  );
}
