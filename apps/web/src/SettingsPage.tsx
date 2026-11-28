import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  PROTECTED_SAFE_COMMANDS,
  SETTINGS,
  SETTING_BY_KEY,
  SETTING_SECTIONS,
  checkSetting,
  isValidTimeZone,
  type ClientCommand,
  type GithubRemoteState,
  type SettingDef,
  type SettingSection,
  type SettingValue,
  type SettingsExport,
} from "@seework/shared";
import { playTone } from "./alerts";
import { SEEWORK_VERSION } from "./brand";
import { IconDownload, IconFolder, IconRetry, IconSearch } from "./icons";
import { Modal } from "./Modal";
import { hashFor, type Route } from "./nav";
import { notificationsSupported } from "./alerts";
import { SCHEDULE_TIME_ZONES } from "./scheduleModel";
import { AboutCard } from "./Settings";
import type { SettingsState } from "./useServer";
import "./settings.css";

type Send = (c: ClientCommand) => boolean;

/** أقسام بمحتوى مخصّص (بدون إعدادات في المخطط أو فوقها) */
const CUSTOM_SECTIONS = new Set<SettingSection>(["shortcuts", "about"]);
const MOD = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? "⌘" : "Ctrl";
const SECTION_DESC: Record<SettingSection, string> = {
  general: "ملفك الشخصي وصفحة البداية.",
  appearance: "الوضع والزجاج والكثافة والخط والحركة.",
  agents: "المحرّك الافتراضي والتزامن وشريط الأوامر. افتراضيات كل محرّك في «الوكلاء».",
  security: "الأوضاع الافتراضية والقواعد الثابتة اللي ما تتغيّر.",
  projects: "مجلد المشاريع وسلوك الدمج.",
  github: "الاتصال والملّاك والمستودعات المخفية والنسخ المُدارة.",
  brain: "سقف ما ينحقن من القواعد والوثائق في كل جلسة.",
  tasks: "المنطقة الزمنية للجداول.",
  notifications: "الصوت وإشعارات سطح المكتب وأنواع التنبيهات وساعات الهدوء.",
  editor: "المحرر والطرفية.",
  data: "مجلد البيانات والسجل والإعدادات.",
  shortcuts: "كل اختصارات لوحة المفاتيح.",
  about: "اختصارات سريعة، والإصدار والتحديث والسجلات والتشخيص.",
};

/** الاختصارات الحقيقية في التطبيق (للقراءة) */
const SHORTCUTS: { page: string; items: [string, string][] }[] = [
  { page: "عام", items: [["Ctrl+K", "البحث السريع"], ["Ctrl+J", "شريط الأوامر"], ["Ctrl+`", "الطرفية"]] },
  { page: "مساحة العمل", items: [["Ctrl+Shift+N", "محادثة جديدة"], ["Y / N", "موافقة / رفض على البطاقة المحددة"], ["Ctrl+[ / Ctrl+]", "الجلسة السابقة / التالية"], ["Ctrl+S", "حفظ الملف"], ["Ctrl+Shift+C / V", "نسخ ولصق في الطرفية"]] },
  { page: "المهام", items: [["↑ ↓ / Home / End", "التنقل بين المهام"], ["Enter", "فتح التفاصيل"], ["N", "أضف مهمة"], ["Esc", "قفل التفاصيل"]] },
  { page: "المراجعة", items: [["J / K", "الملف التالي / السابق"], ["V", "شوهد"]] },
  { page: "عقل المشروع", items: [["↑ ↓", "التنقل بين الوثائق"], ["Enter", "فتح الوثيقة"], ["Alt+↑ / Alt+↓", "تحريك الوثيقة (ترتيب الحقن)"], ["Ctrl+S", "حفظ"]] },
  { page: "المهارات", items: [["/", "البحث"], ["↑ ↓ ← →", "التنقل"], ["Enter", "فتح التفاصيل"], ["Esc", "قفل التفاصيل"]] },
  { page: "النشاط", items: [["↑ ↓", "التنقل بين الأحداث"], ["Enter", "فتح التفاصيل"], ["Esc", "قفلها"]] },
  { page: "الوكلاء", items: [["↑ ↓", "التنقل بين الوكلاء"]] },
];

