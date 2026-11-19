import { useEffect, useMemo, useState } from "react";
import { SKILLS_DOCS_URL, type ClientCommand, type ProjectEntry, type SessionInfo, type SkillDetail, type SkillEntry, type SkillRoot } from "@kecode/shared";
import { EngineLogo } from "./engineLogos";
import { IconRetry, IconSearch } from "./icons";
import { Markdown } from "./markdown";
import { PageHead } from "./PageParts";
import { engineName } from "./sessionUi";
import { agoLabel } from "./projectsModel";
import { compatibleSessions, duplicateHint, EMPTY_SKILL_FILTER, filterSkills, SKILL_SOURCE_FILTERS, skillProjects, SOURCE_TEXT, SOURCE_TONE, type SkillFilter } from "./skillsModel";

export interface SkillsState {
  skills: SkillEntry[];
  roots: SkillRoot[];
  at: number;
}

/** وين تنزّل الجلسة اللي نبغى ندرج فيها المهارة: جلسة موجودة، أو جلسة جديدة في مجلد */
export type SkillTarget = { sessionId: string } | { newInDir: string };

const bytes = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`);

function SkillCard(props: { s: SkillEntry; selected: boolean; onSelect: () => void }) {
  const { s } = props;
  const dup = duplicateHint(s);
  return (
    <button type="button" className={`sk-card ${props.selected ? "is-selected" : ""} ${s.error ? "has-error" : ""}`} data-skill={s.id} aria-pressed={props.selected} onClick={props.onSelect}>
      <span className="sk-card-top">
        <span className="sk-engine" title={engineName(s.engine)}>
          <EngineLogo engine={s.engine} size={18} />
        </span>
        <bdi className="sk-name" dir="ltr">
          {s.name}
        </bdi>
      </span>
      <span className="sk-desc" dir="auto">
        {s.error ? s.error : s.description || "بدون وصف"}
      </span>
      <span className="sk-meta">
        <span className={`badge tone-${SOURCE_TONE[s.source]}`}>{SOURCE_TEXT(s)}</span>
        {s.manualOnly && (
          <span className="badge tone-neutral" title="disable-model-invocation: ما يستدعيها النموذج بنفسه، تستدعيها أنت يدوياً">
            يدوي فقط
          </span>
        )}
        {s.project && <span className="ov-chip">{s.project.name}</span>}
        {dup && (
          <span className="badge tone-warning" title={dup}>
            مكرر
          </span>
        )}
        <span className="sk-files">{s.fileCount} ملف</span>
      </span>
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
}) {
  const { skill: s, detail: d } = props;
  const [picking, setPicking] = useState(false);
  const dup = duplicateHint(s);
  return (
    <aside className="sk-detail" aria-label={`تفاصيل ${s.name}`} data-detail={s.id}>
      <button type="button" className="btn small sk-back" onClick={props.onBack}>
        ← كل المهارات
      </button>
      <header className="sk-detail-head">
        <span className="sk-engine">
          <EngineLogo engine={s.engine} size={22} />
        </span>
        <div>
          <h2 dir="ltr">{s.name}</h2>
          <div className="sk-meta">
            <span className={`badge tone-${SOURCE_TONE[s.source]}`}>{SOURCE_TEXT(s)}</span>
            {s.manualOnly && <span className="badge tone-neutral">يدوي فقط</span>}
            {s.project && <span className="ov-chip">{s.project.name}</span>}
            <span className="sk-files">{engineName(s.engine)}</span>
          </div>
        </div>
      </header>
      {dup && (
        <div className="banner tone-warning" role="note">
          <div>{dup}</div>
        </div>
      )}
      {s.source === "account" && (
        <div className="banner tone-info" role="note" data-readonly-note>
          <div>للقراءة فقط — تُعدَّل من claude.ai</div>
        </div>
      )}
      {!s.error && (
        <div className="sk-actions">
          <button type="button" className="btn small primary" aria-expanded={picking} onClick={() => setPicking(!picking)}>
            استخدم في جلسة
          </button>
          <button type="button" className="btn small" disabled={!props.connected} onClick={props.onOpenFolder}>
            فتح المجلد
          </button>
        </div>
      )}
      {props.folder && !props.folder.ok && (
        <p className="ov-muted" role="alert">
          تعذّر فتح المجلد: {props.folder.error}
        </p>
      )}
      {picking && <UsePicker skill={s} sessions={props.sessions} projects={props.projects} titleOf={props.titleOf} dirOfSession={props.dirOfSession} onUse={props.onUse} />}

      <dl className="sk-path">
        <dt>الاستدعاء</dt>
        <dd dir="ltr" className="mono" data-invoke>
          {s.invoke}
        </dd>
        {s.aliases?.length ? (
          <dd dir="ltr" className="mono ov-muted" data-aliases>
            {s.aliases.join("  ")}
          </dd>
        ) : null}
        <dt>المسار</dt>
        <dd dir="ltr" className="mono">
          {d?.path ?? s.path}
        </dd>
      </dl>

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
          <section aria-labelledby="sk-fm">
            <h3 id="sk-fm">البيانات (frontmatter)</h3>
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
          </section>
          <section aria-labelledby="sk-body">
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
    </aside>
  );
}

function EmptyState({ roots }: { roots: SkillRoot[] }) {
  return (
    <div className="empty" role="status" data-empty="skills">
      <h2>ما فيه مهارات بعد</h2>
      <p>المهارة مجلد فيه ملف SKILL.md (اسم ووصف ثم تعليمات) يتعلّم منه المحرّك مهمة معيّنة. Kecode يقرأها من هذي الأماكن:</p>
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
}) {
  const { send, connected, state } = props;
  const [filter, setFilter] = useState<SkillFilter>(EMPTY_SKILL_FILTER);
  const [selected, setSelected] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => {
    if (connected) send({ type: "skills-get" });
  }, [connected, send]);
  useEffect(() => setRefreshing(false), [state?.at]);
  useEffect(() => {
    if (connected && selected) send({ type: "skill-get", id: selected });
  }, [connected, selected, send]);

  const skills = state?.skills ?? [];
  const shown = useMemo(() => filterSkills(skills, filter), [skills, filter]);
  const projects = useMemo(() => skillProjects(skills), [skills]);
  const current = selected ? skills.find((s) => s.id === selected) : undefined;
  // المحدّدة اختفت بعد تحديث: نرجع للقائمة
  useEffect(() => {
    if (selected && state && !current) setSelected(null);
  }, [selected, state, current]);
  const filtered = filter.q.trim() || filter.source !== "all" || filter.engine !== "all" || filter.project !== "all";

  return (
    <div className={`page skills-page ${current ? "has-detail" : ""}`} data-page="skills">
      <PageHead
        title="المهارات"
        sub="مهارات Claude وCodex المثبّتة على جهازك: شخصية ومشاريع وإضافات. للقراءة والاستخدام فقط."
        actions={
          <button
            type="button"
            className={`btn small ${refreshing ? "is-loading" : ""}`}
            disabled={!connected || refreshing}
            onClick={() => {
              setRefreshing(true);
              send({ type: "skills-get", refresh: true });
            }}
          >
            <IconRetry size={14} />
            {refreshing ? "جارٍ الفحص…" : "تحديث"}
          </button>
        }
      />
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
        <div className="sk-layout">
          <div className="sk-list">
            <div className="sk-toolbar" role="search">
              <label className="sk-search">
                <IconSearch size={14} />
                <input type="search" placeholder="بحث في المهارات…" aria-label="بحث في المهارات" value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value })} dir="auto" />
              </label>
              <label className="field compact">
                <span>المصدر</span>
                <select value={filter.source} onChange={(e) => setFilter({ ...filter, source: e.target.value as SkillFilter["source"] })}>
                  {SKILL_SOURCE_FILTERS.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field compact">
                <span>المحرّك</span>
                <select value={filter.engine} onChange={(e) => setFilter({ ...filter, engine: e.target.value as SkillFilter["engine"] })}>
                  <option value="all">الكل</option>
                  <option value="claude-code">Claude</option>
                  <option value="codex">Codex</option>
                </select>
              </label>
              {projects.length > 0 && (
                <label className="field compact">
                  <span>المشروع</span>
                  <select value={filter.project} onChange={(e) => setFilter({ ...filter, project: e.target.value })}>
                    <option value="all">الكل</option>
                    {projects.map((p) => (
                      <option key={p.key} value={p.key}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <span className="ov-muted sk-count" role="status">
                {shown.length} من {skills.length} · آخر فحص {agoLabel(state.at)}
              </span>
            </div>
            {shown.length === 0 ? (
              <div className="empty" role="status">
                <h2>ما فيه نتائج</h2>
                <p>{filtered ? "ما لقينا مهارة تطابق البحث والمرشّحات." : "ما فيه مهارات."}</p>
                {filtered && (
                  <button type="button" className="btn small" onClick={() => setFilter(EMPTY_SKILL_FILTER)}>
                    مسح المرشّحات
                  </button>
                )}
              </div>
            ) : (
              <div className="sk-grid" role="list">
                {shown.map((s) => (
                  <div key={s.id} role="listitem">
                    <SkillCard s={s} selected={s.id === selected} onSelect={() => setSelected(s.id)} />
                  </div>
                ))}
              </div>
            )}
          </div>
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
            />
          )}
        </div>
      )}
    </div>
  );
}


