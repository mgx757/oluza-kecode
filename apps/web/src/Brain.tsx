import { useEffect, useMemo, useRef, useState } from "react";
import { BRAIN_MAX_BYTES, BRAIN_MAX_DOCS, type BrainApplied, type BrainBudget, type BrainDoc, type ClientCommand, type SessionInfo } from "@kecode/shared";
import { IconChevron, IconPlus, IconTrash } from "./icons";
import { SOURCE_LABEL, addDoc, budgetKb, tokensLabel, brainDirty, brainProblem, brainUsage, deleteDoc, editDoc, pickSelected, renameDoc } from "./brainModel";
import { PageHead } from "./PageParts";
import { folderName, groupProjects, projectKey } from "./sidebarModel";
import type { BrainState } from "./useServer";

/**
 * محرر وثائق (قائمة + محرر markdown): يشتغل على مسودة محلية، وCtrl+S أو «حفظ» يرسل القائمة كاملة.
 * `saved` هو المحفوظ عند الخادم؛ لو تغيّر (رد جديد) تُعاد المسودة منه. `error` سبب رفض آخر حفظ.
 */
export function BrainEditor(props: { saved: BrainDoc[]; error?: string; connected: boolean; onSave: (docs: BrainDoc[]) => void; emptyHint: string }) {
  const [draft, setDraft] = useState(props.saved);
  const [sel, setSel] = useState<string | null>(props.saved[0]?.id ?? null);
  const [renaming, setRenaming] = useState(false);
  const savedKey = useMemo(() => JSON.stringify(props.saved), [props.saved]);
  const lastSaved = useRef(savedKey);

  // رد جديد من الخادم بوثائق مختلفة: نرجع المسودة منه (الرفض يرجّع نفس المحفوظ فيبقى عمل المستخدم)
  useEffect(() => {
    if (savedKey === lastSaved.current) return;
    lastSaved.current = savedKey;
    setDraft(props.saved);
    setSel((s) => pickSelected(props.saved, s));
  }, [savedKey, props.saved]);

  const dirty = brainDirty(props.saved, draft);
  const problem = brainProblem(draft);
  const usage = brainUsage(draft);
  const current = draft.find((d) => d.id === sel) ?? null;
  const canSave = dirty && !problem && props.connected;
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

  const add = () => {
    const next = addDoc(draft);
    setDraft(next);
    setSel(next[next.length - 1].id);
    setRenaming(true);
  };
  const remove = (d: BrainDoc) => {
    if (!window.confirm(`حذف «${d.title}»؟ ما ينحذف فعلياً إلا لما تحفظ.`)) return;
    const next = deleteDoc(draft, d.id);
    setDraft(next);
    setSel(pickSelected(next, null));
  };

  return (
    <div className="brain-editor">
      <div className="brain-list" role="listbox" aria-label="الوثائق">
        {draft.map((d) => (
          <button
            key={d.id}
            type="button"
            role="option"
            aria-selected={d.id === sel}
            className={`brain-item ${d.id === sel ? "on" : ""}`}
            onClick={() => {
              setSel(d.id);
              setRenaming(false);
            }}
          >
            {d.title || "بدون عنوان"}
          </button>
        ))}
        <button type="button" className="btn small" onClick={add} disabled={draft.length >= BRAIN_MAX_DOCS}>
          <IconPlus size={14} />
          وثيقة جديدة
        </button>
      </div>

      <div className="brain-pane">
        {current ? (
          <>
            <div className="brain-bar">
              {renaming ? (
                <input
                  className="brain-title-input"
                  aria-label="عنوان الوثيقة"
                  autoFocus
                  value={current.title}
                  onChange={(e) => setDraft(renameDoc(draft, current.id, e.target.value))}
                  onBlur={() => setRenaming(false)}
                  onKeyDown={(e) => (e.key === "Enter" || e.key === "Escape") && setRenaming(false)}
                />
              ) : (
                <h2 className="brain-title">{current.title || "بدون عنوان"}</h2>
              )}
              <button type="button" className="btn small" onClick={() => setRenaming(true)}>
                إعادة تسمية
              </button>
              <button type="button" className="btn small danger" onClick={() => remove(current)}>
                <IconTrash size={14} />
                حذف
              </button>
            </div>
            <textarea
              className="brain-text"
              dir="auto"
              spellCheck={false}
              aria-label={`محتوى ${current.title}`}
              value={current.content}
              onChange={(e) => setDraft(editDoc(draft, current.id, e.target.value))}
              placeholder="اكتب بصيغة markdown: قواعد، قرارات، سياق يحتاجه الوكيل…"
            />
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
          <button type="button" className="btn primary small push" disabled={!canSave} onClick={save} title="Ctrl+S">
            {dirty ? "حفظ" : "محفوظ"}
          </button>
        </div>
      </div>
    </div>
  );
}

/** صفحة عقل المشروع: اختيار مشروع (من جلساتك) ثم وثائقه */
export function BrainPage(props: { sessions: SessionInfo[]; brain: BrainState | null; connected: boolean; send: (c: ClientCommand) => boolean }) {
  const projects = useMemo(() => groupProjects(props.sessions), [props.sessions]);
  const [dir, setDir] = useState<string | null>(null);
  const current = projects.find((p) => p.dir === dir) ?? projects[0];
  const { send, connected } = props;
  const curDir = current?.dir;

  useEffect(() => {
    if (connected && curDir) send({ type: "brain-get", path: curDir });
  }, [curDir, connected, send]);

  // ما نعرض وثائق مشروع ثاني لحد ما يوصل رد المشروع المختار
  const fresh = !!(curDir && props.brain?.path && projectKey(props.brain.path) === projectKey(curDir));

  return (
    <div className="page brain-page">
      <PageHead title="عقل المشروع" sub="وثائق markdown تنضاف لتعليمات كل جلسة جديدة في هذا المشروع، بعد القواعد العامة. تنحفظ في بيانات Kecode ولا تلمس مستودعك." />
      {!current ? (
        <div className="empty" role="status">
          <h2>ما فيه مشاريع بعد</h2>
          <p>ابدأ جلسة في مجلد، وبعدها تقدر تضيف وثائق لعقله هنا. القواعد العامة (لكل المشاريع) في الإعدادات.</p>
        </div>
      ) : (
        <>
          <label className="field brain-project">
            <span>المشروع</span>
            <select value={current.dir} onChange={(e) => setDir(e.target.value)}>
              {projects.map((p) => (
                <option key={p.key} value={p.dir}>
                  {p.name}
                </option>
              ))}
            </select>
            <small className="muted" dir="ltr">
              {current.dir}
            </small>
          </label>
          {fresh ? (
            <BrainEditor
              key={current.dir}
              saved={props.brain!.project}
              error={props.brain!.error}
              connected={connected}
              emptyHint={`ما فيه وثائق لمشروع ${folderName(current.dir)} بعد. أضف وثيقة (مثلاً: قواعد الكود، قرارات معمارية).`}
              onSave={(docs) => send({ type: "brain-save", scope: "project", path: current.dir, docs })}
            />
          ) : (
            <p className="muted">جارٍ التحميل…</p>
          )}
        </>
      )}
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