const norm = (s: string) => s.toLowerCase();
/** يبرز أول تطابق في النص */
function Hl({ text, q }: { text: string; q: string }) {
  const i = q ? norm(text).indexOf(norm(q)) : -1;
  if (i < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, i)}
      <mark>{text.slice(i, i + q.length)}</mark>
      {text.slice(i + q.length)}
    </>
  );
}

/** مفتاح تشغيل/إيقاف */
function Switch(props: { on: boolean; label: string; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={props.on} aria-label={props.label} className={`set-switch ${props.on ? "on" : ""}`} disabled={props.disabled} onClick={() => props.onChange(!props.on)}>
      <span aria-hidden="true" />
    </button>
  );
}

/** نص يُحفظ عند Enter أو مغادرة الحقل، ويتحقق قبل الإرسال */
function TextControl(props: { d: Extract<SettingDef, { type: "string" }>; value: string; onSave: (v: string) => void; validate?: (v: string) => string | null; list?: string }) {
  const [v, setV] = useState(props.value);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => setV(props.value), [props.value]);
  const commit = () => {
    if (v.trim() === props.value) return setErr(null);
    const c = checkSetting(props.d.key, v);
    const extra = c.ok ? (props.validate?.(c.value as string) ?? null) : c.error;
    setErr(extra);
    if (!extra && c.ok) props.onSave(c.value as string);
  };
  return (
    <div className="set-text">
      <input
        className="input"
        value={v}
        dir={props.d.ltr ? "ltr" : "auto"}
        placeholder={props.d.placeholder}
        maxLength={props.d.max}
        list={props.list}
        aria-label={props.d.label}
        aria-invalid={!!err}
        onChange={(e) => setV(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          if (e.key === "Escape") {
            setV(props.value);
            setErr(null);
          }
        }}
      />
      {err && (
        <span className="set-err" role="alert">
          {err}
        </span>
      )}
    </div>
  );
}

/** عنصر التحكم حسب النوع */
function Control(props: { d: SettingDef; value: SettingValue; set: (v: SettingValue) => void; disabled?: boolean; shells?: string[] }) {
  const { d, value, set } = props;
  switch (d.type) {
    case "bool":
      return <Switch on={value === true} label={d.label} disabled={props.disabled} onChange={set} />;
    case "enum": {
      const options = d.key === "terminal.shell" ? [...d.options, ...(props.shells ?? []).map((s) => ({ value: s, label: s }))] : d.options;
      if (options.length <= 4)
        return (
          <div className="seg set-seg" role="radiogroup" aria-label={d.label}>
            {options.map((o) => (
              <button key={o.value} type="button" role="radio" aria-checked={value === o.value} className={`seg-btn ${value === o.value ? "on" : ""}`} disabled={props.disabled} onClick={() => set(o.value)}>
                {o.label}
              </button>
            ))}
          </div>
        );
      return (
        <select className="input set-select" value={String(value)} aria-label={d.label} disabled={props.disabled} onChange={(e) => set(e.target.value)}>
          {options.map((o) => (
            <option key={o.value} value={o.value} dir={d.key === "terminal.shell" ? "ltr" : undefined}>
              {o.label}
            </option>
          ))}
        </select>
      );
    }
    case "int": {
      const slider = d.max - d.min <= 100 && d.key !== "activity.keepDays" && d.key !== "github.cleanupDays";
      return slider ? (
        <div className="set-range">
          <input type="range" min={d.min} max={d.max} step={d.step ?? 1} value={Number(value)} aria-label={d.label} aria-valuetext={`${value}${d.unit ?? ""}`} disabled={props.disabled} onChange={(e) => set(Number(e.target.value))} />
          <output dir="ltr">
            {String(value)}
            {d.unit ?? ""}
          </output>
        </div>
      ) : (
        <NumberControl d={d} value={Number(value)} set={set} disabled={props.disabled} />
      );
    }
    case "time":
      return <input type="time" className="input set-time" value={String(value)} aria-label={d.label} disabled={props.disabled} onChange={(e) => e.target.value && set(e.target.value)} dir="ltr" />;
    case "string":
      return (
        <TextControl
          d={d}
          value={String(value)}
          onSave={set}
          validate={d.key === "tasks.timeZone" ? (v) => (isValidTimeZone(v) ? null : "منطقة زمنية غير معروفة (مثل Asia/Riyadh).") : d.key === "projects.dir" ? (v) => (!v || /^([A-Za-z]:[\\/]|\/|\\\\)/.test(v) ? null : "اكتب مساراً كاملاً.") : undefined}
          list={d.key === "tasks.timeZone" ? "set-zones" : undefined}
        />
      );
  }
}

