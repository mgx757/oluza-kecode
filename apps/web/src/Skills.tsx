import { useEffect, useMemo, useRef, useState } from "react";
import { SKILLS_DOCS_URL, type ClientCommand, type ProjectEntry, type SessionInfo, type SkillDetail, type SkillEntry, type SkillRoot } from "@seework/shared";
import { EngineLogo } from "./engineLogos";
import { IconClose, IconFolder, IconRetry, IconSearch, IconSliders } from "./icons";
import { CopyButton } from "./EngineUi";
import { Markdown } from "./markdown";
import type { SkillsQuery } from "./nav";
import { SOURCE_ICON, SkillsRail } from "./SkillsRail";
import { engineName, lsGet, lsSet } from "./sessionUi";
import { ToolBtn } from "./TasksList";
import { agoLabel } from "./projectsModel";
import { compatibleSessions, DEFAULT_SKILL_VIEW, duplicateHint, flagsActive, isReadOnly, precedenceText, skillProjects, SOURCE_TEXT, SOURCE_TONE, srcTitle, viewSkills, type SkillFlags, type SkillView } from "./skillsModel";

export interface SkillsState {
  skills: SkillEntry[];
  roots: SkillRoot[];
  at: number;
}

/** وين تنزّل الجلسة اللي نبغى ندرج فيها المهارة: جلسة موجودة، أو جلسة جديدة في مجلد */
export type SkillTarget = { sessionId: string } | { newInDir: string };

