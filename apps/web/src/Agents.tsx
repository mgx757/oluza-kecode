import { useEffect, useRef, useState } from "react";
import { APPROVAL_MODE_LABEL, APPROVAL_MODES, ENGINES, type ClientCommand, type Engine, type EngineStatus, type EngineUsageDay, type ModelChoice, PROTECTED_SAFE_COMMANDS, type SessionInfo } from "@seework/shared";
import { hashFor } from "./nav";
import { folderName, projectDir } from "./sidebarModel";
import { agentDefaults, setAgentDefaults, type AgentDefaults } from "./agentDefaults";
import { AGENT_KIND_LABEL, AGENT_KIND_ONE, AGENT_REGISTRY, PLATFORM_LABEL, agentGroups, monogram, type AgentEntry } from "./agentRegistry";
import { ClaudeSection, type ClaudeAuthState, type KeyTestState } from "./Settings";
import { COST_SUBSCRIPTION, usd } from "./cost";
import { CopyButton, STATE_LABEL } from "./EngineUi";
import { EngineLogo } from "./engineLogos";
import { IconCopy, IconFolder, IconRetry } from "./icons";
import { ItemMenu, KebabButton, useItemMenu } from "./SessionMenu";
import { isBusy, lsGet, lsSet, sessionStatus } from "./sessionUi";
import { ToolBtn } from "./TasksList";
import type { EngineUsageState, EnginesInfo } from "./useServer";
import "./agents.css";

const SEL_KEY = "seework.agents.sel";
/** ترتيب الشريط (مسطّح، لـ ↑↓): المجموعات بالترتيب والمدعوم أولاً */
const GROUPS = agentGroups();
const ORDER = GROUPS.flatMap((g) => g.items);
const byId = (id: string) => AGENT_REGISTRY.find((a) => a.id === id);

// TEMP: agent placeholders — الأيقونة المحايدة والبطاقة لعناصر «قريباً» من agentRegistry
/** أيقونة الوكيل: شعار المحرّك للمدعوم، وحرفين محايدين لـ «قريباً» */
function AgentIcon({ a, size }: { a: AgentEntry; size: number }) {
  if (a.engine && a.status === "supported") return <EngineLogo engine={a.engine} size={size} />;
  return (
    <span className="agp-mono" style={{ width: size, height: size, fontSize: Math.round(size * 0.42) }} aria-hidden="true">
      {monogram(a.name)}
    </span>
  );
}

/** نقطة الحالة: جاهز / يحتاج خطوة / غير مثبّت */
export type Health = "ready" | "warning" | "missing" | "unknown";
export function health(st: EngineStatus | undefined): Health {
  if (!st) return "unknown";
  if (st.state === "ready") return "ready";
  if (st.state === "not-installed") return "missing";
  return "warning";
}
const HEALTH_LABEL: Record<Health, string> = { ready: "جاهز", warning: "يحتاج خطوة", missing: "غير مثبّت", unknown: "جاري الفحص" };
const engineLabel = (e: Engine) => ENGINES.find((x) => x.id === e)?.label ?? e;