function NumberControl(props: { d: Extract<SettingDef, { type: "int" }>; value: number; set: (v: number) => void; disabled?: boolean }) {
  const [v, setV] = useState(String(props.value));
  useEffect(() => setV(String(props.value)), [props.value]);
  const n = Number(v);
  const ok = Number.isInteger(n) && n >= props.d.min && n <= props.d.max;
  const commit = () => ok && n !== props.value && props.set(n);
  return (
    <div className="set-num">
      <input type="number" className="input" min={props.d.min} max={props.d.max} value={v} aria-label={props.d.label} aria-invalid={!ok} disabled={props.disabled} dir="ltr" onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} />
      {props.d.unit && <span className="muted">{props.d.unit}</span>}
    </div>
  );
}

/** صف إعداد: العنوان والوصف في البداية، والتحكم في النهاية، ونقطة «مُعدَّل» و↺ */
function Row(props: { d: SettingDef; value: SettingValue; set: (k: string, v: SettingValue) => void; reset: (k: string) => void; disabled?: boolean; shells?: string[]; q?: string; extra?: React.ReactNode; error?: string }) {
  const { d } = props;
  const modified = props.value !== d.default;
  return (
    <div className="set-row" id={`set-row-${d.key}`}>
      <div className="set-row-text">
        <div className="set-row-label">
          <span id={`set-l-${d.key}`}>
            <Hl text={d.label} q={props.q ?? ""} />
          </span>
          {modified && <span className="set-dot" role="img" aria-label="مُعدَّل" title="مُعدَّل عن الافتراضي" />}
        </div>
        {d.description && (
          <p className="set-row-desc">
            <Hl text={d.description} q={props.q ?? ""} />
          </p>
        )}
        {props.extra}
        {props.error && (
          <p className="set-err" role="alert">
            {props.error}
          </p>
        )}
      </div>
      <div className="set-row-ctl">
        {modified && (
          <button type="button" className="icon-btn small set-reset" title={`الافتراضي: ${defaultLabel(d)}`} aria-label={`إرجاع «${d.label}» للافتراضي`} onClick={() => props.reset(d.key)}>
            ↺
          </button>
        )}
        <Control d={d} value={props.value} set={(v) => props.set(d.key, v)} disabled={props.disabled} shells={props.shells} />
      </div>
    </div>
  );
}

const defaultLabel = (d: SettingDef) => (d.type === "bool" ? (d.default ? "تشغيل" : "إيقاف") : d.type === "enum" ? (d.options.find((o) => o.value === d.default)?.label ?? d.default) : String(d.default) || "فاضي");