const bytes = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`);

/** شارات البطاقة/الصف: يدوي فقط · مكرر · للقراءة فقط */
function SkillBadges({ s }: { s: SkillEntry }) {
  const dup = duplicateHint(s);
  return (
    <>
      {s.manualOnly && (
        <span className="badge tone-neutral" title="disable-model-invocation: ما يستدعيها النموذج بنفسه، تستدعيها أنت يدوياً">
          يدوي فقط
        </span>
      )}
      {dup && (
        <span className="badge tone-warning" title={dup}>
          مكرر
        </span>
      )}
      {isReadOnly(s) && (
        <span className="badge tone-info" title="تُعدَّل من claude.ai">
          للقراءة فقط
        </span>
      )}
    </>
  );
}

/** المصدر (أيقونة ونص) والمحرّك */
function SkillOrigin({ s }: { s: SkillEntry }) {
  return (
    <span className="sk-origin">
      <span className="sk-src-ico" aria-hidden="true">
        {SOURCE_ICON[s.source]}
      </span>
      <span className="sk-src">{SOURCE_TEXT(s)}</span>
      {s.project && (
        <bdi dir="ltr" className="ch-chip mono">
          {s.project.name}
        </bdi>
      )}
      <span className="sk-eng" title={engineName(s.engine)}>
        <EngineLogo engine={s.engine} size={13} />
        <span className="sr-only">{engineName(s.engine)}</span>
      </span>
    </span>
  );
}

function SkillCard(props: { s: SkillEntry; selected: boolean; onSelect: () => void; onKeyDown: (e: React.KeyboardEvent) => void; focusable: boolean }) {
  const { s } = props;
  return (
    <button type="button" className={`sk-card ${props.selected ? "is-selected" : ""} ${s.error ? "has-error" : ""}`} data-skill={s.id} aria-pressed={props.selected} tabIndex={props.focusable ? 0 : -1} onClick={props.onSelect} onKeyDown={props.onKeyDown}>
      <bdi className="sk-name" dir="ltr">
        {s.name}
      </bdi>
      <span className="sk-desc" dir="auto">
        {s.error ? s.error : s.description || "بدون وصف"}
      </span>
      <span className="sk-meta">
        <SkillOrigin s={s} />
        <SkillBadges s={s} />
        <span className="sk-files">{s.fileCount} ملف</span>
      </span>
    </button>
  );
}

function SkillRow(props: { s: SkillEntry; selected: boolean; onSelect: () => void; onKeyDown: (e: React.KeyboardEvent) => void; focusable: boolean }) {
  const { s } = props;
  return (
    <button type="button" className={`sk-row ${props.selected ? "is-selected" : ""} ${s.error ? "has-error" : ""}`} data-skill={s.id} aria-pressed={props.selected} tabIndex={props.focusable ? 0 : -1} onClick={props.onSelect} onKeyDown={props.onKeyDown}>
      <bdi className="sk-name" dir="ltr">
        {s.name}
      </bdi>
      <span className="sk-desc" dir="auto">
        {s.error ? s.error : s.description || "بدون وصف"}
      </span>
      <SkillOrigin s={s} />
      <SkillBadges s={s} />
      <span className="sk-files">{s.fileCount} ملف</span>
    </button>
  );
}

function UsePicker(props: { skill: SkillEntry; sessions: SessionInfo[]; projects: ProjectEntry[]; titleOf: (s: SessionInfo) => string; dirOfSession: (s: SessionInfo) => string; onUse: (t: SkillTarget) => void }) {
  const { skill } = props;
  const compat = compatibleSessions(skill, props.sessions, props.dirOfSession);
  const own = skill.project ? props.projects.find((p) => p.key === skill.project!.key) : undefined;
  const choices = own ? [own] : props.projects.filter((p) => p.exists);
  const [dir, setDir] = useState(choices[0]?.dir ?? "");
  return (
    <div className="sk-use" role="group" aria-label="استخدم في جلسة">
      <p className="sk-use-hint">
        يُدرج <bdi dir="ltr">{skill.invoke}</bdi> في خانة الكتابة؛ ما يُرسل شي لين تضغط إرسال.
      </p>
      {compat.length > 0 ? (
        <ul className="sk-use-list">
          {compat.map((s) => (
            <li key={s.id}>
              <button type="button" className="btn small" data-use-session={s.id} onClick={() => props.onUse({ sessionId: s.id })}>
                {props.titleOf(s)}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="ov-empty">ما فيه جلسة {engineName(skill.engine)} مناسبة. ابدأ جلسة جديدة:</p>
      )}
      <div className="sk-use-new">
        {!own && choices.length > 1 && (
          <select value={dir} aria-label="مشروع الجلسة الجديدة" onChange={(e) => setDir(e.target.value)}>
            {choices.map((p) => (
              <option key={p.key} value={p.dir}>
                {p.name}
              </option>
            ))}
          </select>
        )}
        <button type="button" className="btn small primary" disabled={!dir} data-use-new onClick={() => props.onUse({ newInDir: dir })}>
          جلسة جديدة{choices.length === 1 && choices[0] ? ` في ${choices[0].name}` : ""}
        </button>
      </div>
      {!dir && <p className="ov-empty">أضف مشروعاً أولاً لتبدأ جلسة.</p>}
    </div>
  );
}

export function Details(props: {
  skill: SkillEntry;
  detail: SkillDetail | undefined;
  folder: { id: string; ok: boolean; error?: string } | null;
  sessions: SessionInfo[];
  projects: ProjectEntry[];
  titleOf: (s: SessionInfo) => string;
  dirOfSession: (s: SessionInfo) => string;
  connected: boolean;
  onBack: () => void;
  onOpenFolder: () => void;
  onUse: (t: SkillTarget) => void;
  /** مهارات ثانية بنفس الاسم والمحرّك (لشرح الأولوية) */
  peers?: SkillEntry[];
}) {
  const { skill: s, detail: d } = props;
  const [picking, setPicking] = useState(false);
  useEffect(() => setPicking(false), [s.id]);
  const dup = duplicateHint(s);
  const precedence = precedenceText(s, props.peers ?? []);
  return (
    <aside className="sk-detail" aria-label={`تفاصيل ${s.name}`} data-detail={s.id} tabIndex={-1}>
      <div className="sk-detail-bar">
        <button type="button" className="btn small sk-back" onClick={props.onBack}>
          ← كل المهارات
        </button>
        <button type="button" className="icon-btn small sk-close" aria-label="إغلاق التفاصيل (Esc)" title="إغلاق (Esc)" onClick={props.onBack}>
          <IconClose size={14} />
        </button>
      </div>
      <header className="sk-detail-head">
        <h2 dir="ltr">{s.name}</h2>
        <div className="sk-meta">
          <span className="sk-origin">
            <span className="sk-src-ico" aria-hidden="true">
              {SOURCE_ICON[s.source]}
            </span>
            <span className="sk-src">{SOURCE_TEXT(s)}</span>
            {s.project && (
              <bdi dir="ltr" className="ch-chip mono">
                {s.project.name}
              </bdi>
            )}
          </span>
          <span className="sk-origin">
            <EngineLogo engine={s.engine} size={13} />
            {engineName(s.engine)}
          </span>
          {s.manualOnly && <span className="badge tone-neutral">يدوي فقط</span>}
        </div>
      </header>

      <div className="sk-invoke" role="group" aria-label="الاستدعاء">
        <div className="sk-invoke-row">
          <code dir="ltr" className="sk-chip mono" data-invoke>{s.invoke}</code>
          <CopyButton text={s.invoke} />
        </div>
        {s.aliases?.length ? (
          <div className="sk-invoke-row alt">
            <span className="muted small-text">أو</span>
            <code dir="ltr" className="sk-chip mono" data-aliases>{s.aliases.join("  ")}</code>
            <CopyButton text={s.aliases[0]!} />
          </div>
        ) : null}
      </div>

      {!s.error && (
        <div className="sk-actions">
          <button type="button" className="btn primary" aria-expanded={picking} onClick={() => setPicking(!picking)}>
            استخدم في جلسة
          </button>
        </div>
      )}
      {picking && <UsePicker skill={s} sessions={props.sessions} projects={props.projects} titleOf={props.titleOf} dirOfSession={props.dirOfSession} onUse={props.onUse} />}

      {precedence && (
        <div className={`banner ${s.duplicate?.first === false ? "tone-warning" : "tone-info"}`} role="note" title={dup ?? undefined}>
          <div>{precedence}</div>
        </div>
      )}
      {!precedence && dup && (
        <div className="banner tone-warning" role="note">
          <div>{dup}</div>
        </div>
      )}
      {s.source === "account" && (
        <div className="banner tone-info" role="note" data-readonly-note>
          <div>للقراءة فقط — تُعدَّل من claude.ai</div>
        </div>
      )}

      {s.description && !s.error && (
        <p className="sk-detail-desc" dir="auto">
          {s.description}
        </p>
      )}

      {s.error || d?.error ? (
        <div className="banner tone-danger" role="alert">
          <div>{d?.error ?? s.error}</div>
        </div>
      ) : !d ? (
        <p className="ov-loading" role="status">
          جارٍ تحميل المهارة…
        </p>
      ) : (
        <>
          <details className="sk-fold">
            <summary>البيانات (frontmatter) · {d.frontmatter.length}</summary>
            {d.frontmatter.length ? (
              <table className="sk-fm">
                <tbody>
                  {d.frontmatter.map(([k, v]) => (
                    <tr key={k}>
                      <th scope="row" dir="ltr">
                        {k}
                      </th>
                      <td dir="auto">{v}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="ov-muted">ما فيه frontmatter.</p>
            )}
          </details>
          <section aria-labelledby="sk-body" className="sk-body">
            <h3 id="sk-body">SKILL.md</h3>
            <Markdown source={d.body} />
          </section>
          <section aria-labelledby="sk-files">
            <h3 id="sk-files">الملفات ({d.files.length})</h3>
            <ul className="sk-filelist">
              {d.files.map((f) => (
                <li key={f.name}>
                  <bdi dir="ltr" className="mono">
                    {f.name}
                  </bdi>
                  <span className="ov-muted">{bytes(f.size)}</span>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}

      <section className="sk-where" aria-label="المكان">
        <code dir="ltr" className="mono sk-path-text" title={d?.path ?? s.path}>
          {d?.path ?? s.path}
        </code>
        <button type="button" className="btn small" disabled={!props.connected} onClick={props.onOpenFolder}>
          <IconFolder size={14} />
          فتح المجلد
        </button>
      </section>
      {props.folder && !props.folder.ok && (
        <p className="ov-muted" role="alert">
          تعذّر فتح المجلد: {props.folder.error}
        </p>
      )}
    </aside>
  );
}

function EmptyState({ roots }: { roots: SkillRoot[] }) {
  return (
    <div className="empty" role="status" data-empty="skills">
      <h2>ما فيه مهارات بعد</h2>
      <p>المهارة مجلد فيه ملف SKILL.md (اسم ووصف ثم تعليمات) يتعلّم منه المحرّك مهمة معيّنة. SeeWork يقرأها من هذي الأماكن:</p>
      <ul className="sk-roots">
        {roots.map((r) => (
          <li key={r.path}>
            <span>{r.label}</span>
            <bdi dir="ltr" className="mono">
              {r.path}
            </bdi>
            <span className={`badge ${r.exists ? "tone-success" : "tone-neutral"}`}>{r.exists ? "موجود" : "غير موجود"}</span>
          </li>
        ))}
      </ul>
      <a className="btn small primary" href={SKILLS_DOCS_URL} target="_blank" rel="noopener noreferrer">
        دليل المهارات من Anthropic
      </a>
    </div>
  );
}

export type SkillsLayout = "cards" | "list";
const LAYOUT_KEY = "seework.skills.layout";

/** رأس المهارات (48px): عنوان المرشّح والعدد، ثم بحث يتوسّع، وتخصيص (الأعلام والترتيب)، وبطاقات/قائمة، وتحديث */
function SkillsHeader(props: {
  title: string;
  count: number;
  view: SkillView;
  onView: (patch: Partial<SkillView>) => void;
  layout: SkillsLayout;
  onLayout: (l: SkillsLayout) => void;
  refreshing: boolean;
  connected: boolean;
  onRefresh: () => void;
  checkedAt: number;
}) {
  const { view } = props;
  const [custom, setCustom] = useState(false);
  const customRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!custom) return;
    const onDown = (e: MouseEvent) => {
      if (!customRef.current?.contains(e.target as Node)) setCustom(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setCustom(false);
      customRef.current?.querySelector<HTMLElement>(".tk-tool")?.focus();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [custom]);
  const active = flagsActive(view.flags) || view.sort !== "name";
  const flag = (k: keyof SkillFlags, label: string, hint: string) => (
    <label className="checkline" title={hint}>
      <input type="checkbox" checked={!!view.flags[k]} onChange={(e) => props.onView({ flags: { ...view.flags, [k]: e.target.checked } })} />
      <span>{label}</span>
    </label>
  );
  return (
    <header className="sk-head">
      <h2 className="sk-head-title" dir="auto">
        {props.title}
        <span className="tk-head-count">{props.count}</span>
      </h2>
      <div className="tk-head-tools" role="toolbar" aria-label="أدوات المهارات">
        <label className={`sk-search ${view.q ? "has-value" : ""}`} title="بحث (/)">
          <IconSearch size={15} />
          <input
            id="sk-search"
            type="search"
            placeholder="بحث في المهارات…"
            aria-label="بحث في المهارات"
            value={view.q}
            dir="auto"
            onChange={(e) => props.onView({ q: e.target.value })}
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              e.stopPropagation();
              if (view.q) props.onView({ q: "" });
              else (e.target as HTMLInputElement).blur();
            }}
          />
        </label>
        <div className="tk-custom" ref={customRef}>
          <ToolBtn label="تخصيص" title={active ? "تخصيص (فيه تصفية أو ترتيب مفعّل)" : "تخصيص: الأعلام والترتيب"} on={custom} dot={active} expanded={custom} onClick={() => setCustom((v) => !v)}>
            <IconSliders size={16} />
          </ToolBtn>
          {custom && (
            <div className="tk-pop popover glass-strong" role="dialog" aria-label="تخصيص المهارات">
              <fieldset className="field sk-flags">
                <legend className="field-label">الأعلام</legend>
                {flag("manual", "يدوي فقط", "disable-model-invocation: تستدعيها أنت يدوياً")}
                {flag("dup", "مكرر", "نفس الاسم في أكثر من مصدر")}
                {flag("ro", "للقراءة فقط", "مهارات الحساب (تُعدَّل من claude.ai)")}
              </fieldset>
              <div className="field">
                <span className="field-label" id="sk-sort-l">
                  الترتيب
                </span>
                <div className="seg" role="radiogroup" aria-labelledby="sk-sort-l">
                  {(
                    [
                      ["name", "الاسم"],
                      ["mtime", "آخر تعديل"],
                    ] as const
                  ).map(([id, label]) => (
                    <button key={id} type="button" role="radio" aria-checked={view.sort === id} className={`seg-btn ${view.sort === id ? "on" : ""}`} onClick={() => props.onView({ sort: id })}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              {active && (
                <button type="button" className="link-btn" onClick={() => props.onView({ flags: {}, sort: "name" })}>
                  مسح التخصيص
                </button>
              )}
            </div>
          )}
        </div>
        <div className="seg sk-layout-seg" role="radiogroup" aria-label="طريقة العرض">
          <button type="button" role="radio" aria-checked={props.layout === "cards"} className={`seg-btn ${props.layout === "cards" ? "on" : ""}`} title="بطاقات" aria-label="بطاقات" onClick={() => props.onLayout("cards")}>
            ▦
          </button>
          <button type="button" role="radio" aria-checked={props.layout === "list"} className={`seg-btn ${props.layout === "list" ? "on" : ""}`} title="قائمة" aria-label="قائمة" onClick={() => props.onLayout("list")}>
            ☰
          </button>
        </div>
        <ToolBtn label={props.refreshing ? "جارٍ الفحص…" : "تحديث"} title={`تحديث (آخر فحص ${agoLabel(props.checkedAt)})`} disabled={!props.connected || props.refreshing} onClick={props.onRefresh}>
          <IconRetry size={16} />
        </ToolBtn>
      </div>
    </header>
  );
}

/** الحالة الفاضية لكل مصدر: وين تنحط مهاراته */
function SOURCE_EMPTY(src: string): { title: string; body: string } | null {
  switch (src) {
    case "user":
      return { title: "ما فيه مهارات شخصية", body: "المهارات الشخصية تكون في ~/.claude/skills/<الاسم>/SKILL.md (أو ~/.codex/skills لـ Codex) وتشتغل في كل مشاريعك." };
    case "project":
      return { title: "ما فيه مهارات لهذا المشروع", body: "مهارات المشروع في .claude/skills/<الاسم>/SKILL.md داخل المستودع، وتنشارك مع فريقك عبر git." };
    case "plugin":
      return { title: "ما فيه مهارات من الإضافات", body: "الإضافات المثبّتة في Claude Code تجيب مهاراتها معها، وتُستدعى بـ /<الإضافة>:<المهارة>." };
    case "account":
      return { title: "ما فيه مهارات من حسابك", body: "مهارات حساب claude.ai تتزامن لجهازك وتنعرض هنا للقراءة فقط؛ تعديلها من claude.ai." };
    case "enterprise":
      return { title: "ما فيه مهارات من المؤسسة", body: "مهارات المؤسسة يوزّعها المسؤول عبر الإعدادات المُدارة، ولها الأولوية على الباقي." };
    default:
      return null;
  }
}

/** العرض من الرابط (أو حالة محلية لو الصفحة بدون رابط) */
function useSkillView(query: SkillsQuery | undefined, onQuery: ((q: SkillsQuery) => void) | undefined) {
  const [local, setLocal] = useState<SkillsQuery>({});
  const q = onQuery ? (query ?? {}) : local;
  const flagSet = new Set((q.flags ?? "").split(",").filter(Boolean));
  const view: SkillView = { src: q.src ?? "all", engine: q.engine ?? "all", q: q.q ?? "", flags: { manual: flagSet.has("manual"), dup: flagSet.has("dup"), ro: flagSet.has("ro") }, sort: q.sort === "mtime" ? "mtime" : "name" };
  const set = (patch: Partial<SkillView> & { sel?: string | null }) => {
    const v = { ...view, ...patch };
    const flags = (["manual", "dup", "ro"] as const).filter((f) => v.flags[f]).join(",");
    const sel = patch.sel === undefined ? q.sel : patch.sel ?? undefined;
    const next: SkillsQuery = { ...(v.src !== "all" ? { src: v.src } : {}), ...(v.engine !== "all" ? { engine: v.engine } : {}), ...(v.q ? { q: v.q } : {}), ...(flags ? { flags } : {}), ...(v.sort === "mtime" ? { sort: "mtime" as const } : {}), ...(sel ? { sel } : {}) };
    if (onQuery) onQuery(next);
    else setLocal(next);
  };
  return { view, sel: q.sel ?? null, set };
}

export function SkillsPage(props: {
  state: SkillsState | null;
  details: Record<string, SkillDetail>;
  folder: { id: string; ok: boolean; error?: string } | null;
  connected: boolean;
  send: (c: ClientCommand) => void;
  sessions: SessionInfo[];
  projects: ProjectEntry[];
  titleOf: (s: SessionInfo) => string;
  dirOfSession: (s: SessionInfo) => string;
  onUse: (skill: SkillEntry, target: SkillTarget) => void;
  /** حالة العرض في الرابط (#/skills?src=…) */
  query?: SkillsQuery;
  onQuery?: (q: SkillsQuery) => void;
}) {
  const { send, connected, state } = props;
  const { view, sel: selected, set } = useSkillView(props.query, props.onQuery);
  const setSelected = (id: string | null) => set({ sel: id });
  const [refreshing, setRefreshing] = useState(false);
  const [layout, setLayout] = useState<SkillsLayout>(() => (lsGet(LAYOUT_KEY) === "list" ? "list" : "cards"));
  const setLayoutPersist = (l: SkillsLayout) => {
    setLayout(l);
    lsSet(LAYOUT_KEY, l);
  };
  useEffect(() => {
    if (connected) send({ type: "skills-get" });
  }, [connected, send]);
  useEffect(() => setRefreshing(false), [state?.at]);
  useEffect(() => {
    if (connected && selected) send({ type: "skill-get", id: selected });
  }, [connected, selected, send]);

  const skills = state?.skills ?? [];
  const shown = useMemo(() => viewSkills(skills, view), [skills, view.src, view.engine, view.q, view.flags.manual, view.flags.dup, view.flags.ro, view.sort]); // eslint-disable-line react-hooks/exhaustive-deps
  /** المشاريع المسجّلة ومشاريع المهارات (بدون تكرار) */
  const railProjects = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of props.projects) m.set(p.key, p.name);
    for (const p of skillProjects(skills)) if (!m.has(p.key)) m.set(p.key, p.name);
    return [...m].map(([key, name]) => ({ key, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [props.projects, skills]);
  const current = selected ? skills.find((s) => s.id === selected) : undefined;
  // المحدّدة اختفت بعد تحديث: نقفل اللوحة
  useEffect(() => {
    if (selected && state && !current) setSelected(null);
  }, [selected, state, current]); // eslint-disable-line react-hooks/exhaustive-deps
  // لوحة المفاتيح: ↑↓/←→ تنقّل (في البطاقات ↑↓ بعدد الأعمدة)، Enter يفتح التفاصيل
  const gridRef = useRef<HTMLDivElement>(null);
  const selIdx = shown.findIndex((s) => s.id === selected);
  const [focusId, setFocusId] = useState<string | null>(null);
  const focusAt = shown.findIndex((s) => s.id === focusId);
  const focusIdx = focusAt >= 0 ? focusAt : selIdx >= 0 ? selIdx : 0;
  const onItemKey = (e: React.KeyboardEvent, i: number) => {
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    const cols = layout === "list" ? 1 : Math.max(1, getComputedStyle(gridRef.current!).gridTemplateColumns.split(" ").filter(Boolean).length);
    const step: Record<string, number> = { ArrowDown: cols, ArrowUp: -cols, ArrowRight: rtl ? -1 : 1, ArrowLeft: rtl ? 1 : -1 };
    let to: number | null = null;
    if (e.key in step) to = i + step[e.key]!;
    else if (e.key === "Home") to = 0;
    else if (e.key === "End") to = shown.length - 1;
    else if (e.key === "Enter") {
      e.preventDefault();
      setSelected(shown[i]!.id);
      requestAnimationFrame(() => document.querySelector<HTMLElement>(".sk-detail")?.focus());
      return;
    }
    if (to === null) return;
    e.preventDefault();
    const t = shown[Math.max(0, Math.min(shown.length - 1, to))];
    if (!t) return;
    setFocusId(t.id);
    requestAnimationFrame(() => gridRef.current?.querySelector<HTMLElement>(`[data-skill="${CSS.escape(t.id)}"]`)?.focus());
  };
  // «/» يركّز البحث، وEsc يقفل التفاصيل (خارج حقول الكتابة والنوافذ)
  const selRef = useRef(selected);
  selRef.current = selected;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest("input, textarea, select, [contenteditable], [role='dialog'], [role='menu']")) return;
      if (e.key === "/") {
        e.preventDefault();
        document.getElementById("sk-search")?.focus();
      } else if (e.key === "Escape" && selRef.current) {
        e.preventDefault();
        const id = selRef.current;
        setSelected(null);
        requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-skill="${CSS.escape(id)}"]`)?.focus());
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  /** الحالة الفاضية لمصدر بعينه (بدون بحث أو أعلام) */
  const sourceEmpty = !view.q.trim() && !flagsActive(view.flags) && view.src !== "all" ? SOURCE_EMPTY(view.src.split(":")[0]!) : null;
  const filtered = !!view.q.trim() || view.src !== "all" || view.engine !== "all" || flagsActive(view.flags);
  const refresh = () => {
    setRefreshing(true);
    send({ type: "skills-get", refresh: true });
  };

  return (
    <div className={`sk-page ${current ? "with-drawer" : ""}`} data-page="skills">
      {state && skills.length > 0 && <SkillsRail skills={skills} projects={railProjects} src={view.src} engine={view.engine} onSrc={(src) => set({ src })} onEngine={(engine) => set({ engine })} />}
      <section className="sk-center" aria-label="المهارات">
        {!connected && (
          <div className="banner tone-danger" role="alert">
            <div>
              <strong>الخادم غير متصل.</strong> ما نقدر نقرأ المهارات الحين.
            </div>
          </div>
        )}
        {!state ? (
          <p className="ov-loading" role="status">
            {connected ? "جارٍ فحص المهارات…" : "بانتظار الاتصال بالخادم…"}
          </p>
        ) : skills.length === 0 ? (
          <EmptyState roots={state.roots} />
        ) : (
          <>
            <SkillsHeader
              title={srcTitle(view.src, railProjects) + (view.engine !== "all" ? ` · ${view.engine === "codex" ? "Codex" : "Claude"}` : "")}
              count={shown.length}
              view={view}
              onView={set}
              layout={layout}
              onLayout={setLayoutPersist}
              refreshing={refreshing}
              connected={connected}
              onRefresh={refresh}
              checkedAt={state.at}
            />
            <div className="sk-scroll">
              {shown.length === 0 ? (
                <div className="empty sk-empty" role="status">
                  {sourceEmpty ? (
                    <>
                      <div className="empty-icon" aria-hidden="true">
                        {SOURCE_ICON[view.src.split(":")[0]!] ?? "✦"}
                      </div>
                      <h2>{sourceEmpty.title}</h2>
                      <p>{sourceEmpty.body}</p>
                    </>
                  ) : (
                    <>
                      <h2>ما فيه نتائج</h2>
                      <p>{filtered ? "ما لقينا مهارة تطابق البحث والمرشّحات." : "ما فيه مهارات."}</p>
                    </>
                  )}
                  <div className="sk-empty-actions">
                    {filtered && (
                      <button type="button" className="btn small" onClick={() => set({ ...DEFAULT_SKILL_VIEW })}>
                        مسح المرشّحات
                      </button>
                    )}
                    <a className="btn small" href={SKILLS_DOCS_URL} target="_blank" rel="noopener noreferrer">
                      دليل المهارات
                    </a>
                  </div>
                </div>
              ) : (
                <div className={layout === "list" ? "sk-rows" : "sk-grid"} role="list" ref={gridRef} aria-label="المهارات" aria-describedby="sk-keys">
                  {shown.map((s, i) => {
                    const Item = layout === "list" ? SkillRow : SkillCard;
                    return (
                      <div key={s.id} role="listitem">
                        <Item s={s} selected={s.id === selected} focusable={i === focusIdx} onSelect={() => setSelected(s.id)} onKeyDown={(e) => onItemKey(e, i)} />
                      </div>
                    );
                  })}
                </div>
              )}
              <p id="sk-keys" className="sr-only">
                ↑↓ و←→ للتنقل، Enter يفتح التفاصيل، / للبحث، Esc يقفل التفاصيل.
              </p>
            </div>
          </>
        )}
      </section>
      {current && (
        <Details
          skill={current}
          detail={props.details[current.id]}
          folder={props.folder?.id === current.id ? props.folder : null}
          sessions={props.sessions}
          projects={props.projects}
          titleOf={props.titleOf}
          dirOfSession={props.dirOfSession}
          connected={connected}
          onBack={() => setSelected(null)}
          onOpenFolder={() => send({ type: "skill-open-folder", id: current.id })}
          onUse={(t) => props.onUse(current, t)}
          peers={skills.filter((x) => x.id !== current.id && x.engine === current.engine && x.name === current.name)}
        />
      )}
    </div>
  );
}