/** شريط الوكلاء (240px): Claude وCodex بنقطة حالتهم وCursor «قريباً»، وتحتها ملخص «اليوم»؛ ↑↓ للتنقل */
function AgentsRail(props: { sel: string; onSel: (id: string) => void; statuses: EngineStatus[]; usage: EngineUsageState | null; checking: boolean; connected: boolean; onRecheck: () => void }) {
  const listRef = useRef<HTMLDivElement>(null);
  const today = (e: Engine) => {
    const d = props.usage?.engines[e]?.days;
    return d?.[d.length - 1];
  };
  const claudeToday = today("claude-code")?.costUsd;
  const onKey = (e: React.KeyboardEvent, i: number) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const n = ORDER.length;
    const to = e.key === "Home" ? 0 : e.key === "End" ? n - 1 : (i + (e.key === "ArrowDown" ? 1 : -1) + n) % n;
    props.onSel(ORDER[to]!.id);
    listRef.current?.querySelectorAll<HTMLElement>(".agp-rail-item")[to]?.focus();
  };
  return (
    <nav className="agp-rail" aria-label="الوكلاء">
      <div className="agp-rail-head">
        <h2 className="agp-rail-h">الوكلاء</h2>
        <ToolBtn label={props.checking ? "جارٍ الفحص…" : "تحقق من الكل"} disabled={props.checking || !props.connected} onClick={props.onRecheck}>
          <span className={props.checking ? "agp-spin" : ""}>
            <IconRetry size={15} />
          </span>
        </ToolBtn>
      </div>
      <div ref={listRef} className="agp-rail-groups">
        {GROUPS.map((g) => (
          <section key={g.kind} className="agp-rail-sec" aria-labelledby={`agp-k-${g.kind}`}>
            <h3 id={`agp-k-${g.kind}`} className="agp-rail-title">
              {AGENT_KIND_LABEL[g.kind]}
            </h3>
            <ul className="agp-rail-list" role="list">
              {g.items.map((a) => {
                const i = ORDER.indexOf(a);
                const soon = a.status === "soon";
                const st = a.engine ? props.statuses.find((x) => x.engine === a.engine) : undefined;
                const h = soon ? null : health(st);
                return (
                  <li key={a.id}>
                    <button
                      type="button"
                      className={`agp-rail-item ${soon ? "soon" : ""}`}
                      aria-current={props.sel === a.id ? "true" : undefined}
                      aria-disabled={soon || undefined}
                      tabIndex={props.sel === a.id ? 0 : -1}
                      title={soon ? `${a.name} — ${a.provider} · قريباً` : a.name}
                      onClick={() => props.onSel(a.id)}
                      onKeyDown={(ev) => onKey(ev, i)}
                    >
                      <AgentIcon a={a} size={18} />
                      <span className="agp-rail-name">{a.name}</span>
                      {soon ? (
                        <span className="agp-soon">قريباً</span>
                      ) : (
                        <span className={`agp-dot ${h}`} role="img" aria-label={st ? STATE_LABEL[st.state] : HEALTH_LABEL[h!]} title={st ? STATE_LABEL[st.state] : HEALTH_LABEL[h!]} />
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
      <section className="agp-today" aria-labelledby="agp-today-h">
        <h3 id="agp-today-h" className="agp-rail-title">
          اليوم
        </h3>
        <dl>
          <div>
            <dt>Claude</dt>
            <dd dir="ltr">{claudeToday !== undefined ? usd(claudeToday) : props.usage ? usd(0) : "—"}</dd>
          </div>
          <div>
            <dt>Codex</dt>
            <dd>ضمن اشتراكك</dd>
          </div>
        </dl>
      </section>
    </nav>
  );
}

/** رأس التفاصيل (56px): الأيقونة والاسم، وشارة الحالة، والإصدار؛ ↻ وقائمة ⋮ */
function AgentHead(props: { engine: Engine; st: EngineStatus | undefined; checking: boolean; connected: boolean; onRecheck: () => void; send: (c: ClientCommand) => boolean | void }) {
  const menu = useItemMenu();
  const { st } = props;
  const h = health(st);
  const copyPath = () => st?.path && void navigator.clipboard.writeText(st.path).catch(() => {});
  return (
    <header className="agp-head">
      <EngineLogo engine={props.engine} size={28} />
      <h1 className="agp-head-name">{engineLabel(props.engine)}</h1>
      <span className={`agp-pill ${h}`}>{st ? STATE_LABEL[st.state] : HEALTH_LABEL[h]}</span>
      {st?.version && (
        <span className="agp-version mono" dir="ltr">
          v{st.version.replace(/^v/i, "")}
        </span>
      )}
      <div className="tk-head-tools agp-head-tools" role="toolbar" aria-label={`أدوات ${engineLabel(props.engine)}`}>
        <ToolBtn label="إعادة الفحص" title="إعادة فحص المحرّكات" disabled={props.checking || !props.connected} onClick={props.onRecheck}>
          <span className={props.checking ? "agp-spin" : ""}>
            <IconRetry size={16} />
          </span>
        </ToolBtn>
        <span className="rv-kebab agp-kebab">
          <KebabButton menu={menu} label={`خيارات ${engineLabel(props.engine)}`} />
        </span>
        <ItemMenu
          menu={menu}
          label={`خيارات ${engineLabel(props.engine)}`}
          actions={
            st?.path
              ? [
                  { id: "folder", label: "فتح مجلد البرنامج", icon: <IconFolder size={15} />, onSelect: () => props.send({ type: "engine-open-folder", engine: props.engine }) },
                  { id: "copy", label: "نسخ المسار", icon: <IconCopy size={15} />, onSelect: copyPath },
                ]
              : [{ id: "none", label: "المسار غير معروف (أعد الفحص)", icon: <IconRetry size={15} />, onSelect: props.onRecheck }]
          }
        />
      </div>
    </header>
  );
}

/** أمر بخط ثابت مع زر نسخ */
function CmdChip({ cmd }: { cmd: string }) {
  return (
    <div className="agp-cmd">
      <code dir="ltr" className="mono">
        {cmd}
      </code>
      <CopyButton text={cmd} />
    </div>
  );
}

/** أ. الاتصال: طريقة الدخول والحساب، وإجراءاتها، ومسار البرنامج؛ وغير المثبّت: أمر التثبيت وإعادة الفحص */
function ConnectionCard(props: {
  engine: Engine;
  st: EngineStatus | undefined;
  claudeAuth: ClaudeAuthState;
  keyTest: KeyTestState;
  onClearKeyTest: () => void;
  connected: boolean;
  checking: boolean;
  onRecheck: () => void;
  send: (c: ClientCommand) => boolean;
}) {
  const { st } = props;
  const [switching, setSwitching] = useState(false);
  const [logoutHint, setLogoutHint] = useState(false);
  useEffect(() => {
    setSwitching(false);
    setLogoutHint(false);
  }, [props.engine]);
  const info = props.claudeAuth?.info;
  const claude = props.engine === "claude-code";
  const installed = st && st.state !== "not-installed";
  const method = claude ? (info?.mode === "apiKey" ? "مفتاح API" : "تسجيل دخول Claude Code") : st?.loginVia === "apiKey" ? "مفتاح API" : st?.loginVia === "account" ? "حساب ChatGPT" : "—";
  const account = claude && info?.mode === "apiKey" ? (info.keySaved ? `••••${info.keyHint ?? ""}` : "ما فيه مفتاح محفوظ") : (st?.account ?? (st?.state === "ready" ? "مسجّل" : "—"));
  const logout = () => {
    if (!info) return;
    if (info.mode === "apiKey") {
      if (window.confirm("تسجيل الخروج يحذف مفتاح API المحفوظ من مخزن كلمات المرور. متأكد؟")) props.send({ type: "delete-claude-key" });
    } else if (window.confirm("تسجيل الخروج من Claude Code يصير من طرفيته نفسها. نعرض لك الأمر؟")) setLogoutHint(true);
  };
  return (
    <section className="agp-card" aria-labelledby="agp-conn-h">
      <h2 id="agp-conn-h">الاتصال</h2>
      {!st ? (
        <p className="muted">{props.connected ? "جارٍ الفحص…" : "الخادم غير متصل."}</p>
      ) : !installed ? (
        <>
          <p>
            {engineLabel(props.engine)} غير مثبّت على هذا الجهاز{st.message ? `: ${st.message}` : "."} ثبّته من الطرفية ثم أعد الفحص.
          </p>
          {st.installCommand && <CmdChip cmd={st.installCommand} />}
          <div className="agp-actions">
            <button type="button" className="btn small" disabled={props.checking || !props.connected} onClick={props.onRecheck}>
              <IconRetry size={14} />
              إعادة الفحص
            </button>
          </div>
        </>
      ) : (
        <>
          <dl className="agp-kv">
            <div>
              <dt>طريقة الدخول</dt>
              <dd>{method}</dd>
            </div>
            <div>
              <dt>الحساب</dt>
              <dd dir="auto">
                <bdi>{account}</bdi>
              </dd>
            </div>
            <div>
              <dt>البرنامج</dt>
              <dd>
                <code dir="ltr" className="mono agp-path" title={st.path}>
                  {st.path ?? "—"}
                </code>
              </dd>
            </div>
          </dl>
          {st.state !== "ready" && st.message && (
            <p className="agp-note" role="status">
              {st.message}
            </p>
          )}
          {claude ? (
            <>
              <div className="agp-actions">
                <button type="button" className="btn small" aria-expanded={switching} disabled={!info} onClick={() => setSwitching((v) => !v)}>
                  تبديل حساب/مفتاح API
                </button>
                <button type="button" className="btn small danger" disabled={!info || !props.connected || (info.mode === "apiKey" && !info.keySaved)} onClick={logout}>
                  تسجيل خروج
                </button>
              </div>
              {logoutHint && (
                <div className="agp-hint">
                  <p className="small-text">شغّل Claude Code في الطرفية واكتب فيه الأمر التالي، ثم ارجع واضغط ↻:</p>
                  <CmdChip cmd="/logout" />
                </div>
              )}
              {switching && (
                <div className="agp-switch">
                  <ClaudeSection auth={props.claudeAuth} keyTest={props.keyTest} onClearKeyTest={props.onClearKeyTest} connected={props.connected} send={props.send} />
                </div>
              )}
            </>
          ) : (
            <div className="agp-hint">
              <p className="small-text">{st.state === "ready" ? "لتبديل الحساب، سجّل الدخول من الطرفية بالأمر:" : "سجّل الدخول من الطرفية ثم أعد الفحص:"}</p>
              <CmdChip cmd={st.loginCommand ?? "codex login"} />
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** ب. الافتراضيات: النموذج (من قائمة المحرّك) والوضع للجلسات والمهام الجديدة */
function DefaultsCard(props: { engine: Engine; models: ModelChoice[] }) {
  const [d, setD] = useState<AgentDefaults>(() => agentDefaults(props.engine));
  useEffect(() => setD(agentDefaults(props.engine)), [props.engine]);
  const save = (next: AgentDefaults) => {
    setD(next);
    setAgentDefaults(props.engine, next);
  };
  const hasModels = !!ENGINES.find((x) => x.id === props.engine)?.models;
  const mode = d.mode ?? null;
  return (
    <section className="agp-card" aria-labelledby="agp-def-h">
      <h2 id="agp-def-h">الافتراضيات</h2>
      <p className="muted small-text">للجلسات والمهام الجديدة بهذا المحرّك؛ تقدر تغيّرها لكل جلسة أو مهمة.</p>
      <div className="agp-defaults">
        <label className="field">
          <span className="field-label">النموذج الافتراضي</span>
          {hasModels ? (
            <select className="input" value={d.model ?? ""} onChange={(e) => save({ ...d, ...(e.target.value ? { model: e.target.value } : { model: undefined }) })}>
              <option value="">آخر نموذج اخترته</option>
              {props.models.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          ) : (
            <span className="muted small-text">{engineLabel(props.engine)} يستخدم نموذج إعداده نفسه (—)</span>
          )}
        </label>
        <div className="field">
          <span className="field-label" id="agp-mode-l">
            الوضع الافتراضي
          </span>
          <div className="seg" role="radiogroup" aria-labelledby="agp-mode-l">
            {APPROVAL_MODES.map((m) => (
              <button key={m} type="button" role="radio" aria-checked={mode === m} className={`seg-btn ${mode === m ? "on" : ""}`} onClick={() => save({ ...d, mode: m })}>
                {APPROVAL_MODE_LABEL[m]}
              </button>
            ))}
          </div>
          <span className="muted small-text">{mode ? `الجلسات والمهام الجديدة تبدأ «${APPROVAL_MODE_LABEL[mode]}».` : "ما حدّدت: الجلسة تبدأ «يدوي» والمهمة «محمي»."}</span>
        </div>
      </div>
    </section>
  );
}

const tokensFmt = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(Math.round(n)));
const dayLabel = (ms: number) => new Date(ms).toLocaleDateString("ar", { weekday: "short", day: "numeric", month: "numeric" });

/** ج. الاستخدام: 7/30 يوم، أعمدة يومية (تكلفة Claude أو توكنز Codex)، والمجاميع، وأعلى 3 مشاريع؛ وجدول بديل */
function UsageCard(props: { engine: Engine; usage: EngineUsageState | null; connected: boolean; send: (c: ClientCommand) => boolean }) {
  const days = props.usage?.days === 30 ? 30 : 7;
  const setDays = (d: 7 | 30) => props.connected && props.send({ type: "engine-usage-get", days: d });
  const u = props.usage?.engines[props.engine];
  const cost = !!ENGINES.find((x) => x.id === props.engine)?.reportsCost;
  const value = (d: EngineUsageDay) => (cost ? (d.costUsd ?? 0) : d.input + d.output);
  const fmt = (v: number) => (cost ? usd(v) : tokensFmt(v));
  const max = Math.max(0, ...(u?.days ?? []).map(value));
  const label = cost ? "التكلفة اليومية" : "التوكنز اليومية";
  return (
    <section className="agp-card" aria-labelledby="agp-use-h">
      <div className="agp-card-head">
        <h2 id="agp-use-h">الاستخدام</h2>
        <div className="seg" role="radiogroup" aria-label="الفترة">
          {([7, 30] as const).map((d) => (
            <button key={d} type="button" role="radio" aria-checked={days === d} className={`seg-btn ${days === d ? "on" : ""}`} disabled={!props.connected} onClick={() => setDays(d)}>
              {d} يوم
            </button>
          ))}
        </div>
      </div>
      {!props.usage ? (
        <p className="muted">{props.connected ? "جارٍ التحميل…" : "—"}</p>
      ) : (
        <>
          <dl className="agp-totals">
            <div>
              <dt>التكلفة</dt>
              <dd dir="ltr">{cost ? usd(u?.totals.costUsd ?? 0) : COST_SUBSCRIPTION}</dd>
            </div>
            <div>
              <dt>توكنز داخل</dt>
              <dd dir="ltr">{u ? tokensFmt(u.totals.input) : "—"}</dd>
            </div>
            <div>
              <dt>توكنز خارج</dt>
              <dd dir="ltr">{u ? tokensFmt(u.totals.output) : "—"}</dd>
            </div>
            <div>
              <dt>الجلسات</dt>
              <dd dir="ltr">{u ? u.totals.sessions : "—"}</dd>
            </div>
          </dl>
          {u && max > 0 ? (
            <figure className="agp-chart">
              <figcaption className="agp-chart-cap">
                {label} · آخر {days} يوم · الأعلى <bdi dir="ltr">{fmt(max)}</bdi>
              </figcaption>
              <div className={`agp-bars ${days === 30 ? "dense" : ""}`} role="img" aria-label={`${label} لآخر ${days} يوم؛ الأعلى ${fmt(max)}، والجدول تحت`}>
                {u.days.map((d) => {
                  const v = value(d);
                  return (
                    <div key={d.day} className="agp-bar-slot" data-tip={`${dayLabel(d.day)}: ${fmt(v)}`}>
                      <span className="agp-bar" style={{ blockSize: `${max ? (v / max) * 100 : 0}%` }} />
                    </div>
                  );
                })}
              </div>
              <div className="agp-axis" aria-hidden="true">
                <span>{dayLabel(u.days[0]!.day)}</span>
                <span>اليوم</span>
              </div>
            </figure>
          ) : (
            <p className="muted small-text">ما فيه استخدام لـ {engineLabel(props.engine)} في آخر {days} يوم.</p>
          )}
          {u && u.projects.length > 0 && (
            <div className="agp-projects">
              <h3>أعلى المشاريع</h3>
              <ul role="list">
                {u.projects.map((p) => (
                  <li key={p.name}>
                    <bdi dir="ltr" className="agp-proj-name">
                      {p.name}
                    </bdi>
                    <span className="agp-share" aria-hidden="true">
                      <span style={{ inlineSize: `${Math.round(p.share * 100)}%` }} />
                    </span>
                    <span className="agp-share-num" dir="ltr">
                      {Math.round(p.share * 100)}%
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {u && (
            <details className="agp-table">
              <summary>عرض كجدول</summary>
              <table>
                <thead>
                  <tr>
                    <th scope="col">اليوم</th>
                    <th scope="col">التكلفة</th>
                    <th scope="col">داخل</th>
                    <th scope="col">خارج</th>
                  </tr>
                </thead>
                <tbody>
                  {u.days.map((d) => (
                    <tr key={d.day}>
                      <th scope="row">{dayLabel(d.day)}</th>
                      <td dir="ltr">{cost ? usd(d.costUsd ?? 0) : "—"}</td>
                      <td dir="ltr">{tokensFmt(d.input)}</td>
                      <td dir="ltr">{tokensFmt(d.output)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          )}
        </>
      )}
    </section>
  );
}

/** د. الجلسات النشطة لهذا المحرّك: الشغّالة والمنتظرة، بحالتها ومشروعها و«فتح» */
function ActiveSessions(props: { engine: Engine; sessions: SessionInfo[]; lost: Record<string, true>; titleOf: (s: SessionInfo) => string; onOpen: (id: string) => void }) {
  const list = props.sessions.filter((s) => s.engine === props.engine && isBusy(s.status) && !props.lost[s.id]).sort((a, b) => b.lastActivity - a.lastActivity);
  return (
    <section className="agp-card" aria-labelledby="agp-active-h">
      <div className="agp-card-head">
        <h2 id="agp-active-h">الجلسات النشطة</h2>
        <span className="tk-count">{list.length}</span>
      </div>
      {list.length ? (
        <ul className="agp-sessions" role="list">
          {list.map((s) => {
            const st = sessionStatus(s, false);
            return (
              <li key={s.id}>
                <span className={`agp-sdot ${st.kind}`} aria-hidden="true" />
                <span className="agp-stitle" dir="auto">
                  {props.titleOf(s)}
                </span>
                <span className="agp-sstate">{st.label}</span>
                <bdi dir="ltr" className="ch-chip mono">
                  {folderName(projectDir(s))}
                </bdi>
                <button type="button" className="btn small" onClick={() => props.onOpen(s.id)}>
                  فتح
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="muted small-text">ما فيه جلسات {engineLabel(props.engine)} تعمل أو تنتظرك الحين.</p>
      )}
    </section>
  );
}

/** هـ. سياسة «محمي» كما هي في protectedVerdict (للقراءة) */
function ProtectedPolicy() {
  const yes = [
    "قراءة الملفات والبحث داخل نسخة الجلسة (أوامر القراءة فقط)",
    "تعديل الملفات داخل نسخة الجلسة (worktree)، ما عدا مجلد .git",
    <>
      أوامر git والمجلدات المعروفة:{" "}
      {PROTECTED_SAFE_COMMANDS.map((c, i) => (
        <span key={c}>
          {i > 0 && "، "}
          <code dir="ltr" className="mono">
            {c}
          </code>
        </span>
      ))}
    </>,
  ];
  const no = [
    "تثبيت الحزم أو التنزيل من الشبكة (npm i، pip install، npx، curl…)",
    "أي طلب خطر (أحمر): حذف ملفات، أوامر مدمّرة، أو تعديل داخل .git",
    "أي شي خارج مجلد المشروع (أصفر)",
    "الأوامر اللي ما يعرف المصنّف يحكم عليها (تنفيذ داخل أمر، تحويل للملفات، أسئلة الوكيل)",
    "أوامر الاختبار والبناء وnpm run وgit commit: تشغّل سكربتات أو hooks ممكن الوكيل عدّلها",
  ];
  return (
    <section className="agp-card" aria-labelledby="agp-policy-h">
      <h2 id="agp-policy-h">وش يوافق عليه «محمي» تلقائياً؟</h2>
      <p className="muted small-text">في الوضع «محمي» SeeWork يوافق بنفسه على الآمن داخل نسخة الجلسة بس؛ الباقي ينتظرك دائماً. للقراءة فقط.</p>
      <div className="agp-policy">
        <ul role="list" aria-label="يوافق تلقائياً">
          {yes.map((t, i) => (
            <li key={i} className="ok">
              <span className="agp-mark" aria-hidden="true">
                ✓
              </span>
              <span className="sr-only">يوافق: </span>
              <span>{t}</span>
            </li>
          ))}
        </ul>
        <ul role="list" aria-label="ينتظرك دائماً">
          {no.map((t) => (
            <li key={t} className="no">
              <span className="agp-mark" aria-hidden="true">
                ✗
              </span>
              <span className="sr-only">ينتظرك: </span>
              <span>{t}</span>
            </li>
          ))}
        </ul>
      </div>
      <a className="link-btn agp-log" href={hashFor({ page: "activity", filter: { type: "auto-approved" } })}>
        سجل الموافقات التلقائية
      </a>
    </section>
  );
}

export interface AgentsPageProps {
  engines: EnginesInfo | null;
  checking: boolean;
  connected: boolean;
  onRecheck: () => void;
  send: (c: ClientCommand) => boolean;
  usage: EngineUsageState | null;
  claudeAuth: ClaudeAuthState;
  keyTest: KeyTestState;
  onClearKeyTest: () => void;
  modelsByEngine: Record<Engine, ModelChoice[]>;
  sessions: SessionInfo[];
  lost: Record<string, true>;
  titleOf: (s: SessionInfo) => string;
  onOpenSession: (id: string) => void;
}

/** الوكلاء: شريط (240px) · تفاصيل الوكيل المختار (حد 920px، أقسام تتمرّر) */
export function AgentsPage(props: AgentsPageProps) {
  const [selId, setSelState] = useState<string>(() => (byId(lsGet(SEL_KEY) ?? "") ? lsGet(SEL_KEY)! : "claude-code"));
  const setSel = (id: string) => {
    setSelState(id);
    lsSet(SEL_KEY, id);
  };
  const agent = byId(selId) ?? AGENT_REGISTRY[0]!;
  const sel: Engine = agent.engine ?? "claude-code";
  const { send, connected } = props;
  useEffect(() => {
    if (connected) send({ type: "engine-usage-get", days: 7 });
  }, [connected, send]);
  const statuses = props.engines?.statuses ?? [];
  const st = statuses.find((x) => x.engine === sel);
  const soon = agent.status === "soon";

  return (
    <div className="agp-page">
      <AgentsRail sel={agent.id} onSel={setSel} statuses={statuses} usage={props.usage} checking={props.checking} connected={connected} onRecheck={props.onRecheck} />
      <section className="agp-main" aria-label={agent.name}>
        <div className="agp-col">
          {!connected && (
            <div className="banner tone-danger" role="alert">
              <div>
                <strong>الخادم غير متصل.</strong> شغّله بالأمر <code dir="ltr">pnpm dev</code> من مجلد المشروع ثم أعد الفحص.
              </div>
            </div>
          )}
          {soon ? (
            <div className="agp-card agp-soon-card" role="status">
              <AgentIcon a={agent} size={40} />
              <h2>{agent.name}</h2>
              <dl className="agp-soon-kv">
                <div>
                  <dt>المزوّد</dt>
                  <dd>{agent.provider}</dd>
                </div>
                <div>
                  <dt>النوع</dt>
                  <dd>{AGENT_KIND_ONE[agent.kind]}</dd>
                </div>
                <div>
                  <dt>الأنظمة</dt>
                  <dd>{agent.platforms.map((p) => PLATFORM_LABEL[p]).join("، ")}</dd>
                </div>
              </dl>
              {agent.note && <p className="agp-note">{agent.note}</p>}
              <span className="agp-soon big">قريباً</span>
              <p className="muted small-text">ما يشتغل في SeeWork بعد. لين ذاك الوقت، استخدم Claude أو Codex.</p>
            </div>
          ) : (
            <>
              <AgentHead engine={sel} st={st} checking={props.checking} connected={connected} onRecheck={props.onRecheck} send={send} />
              <div className="agp-sections">
                <ConnectionCard engine={sel} st={st} claudeAuth={props.claudeAuth} keyTest={props.keyTest} onClearKeyTest={props.onClearKeyTest} connected={connected} checking={props.checking} onRecheck={props.onRecheck} send={send} />
                <DefaultsCard engine={sel} models={props.modelsByEngine[sel]} />
                <UsageCard engine={sel} usage={props.usage} connected={connected} send={send} />
                <ActiveSessions engine={sel} sessions={props.sessions} lost={props.lost} titleOf={props.titleOf} onOpen={props.onOpenSession} />
                <ProtectedPolicy />
              </div>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