/** تصدير الإعدادات واستيرادها (بمعاينة الفروقات قبل التطبيق) */
function ImportExport(props: { values: Record<string, SettingValue>; send: Send; connected: boolean }) {
  const [preview, setPreview] = useState<{ changes: [string, SettingValue, SettingValue][]; errors: string[] } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const exportJson = () => {
    const data: SettingsExport = { kind: "seework-settings", v: 1, exportedAt: new Date().toISOString(), values: props.values };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `seework-settings-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const onFile = async (f: File) => {
    const errors: string[] = [];
    const changes: [string, SettingValue, SettingValue][] = [];
    try {
      const raw = JSON.parse(await f.text()) as Partial<SettingsExport>;
      if ((raw.kind !== "seework-settings" && raw.kind !== "kecode-settings") || !raw.values || typeof raw.values !== "object") throw new Error("الملف مو ملف إعدادات SeeWork.");
      for (const [k, v] of Object.entries(raw.values)) {
        if (!SETTING_BY_KEY[k]) continue;
        const c = checkSetting(k, v, k === "terminal.shell" ? [String(v)] : undefined);
        if (!c.ok) errors.push(c.error);
        else if (c.value !== props.values[k]) changes.push([k, props.values[k] ?? SETTING_BY_KEY[k]!.default, c.value]);
      }
    } catch (err) {
      errors.push((err as Error).message || "تعذّرت قراءة الملف.");
    }
    setPreview({ changes, errors });
  };
  return (
    <>
      <div className="set-actions">
        <button type="button" className="btn small" onClick={exportJson}>
          <IconDownload size={14} />
          تصدير الإعدادات
        </button>
        <button type="button" className="btn small" disabled={!props.connected} onClick={() => fileRef.current?.click()}>
          استيراد…
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void onFile(f);
          }}
        />
      </div>
      {preview && (
        <Modal title="استيراد الإعدادات" onClose={() => setPreview(null)} className="set-import-dialog">
          <div className="modal-body">
            {preview.errors.length > 0 && (
              <ul className="set-import-errors" role="alert">
                {preview.errors.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            )}
            {preview.changes.length ? (
              <table className="set-diff">
                <thead>
                  <tr>
                    <th scope="col">الإعداد</th>
                    <th scope="col">الحالي</th>
                    <th scope="col">الجديد</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.changes.map(([k, a, b]) => (
                    <tr key={k}>
                      <th scope="row">{SETTING_BY_KEY[k]!.label}</th>
                      <td dir="auto">{String(a)}</td>
                      <td dir="auto">
                        <strong>{String(b)}</strong>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="muted">ما فيه تغييرات: الملف يطابق إعداداتك{preview.errors.length ? " (بعد استبعاد القيم المرفوضة)" : ""}.</p>
            )}
          </div>
          <div className="modal-foot">
            <div className="modal-actions">
              <button type="button" className="btn" onClick={() => setPreview(null)}>
                إلغاء
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={!preview.changes.length || preview.errors.length > 0 || !props.connected}
                title={preview.errors.length ? "صحّح الملف أولاً" : undefined}
                onClick={() => {
                  props.send({ type: "settings-import", values: Object.fromEntries(preview.changes.map(([k, , b]) => [k, b])) });
                  setPreview(null);
                }}
              >
                تطبيق {preview.changes.length} تغيير
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}

/** الإعدادات: شريط الأقسام (بحث فوق) · المحتوى (حد 760px) */
export function SettingsPage(props: {
  section?: SettingSection;
  onSection: (s: SettingSection) => void;
  settings: SettingsState | null;
  connected: boolean;
  send: Send;
  github: GithubRemoteState | null;
  githubStatus: { state: string; login?: string; error?: string } | null;
  diagnostics: { content: string; at: number } | null;
  onRerunOnboarding: () => void;
  onNavigate: (r: Route) => void;
}) {
  const section: SettingSection = props.section ?? "general";
  const values = props.settings?.values ?? {};
  const v = (k: string) => (values[k] ?? SETTING_BY_KEY[k]?.default) as SettingValue;
  const [q, setQ] = useState("");
  const [toast, setToast] = useState(false);
  const [lastSet, setLastSet] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const { send, connected } = props;
  const set = (key: string, value: SettingValue) => {
    setLastSet(key);
    send({ type: "settings-set", key, value });
  };
  const reset = (key: string) => {
    setLastSet(key);
    send({ type: "settings-reset", key });
  };
  // «تم الحفظ»: لما يرجع البث بتغيير بعد ما طلبناه
  const at = props.settings?.at;
  useEffect(() => {
    if (!lastSet || !props.settings || props.settings.error || !props.settings.savedKeys.length) return;
    setToast(true);
    setLastSet(null);
    const t = setTimeout(() => setToast(false), 1600);
    return () => clearTimeout(t);
  }, [at]); // eslint-disable-line react-hooks/exhaustive-deps
  const error = props.settings?.error;

  const modifiedIn = useMemo(() => {
    const m = new Set<SettingSection>();
    for (const d of SETTINGS) if (values[d.key] !== undefined && values[d.key] !== d.default) m.add(d.section);
    return m;
  }, [values]);

  const results = useMemo(() => {
    const t = norm(q.trim());
    if (!t) return null;
    const hits = SETTINGS.filter((d) => [d.label, d.description ?? "", ...(d.keywords ?? []), SETTING_SECTIONS.find((s) => s.id === d.section)!.label].some((x) => norm(x).includes(t)));
    return SETTING_SECTIONS.map((s) => ({ s, hits: hits.filter((d) => d.section === s.id) })).filter((g) => g.hits.length);
  }, [q]);
  const jump = (key: string) => {
    const d = SETTING_BY_KEY[key];
    if (!d) return;
    setQ("");
    props.onSection(d.section);
    requestAnimationFrame(() => {
      const el = document.getElementById(`set-row-${key}`);
      el?.scrollIntoView({ block: "center" });
      el?.querySelector<HTMLElement>("button, input, select")?.focus();
      el?.classList.add("flash");
      setTimeout(() => el?.classList.remove("flash"), 1200);
    });
  };

  const rowsOf = (s: SettingSection, filter?: (d: SettingDef) => boolean) =>
    SETTINGS.filter((d) => d.section === s && (!filter || filter(d))).map((d) => <Row key={d.key} d={d} value={v(d.key)} set={set} reset={reset} disabled={!connected || rowDisabled(d.key, v)} shells={props.settings?.shells} error={error && props.settings?.key === d.key ? error : undefined} extra={rowExtra(d.key)} />);

  // تفاصيل بعض الصفوف (تجربة الصوت، إذن الإشعارات…)
  const [perm, setPerm] = useState(() => (notificationsSupported() ? Notification.permission : "unsupported"));
  function rowExtra(key: string): React.ReactNode {
    if (key === "notify.volume")
      return (
        <button type="button" className="link-btn set-inline" disabled={!v("notify.sound")} onClick={() => playTone("request", Number(v("notify.volume")) / 100)}>
          تجربة الصوت
        </button>
      );
    if (key === "notify.desktop")
      return (
        <p className="set-row-desc">
          إذن المتصفح: <strong>{perm === "granted" ? "مسموح" : perm === "denied" ? "ممنوع (غيّره من إعدادات الموقع في المتصفح)" : perm === "unsupported" ? "غير مدعوم" : "ما طُلب بعد"}</strong>
          {perm === "default" && (
            <>
              {" "}
              <button type="button" className="link-btn set-inline" onClick={() => void Notification.requestPermission().then(setPerm)}>
                طلب الإذن
              </button>
            </>
          )}
        </p>
      );
    if (key === "appearance.glass" && globalThis.matchMedia?.("(prefers-reduced-transparency: reduce)").matches) return <p className="set-row-desc">نظامك يطلب تقليل الشفافية، فالأسطح تبقى صلبة.</p>;
    return null;
  }
  const setDesktop = (key: string, value: SettingValue) => {
    // تشغيل الإشعارات يطلب الإذن أول
    if (key === "notify.desktop" && value === true && perm !== "granted") {
      if (perm === "unsupported" || perm === "denied") return;
      void Notification.requestPermission().then((p) => {
        setPerm(p);
        if (p === "granted") set(key, true);
      });
      return;
    }
    set(key, value);
  };

  const card = (title: string | null, children: React.ReactNode, danger = false) => (
    <section className={`set-card ${danger ? "danger" : ""}`}>
      {title && <h2 className="set-card-h">{title}</h2>}
      {children}
    </section>
  );

  const content = (() => {
    switch (section) {
      case "general":
        return (
          <>
            {card(null, rowsOf("general"))}
            {card(
              "الإعداد الأول",
              <div className="set-row">
                <div className="set-row-text">
                  <p className="set-row-desc">افتح خطوات الترحيب والربط والجاهزية من جديد (ما يمسح شي).</p>
                </div>
                <div className="set-row-ctl">
                  <button type="button" className="btn small" onClick={props.onRerunOnboarding}>
                    إعادة الإعداد
                  </button>
                </div>
              </div>,
            )}
          </>
        );
      case "agents":
        return (
          <>
            {card(null, rowsOf("agents"))}
            <p className="set-link">
              نموذج كل محرّك ووضعه الافتراضي واتصال Claude:{" "}
              <a className="link-btn" href={hashFor({ page: "agents" })}>
                فتح «الوكلاء»
              </a>
            </p>
          </>
        );
      case "security":
        return (
          <>
            {card(null, rowsOf("security"))}
            {card(
              "قواعد ثابتة",
              <ul className="set-rules">
                <li>✓ في «محمي» يُوافق تلقائياً على القراءة، والتعديل داخل نسخة الجلسة (عدا .git)، وأوامر معروفة فقط: {PROTECTED_SAFE_COMMANDS.join("، ")}.</li>
                <li>✗ ما فيه كتابة تلقائية خارج مجلد المشروع: تنتظرك دائماً.</li>
                <li>✗ تثبيت الحزم والتنزيل من الشبكة والطلبات الخطرة (أحمر) تسألك دائماً، حتى في «محمي».</li>
                <li>✗ اختصار الموافقة (Y) ما يشتغل على البطاقات الحمراء: لازم تضغط الزر بنفسك.</li>
                <li>✗ ما فيه دمج ولا PR بدون مراجعة: اعتماد الـ diff الحالي ونجاح الفحوص الإلزامية والتحقق من الفرع الهدف — والخادم يعيد التحقق.</li>
              </ul>,
            )}
          </>
        );
      case "github":
        return (
          <>
            {card(
              "الاتصال",
              <div className="set-row">
                <div className="set-row-text">
                  <p className="set-row-desc">
                    {!props.githubStatus
                      ? "جارٍ الفحص…"
                      : props.githubStatus.state === "ready"
                        ? `متصل${props.githubStatus.login ? ` كـ ${props.githubStatus.login}` : ""} عبر GitHub CLI.`
                        : props.githubStatus.state === "missing"
                          ? "GitHub CLI (gh) غير مثبّت."
                          : "gh ما هو مسجّل دخول: شغّل gh auth login."}
                  </p>
                </div>
                <div className="set-row-ctl">
                  <button type="button" className="btn small" disabled={!connected} onClick={() => send({ type: "github-status-get" })}>
                    <IconRetry size={14} />
                    إعادة الفحص
                  </button>
                </div>
              </div>,
            )}
            {card(null, rowsOf("github"))}
            {props.github && props.github.owners.length + props.github.excludedOwners.length > 0 &&
              card(
                "الملّاك والمنظمات",
                <fieldset className="set-owners" disabled={!connected}>
                  <legend className="set-row-desc">مستودعات المختارين تظهر في «المشاريع».</legend>
                  {[...new Set([...props.github.owners, ...props.github.excludedOwners])].map((o) => {
                    const on = !props.github!.excludedOwners.includes(o);
                    return (
                      <div key={o} className="set-row compact">
                        <bdi dir="ltr" className="set-row-label">
                          {o}
                        </bdi>
                        <Switch
                          on={on}
                          label={o}
                          onChange={(inc) => {
                            const ex = new Set(props.github!.excludedOwners);
                            if (inc) ex.delete(o);
                            else ex.add(o);
                            send({ type: "github-remote-settings", excludedOwners: [...ex] });
                          }}
                        />
                      </div>
                    );
                  })}
                </fieldset>,
              )}
            {props.github &&
              card(
                "المستودعات المخفية",
                props.github.hidden.length ? (
                  <ul className="set-list">
                    {props.github.hidden.map((h) => (
                      <li key={h.id}>
                        <bdi dir="ltr">{h.nameWithOwner}</bdi>
                        <button type="button" className="btn small" disabled={!connected} onClick={() => send({ type: "github-remote-settings", unhide: h.id })}>
                          إظهار
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="set-row-desc">ما فيه مستودعات مخفية.</p>
                ),
              )}
          </>
        );
      case "brain":
        return (
          <>
            {card(null, rowsOf("brain"))}
            <p className="set-link">
              الوثائق نفسها:{" "}
              <a className="link-btn" href={hashFor({ page: "brain" })}>
                فتح «عقل المشروع»
              </a>
            </p>
          </>
        );
      case "tasks":
        return (
          <>
            {card(null, rowsOf("tasks"))}
            <datalist id="set-zones">
              {SCHEDULE_TIME_ZONES.map((z) => (
                <option key={z} value={z} />
              ))}
            </datalist>
          </>
        );
      case "notifications":
        return (
          <>
            {card(
              null,
              SETTINGS.filter((d) => d.section === "notifications" && !d.key.startsWith("notify.type.") && !d.key.startsWith("notify.quiet")).map((d) => (
                <Row key={d.key} d={d} value={v(d.key)} set={setDesktop} reset={reset} disabled={!connected || rowDisabled(d.key, v)} extra={rowExtra(d.key)} />
              )),
            )}
            {card("أنواع التنبيهات", rowsOf("notifications", (d) => d.key.startsWith("notify.type.")))}
            {card("ساعات الهدوء", rowsOf("notifications", (d) => d.key.startsWith("notify.quiet")))}
          </>
        );
      case "data":
        return (
          <>
            {card(
              "مجلد البيانات",
              <div className="set-row">
                <div className="set-row-text">
                  <code dir="ltr" className="set-path">
                    {props.settings?.dataDir ?? "—"}
                  </code>
                  <p className="set-row-desc">الجلسات والمهام والعقل والسجل والإعدادات. لتغييره شغّل SeeWork مع المتغيّر SEEWORK_DATA_DIR.</p>
                </div>
                <div className="set-row-ctl">
                  <button type="button" className="btn small" disabled={!connected} onClick={() => send({ type: "open-data-folder", which: "data" })}>
                    <IconFolder size={14} />
                    فتح
                  </button>
                </div>
              </div>,
            )}
            {card(null, rowsOf("data"))}
            {card("الإعدادات", <ImportExport values={values} send={send} connected={connected} />)}
            {card(
              "منطقة الخطر",
              <div className="set-row">
                <div className="set-row-text">
                  <div className="set-row-label">إرجاع كل الإعدادات للافتراضي</div>
                  <p className="set-row-desc">يشمل الإعدادات المحفوظة في أماكنها (الاحتفاظ، التزامن، تنظيف النسخ…). ما يمس الجلسات ولا المهام ولا العقل. صدّر نسخة قبلها لو تبي ترجع.</p>
                </div>
                <div className="set-row-ctl">
                  <button
                    type="button"
                    className="btn small danger"
                    disabled={!connected}
                    onClick={() => {
                      if (!window.confirm("ترجع كل الإعدادات للافتراضي (عدا الاسم والبريد ومجلد المشاريع)؟")) return;
                      send({ type: "settings-import", values: Object.fromEntries(SETTINGS.filter((d) => !["profile.name", "profile.email", "projects.dir"].includes(d.key)).map((d) => [d.key, d.default])) });
                    }}
                  >
                    إرجاع الكل
                  </button>
                </div>
              </div>,
              true,
            )}
          </>
        );
      case "shortcuts":
        return card(
          null,
          <div className="set-shortcuts">
            {SHORTCUTS.map((g) => (
              <section key={g.page}>
                <h3>{g.page}</h3>
                <dl>
                  {g.items.map(([k, d]) => (
                    <Fragment key={k + d}>
                      <dt>
                        <kbd dir="ltr">{k}</kbd>
                      </dt>
                      <dd>{d}</dd>
                    </Fragment>
                  ))}
                </dl>
              </section>
            ))}
          </div>,
        );
      case "about":
        return (
          <>
            {card(
              "المساعدة",
              <p className="set-row-desc">
                ابحث في الجلسات والصفحات بـ <kbd dir="ltr">{MOD} K</kbd>، واطلب من SeeWork بـ <kbd dir="ltr">{MOD} J</kbd>، وافتح لوحة الكود في Kecode بـ <kbd dir="ltr">{MOD} E</kbd>، ووضع التركيز بـ <kbd dir="ltr">{MOD} Shift F</kbd>. بدّل المظهر من الشريط العلوي، وتابع ما ينتظر قرارك من الجرس. كل الاختصارات في قسم «الاختصارات».
              </p>,
            )}
            <AboutCard />
            {card(
              "السجلات والتشخيص",
              <>
                <div className="set-row">
                  <div className="set-row-text">
                    <div className="set-row-label">مجلد السجلات</div>
                    <code dir="ltr" className="set-path">
                      {props.settings?.logsDir ?? "—"}
                    </code>
                  </div>
                  <div className="set-row-ctl">
                    <button type="button" className="btn small" disabled={!connected} onClick={() => send({ type: "open-data-folder", which: "logs" })}>
                      <IconFolder size={14} />
                      فتح
                    </button>
                  </div>
                </div>
                <Diagnostics send={send} connected={connected} diagnostics={props.diagnostics} />
              </>,
            )}
          </>
        );
      default:
        return card(null, rowsOf(section));
    }
  })();

  const title = SETTING_SECTIONS.find((s) => s.id === section)!;
  return (
    <div className="set-page" data-page="settings">
      <nav className="set-rail" aria-label="أقسام الإعدادات">
        <label className="set-search">
          <IconSearch size={14} />
          <input
            ref={searchRef}
            type="search"
            value={q}
            placeholder="بحث في الإعدادات…"
            aria-label="بحث في الإعدادات"
            dir="auto"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && results?.[0]?.hits[0]) jump(results[0].hits[0].key);
              if (e.key === "Escape") setQ("");
            }}
          />
        </label>
        <ul className="set-rail-list" role="list">
          {SETTING_SECTIONS.map((s) => (
            <li key={s.id}>
              <a
                href={hashFor({ page: "settings", settingsSection: s.id })}
                className="set-rail-item"
                aria-current={!results && section === s.id ? "page" : undefined}
                onClick={(e) => {
                  e.preventDefault();
                  setQ("");
                  props.onSection(s.id);
                }}
              >
                <span className="set-rail-ico" aria-hidden="true">
                  {s.icon}
                </span>
                <span className="set-rail-name">{s.label}</span>
                {modifiedIn.has(s.id) && <span className="set-dot" role="img" aria-label="فيه إعدادات معدّلة" />}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <section className="set-main" aria-label={results ? "نتائج البحث" : title.label}>
        <div className="set-col">
          {results ? (
            <>
              <header className="set-head">
                <h1>نتائج «{q.trim()}»</h1>
                <p className="muted">{results.reduce((n, g) => n + g.hits.length, 0)} نتيجة — Enter يفتح الأولى</p>
              </header>
              {results.length ? (
                results.map((g) => (
                  <section key={g.s.id} className="set-card">
                    <h2 className="set-card-h">
                      <span aria-hidden="true">{g.s.icon}</span> {g.s.label}
                    </h2>
                    {g.hits.map((d) => (
                      <button key={d.key} type="button" className="set-hit" onClick={() => jump(d.key)}>
                        <span className="set-row-label">
                          <Hl text={d.label} q={q.trim()} />
                        </span>
                        {d.description && (
                          <span className="set-row-desc">
                            <Hl text={d.description} q={q.trim()} />
                          </span>
                        )}
                      </button>
                    ))}
                  </section>
                ))
              ) : (
                <p className="muted">ما لقينا إعداداً يطابق.</p>
              )}
            </>
          ) : (
            <>
              <header className="set-head">
                <h1>
                  <span aria-hidden="true">{title.icon}</span> {title.label}
                </h1>
                <p className="muted">{SECTION_DESC[section]}</p>
              </header>
              {!props.settings && !CUSTOM_SECTIONS.has(section) && <p className="muted">{connected ? "جارٍ التحميل…" : "الخادم غير متصل."}</p>}
              {content}
            </>
          )}
        </div>
      </section>
      <div className={`set-toast ${toast ? "show" : ""}`} role="status" aria-live="polite">
        {toast ? "✓ تم الحفظ" : ""}
      </div>
      {error && !props.settings?.key && (
        <div className="set-toast show err" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}

/** صفوف تتعطّل حسب غيرها (الضبابية بدون زجاج، الصوت بدون تشغيل، ساعات الهدوء بدون تفعيل) */
function rowDisabled(key: string, v: (k: string) => SettingValue): boolean {
  if (key === "appearance.blur") return v("appearance.glass") === false;
  if (key === "notify.volume") return v("notify.sound") === false;
  if (key === "notify.quietFrom" || key === "notify.quietTo") return v("notify.quiet") !== true;
  return false;
}

/** «حزمة تشخيص»: تنزيل JSON فيه السجلات الأخيرة والإصدارات والإعدادات بعد حجب الأسرار */
function Diagnostics(props: { send: Send; connected: boolean; diagnostics: { content: string; at: number } | null }) {
  const asked = useRef(0);
  useEffect(() => {
    const d = props.diagnostics;
    if (!d || !asked.current || d.at < asked.current) return;
    asked.current = 0;
    const url = URL.createObjectURL(new Blob([d.content], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `seework-diagnostics-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [props.diagnostics?.at]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="set-row">
      <div className="set-row-text">
        <div className="set-row-label">حزمة تشخيص</div>
        <p className="set-row-desc">ملف JSON بالسجلات الأخيرة والإصدارات والإعدادات، بعد حجب المفاتيح والتوكنز والبريد. ما يُرسل لأي مكان: تنزل عندك وتقرر.</p>
      </div>
      <div className="set-row-ctl">
        <button
          type="button"
          className="btn small"
          disabled={!props.connected}
          onClick={() => {
            asked.current = Date.now();
            props.send({ type: "diagnostics-get", version: SEEWORK_VERSION });
          }}
        >
          <IconDownload size={14} />
          تنزيل
        </button>
      </div>
    </div>
  );
}
