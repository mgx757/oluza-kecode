import { useEffect, useRef, useState } from "react";
import { ENGINES, type EditFile, type Engine, type PendingEdit, type SessionInfo, type UsageTotals } from "@kecode/shared";
import { Composer } from "./Composer";
import { DiffView } from "./DiffView";
import { FolderPicker } from "./FolderPicker";
import { IconFolder } from "./icons";
import { COST_SUBSCRIPTION, costLabel, totalCost, usd } from "./cost";
import { RichText } from "./RichText";
import { useServer, type Decision, type EnginesInfo, type FeedItem } from "./useServer";

const STATUS_LABEL: Record<SessionInfo["status"], string> = {
  idle: "جاهز",
  running: "يعمل…",
  "awaiting-approval": "ينتظر موافقتك",
  error: "خطأ",
};

const num = (n: number) => n.toLocaleString("en-US");
const folderName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

type Send = ReturnType<typeof useServer>["send"];

export function App() {
  const { sessions, feeds, lost, loaded, connected, lastError, dirListing, engines, checking, send, loadHistory, deleteSession } = useServer();
  const [localError, setLocalError] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [cwd, setCwd] = useState(() => localStorageGet("kecode.cwd") ?? "");
  // من فتح متصفح المجلدات: الشريط الجانبي يعبّي الحقل، والجلسة تفتح جلسة جديدة في المجلد المختار
  const [picker, setPicker] = useState<null | "sidebar" | "session">(null);
  // الأحدث نشاطاً أولاً
  const list = Object.values(sessions).sort((a, b) => b.lastActivity - a.lastActivity);
  const active = activeId ? sessions[activeId] : undefined;

  // نفتح أحدث جلسة تلقائياً عند إنشائها (وعند الاتصال: آخر جلسة انشأت)
  const count = useRef(0);
  useEffect(() => {
    if (list.length > count.current) setActiveId(list.reduce((a, b) => (b.createdAt > a.createdAt ? b : a)).id);
    count.current = list.length;
  }, [list.length]);

  // سجل الجلسة يُحمّل من الخادم لما تنفتح (وبعد كل إعادة اتصال)
  const needsHistory = connected && !!active && !loaded[active.id];
  useEffect(() => {
    if (needsHistory && activeId) loadHistory(activeId);
  }, [needsHistory, activeId, loadHistory]);

  const startSession = (dir: string, engine: Engine = "claude-code") => {
    const d = dir.trim();
    if (!d) return;
    // رسالة عربية واضحة بدل فشل صامت إذا ثبت أن المحرّك غير جاهز؛ الخادم يتحقق أيضاً
    const st = engines?.statuses.find((x) => x.engine === engine);
    const info = ENGINES.find((e) => e.id === engine);
    const label = info?.label ?? engine;
    if (st?.state === "not-installed" || st?.state === "needs-login" || st?.state === "unsupported") {
      const cmd = st.state === "needs-login" ? st.loginCommand : st.installCommand;
      const what = st.state === "not-installed" ? "غير مثبّت على هذا الجهاز" : st.state === "needs-login" ? "يحتاج تسجيل دخول" : "إصداره غير مدعوم";
      setLocalError(`${label} ${what}. شغّل في الطرفية: ${cmd} ثم افتح قائمة المحرّك واضغط «إعادة الفحص».`);
      return;
    }
    if (info?.requiresReady && st?.state !== "ready") {
      setLocalError(`${label} غير جاهز بعد. افتح قائمة المحرّك واضغط «إعادة الفحص».`);
      return;
    }
    setLocalError(null);
    setCwd(d);
    localStorageSet("kecode.cwd", d);
    send({ type: "start-session", cwd: d, engine });
  };

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <span className="logo" dir="ltr">Kecode</span>
          <span className={`dot ${connected ? "on" : "off"}`} title={connected ? "متصل بالخادم" : "غير متصل"} />
        </div>

        <form
          className="new-session"
          onSubmit={(e) => {
            e.preventDefault();
            startSession(cwd);
          }}
        >
          <label htmlFor="cwd">مجلد المشروع</label>
          <div className="input-with-btn">
            <input id="cwd" dir="ltr" value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="D:\myprojects2\my-app" />
            <button type="button" className="icon-btn ghost-icon" title="تصفّح المجلدات" aria-label="تصفّح المجلدات" disabled={!connected} onClick={() => setPicker("sidebar")}>
              <IconFolder />
            </button>
          </div>
          <button type="submit" disabled={!connected || !cwd.trim()}>
            جلسة جديدة
          </button>
          {(localError ?? lastError) && <p className="form-error">{localError ?? lastError}</p>}
        </form>

        <nav className="session-list">
          {list.map((s) => (
            <button key={s.id} className={`session-item ${s.id === activeId ? "active" : ""}`} onClick={() => setActiveId(s.id)}>
              <span className="name">{folderName(s.cwd)}</span>
              <span className={`status ${lost[s.id] ? "error" : s.status}`}>{lost[s.id] ? "انقطعت" : STATUS_LABEL[s.status]}</span>
              <span className="cost">{costLabel(s.usage.costUsd, s.engine)}</span>
            </button>
          ))}
        </nav>

        <TotalCost sessions={list} />
      </aside>

      <main className="main">
        {active ? (
          <SessionView
            key={active.id}
            session={active}
            lost={!!lost[active.id]}
            feed={feeds[active.id] ?? []}
            send={send}
            engines={engines}
            checking={checking}
            onPickFolder={() => setPicker("session")}
            onPickEngine={(engine) => startSession(active.cwd, engine)}
            onDelete={() => {
              if (window.confirm(`حذف جلسة «${folderName(active.cwd)}» نهائياً؟ بينمسح سجلها من القرص، وملفات المشروع ما تتأثر.`)) deleteSession(active.id);
            }}
          />
        ) : (
          <div className="empty">
            <h1>
              أهلاً بك في <bdi>Kecode</bdi>
            </h1>
            <p>اختر مجلد مشروع وابدأ جلسة جديدة. كل تعديل يقترحه Claude يظهر لك كـ diff، وما يتطبق إلا بموافقتك.</p>
            {!connected && (
              <p className="hint">
                الخادم غير متصل. شغّله بالأمر <code dir="ltr">pnpm dev</code> من مجلد المشروع.
              </p>
            )}
          </div>
        )}
      </main>

      <FolderPicker
        open={picker !== null}
        initialPath={picker === "session" ? active?.cwd : cwd}
        listing={dirListing}
        requestList={(path) => send({ type: "list-dir", path })}
        chooseLabel={picker === "session" ? "فتح جلسة في هذا المجلد" : "اختيار هذا المجلد"}
        onClose={() => setPicker(null)}
        onChoose={(path) => {
          if (picker === "session") startSession(path, active?.engine);
          else {
            setCwd(path);
            localStorageSet("kecode.cwd", path);
          }
          setPicker(null);
        }}
      />
    </div>
  );
}

export function SessionView(props: { session: SessionInfo; lost?: boolean; feed: FeedItem[]; send: Send; engines: EnginesInfo | null; checking: boolean; onPickFolder: () => void; onPickEngine: (e: Engine) => void; onDelete: () => void }) {
  const { session, feed, send } = props;
  const endRef = useRef<HTMLDivElement>(null);
  const busy = session.status === "running" || session.status === "awaiting-approval";

  useEffect(() => {
    // أقواس المعقوفة مهمة: كروم الحديث يرجّع Promise من scrollIntoView، وReact يعامل أي قيمة راجعة كدالة تنظيف
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [feed.length]);

  const pending = feed.filter((f) => (f.kind === "edit" || f.kind === "request") && f.state === "pending");

  return (
    <>
      <header className="session-header">
        <div>
          <h2>{folderName(session.cwd)}</h2>
          <span className="path" dir="ltr">
            {session.cwd}
          </span>
          {session.unsaved && <p className="unsaved-warning">تنبيه: الجلسة ما تنحفظ على القرص حالياً، فبتضيع لو أُعيد تشغيل الخادم. التفاصيل في السجل (pnpm logs).</p>}
        </div>
        <div className="session-header-end">
          <UsageBar usage={session.usage} engine={session.engine} />
          <button className="ghost delete-session" disabled={busy && !props.lost} title={busy && !props.lost ? "أوقف الجلسة أولاً ثم احذفها" : "حذف الجلسة وسجلها"} onClick={props.onDelete}>
            حذف
          </button>
        </div>
      </header>

      <section className="feed">
        {feed.length === 0 && (
          <div className="session-empty">
            <strong>الجلسة جاهزة</strong>
            <p>اكتب طلبك في المربع تحت، مثلاً: «اشرح لي هيكل هذا المشروع» أو «أضف اختبار للدالة X».</p>
            <p>أي تعديل على الملفات أو أمر في الطرفية بيوقف وينتظر موافقتك.</p>
          </div>
        )}
        {feed.map((item) => (
          <FeedEntry key={item.key} item={item} sessionId={session.id} engine={session.engine} send={send} />
        ))}
        {session.status === "running" && <div className="thinking">{ENGINES.find((e) => e.id === session.engine)?.label ?? "المحرّك"} يعمل…</div>}
        <div ref={endRef} />
      </section>

      <footer className="composer">
        {pending.length > 1 && (
          <div className="bulk">
            <span>{num(pending.length)} طلبات بانتظارك</span>
            <button className="approve" onClick={() => pending.forEach((p) => send({ type: "approve", sessionId: session.id, id: p.key }))}>
              موافقة على الكل
            </button>
          </div>
        )}
        <Composer
          busy={busy}
          disabled={props.lost}
          cwd={session.cwd}
          engine={session.engine}
          onSend={(text, attachments) => send({ type: "prompt", sessionId: session.id, text, attachments })}
          onStop={() => send({ type: "interrupt", sessionId: session.id })}
          onPickFolder={props.onPickFolder}
          onPickEngine={props.onPickEngine}
          engines={props.engines}
          checking={props.checking}
          onRecheck={() => send({ type: "check-engines" })}
        />
      </footer>
    </>
  );
}

export function FeedEntry({ item, sessionId, engine = "claude-code", send }: { item: FeedItem; sessionId: string; engine?: Engine; send: Send }) {
  switch (item.kind) {
    case "user":
      return (
        <div className="msg user">
          <div dir="auto">{item.text}</div>
          {item.files?.length ? (
            <div className="msg-files">
              {item.files.map((f, i) => (
                <span key={i} className={`attach-chip static ${f.missing ? "missing" : ""}`} dir="auto" title={f.missing ? "المرفق غير متوفر" : undefined}>
                  📎 {f.name}
                  {f.missing && <small className="attach-missing"> · المرفق غير متوفر</small>}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      );
    case "assistant":
      return (
        <div className="msg assistant">
          <RichText text={item.text} />
        </div>
      );
    case "tool":
      return (
        <div className="tool-line">
          <span className="tool-name">{item.tool}</span>
          <span className="tool-summary" dir="ltr">{item.summary}</span>
        </div>
      );
    case "turn":
      return <div className="turn-sep">انتهى الدور · {costLabel(item.costUsd, engine)}</div>;
    case "error":
      return <div className="msg error">{item.text}</div>;
    case "notice":
      return <div className="msg notice">{item.text}</div>;
    case "edit": {
      const files: EditFile[] = [item.edit, ...(item.edit.more ?? [])];
      const single = files.length === 1;
      return (
        <ApprovalCard
          state={item.state}
          title={single ? editTitle(item.edit) : `تعديل ${num(files.length)} ملفات`}
          subtitle={single ? filePathLabel(item.edit) : "طلب واحد: الموافقة أو الرفض يشمل كل الملفات"}
          onApprove={() => send({ type: "approve", sessionId, id: item.key })}
          onReject={(reason) => send({ type: "reject", sessionId, id: item.key, reason })}
        >
          {single ? (
            <EditBody file={item.edit} />
          ) : (
            files.map((f, i) => (
              <div key={i} className="edit-file">
                <div className="edit-file-head">
                  <strong>{editTitle(f)}</strong>
                  <span className="card-sub" dir="auto">{filePathLabel(f)}</span>
                </div>
                <EditBody file={f} />
              </div>
            ))
          )}
        </ApprovalCard>
      );
    }
    case "request":
      return (
        <ApprovalCard
          state={item.state}
          title={`يطلب تشغيل ${item.request.tool}`}
          subtitle={String(item.request.input.description ?? "")}
          onApprove={() => send({ type: "approve", sessionId, id: item.key })}
          onReject={(reason) => send({ type: "reject", sessionId, id: item.key, reason })}
        >
          <pre className="tool-input" dir="ltr">
            {typeof item.request.input.command === "string" ? item.request.input.command : JSON.stringify(item.request.input, null, 2)}
          </pre>
        </ApprovalCard>
      );
  }
}

function editTitle(f: EditFile | PendingEdit): string {
  if (f.tool === "Delete") return "حذف ملف";
  if (f.movePath) return "نقل ملف";
  if (f.raw !== undefined) return "تعديل ملف";
  return (f.truncated ? !f.truncated.newFile : f.before) ? "تعديل ملف" : "ملف جديد";
}

const filePathLabel = (f: EditFile) => (f.movePath ? `${f.filePath} → ${f.movePath}` : f.filePath);

/** محتوى ملف واحد في بطاقة التعديل: diff، أو ملخص لو مقطوع، أو التغيير الخام لو ما قدرنا نطبّقه */
function EditBody({ file }: { file: EditFile }) {
  const cut = file.truncated;
  if (cut) {
    return (
      <div className="edit-truncated">
        التعديل كبير، فانحفظ ملخصه بس بدون المحتوى: <bdi dir="ltr">+{num(cut.added)} / −{num(cut.removed)}</bdi> سطر (تقريبي).
      </div>
    );
  }
  if (file.raw !== undefined) {
    return (
      <>
        <div className="edit-raw-note">تعذّر تطبيق هذا التغيير على الملف الحالي، فهذا التغيير كما أرسله المحرّك. راجعه قبل ما تقرر.</div>
        <pre className="tool-input" dir="ltr">{file.raw}</pre>
      </>
    );
  }
  return <DiffView before={file.before} after={file.after} />;
}

const BADGE_LABEL: Record<Decision, string> = { pending: "", approved: "تمت الموافقة", rejected: "مرفوض", cancelled: "أُلغي", restart: "أُلغي بسبب إعادة التشغيل" };

function ApprovalCard(props: {
  state: Decision;
  title: string;
  subtitle: string;
  onApprove: () => void;
  onReject: (reason?: string) => void;
  children: React.ReactNode;
}) {
  const [reason, setReason] = useState("");
  const [askReason, setAskReason] = useState(false);
  return (
    <div className={`card ${props.state}`}>
      <div className="card-head">
        <div>
          <strong>{props.title}</strong>
          {props.subtitle && <span className="card-sub" dir="auto">{props.subtitle}</span>}
        </div>
        {props.state !== "pending" && <span className={`badge ${props.state}`}>{BADGE_LABEL[props.state]}</span>}
      </div>
      {props.children}
      {props.state === "pending" && (
        <div className="card-actions">
          {askReason ? (
            <>
              <input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="وش تبيه يسوي بدلاً من ذلك؟ (اختياري)" dir="auto" />
              <button className="reject" onClick={() => props.onReject(reason)}>
                رفض
              </button>
            </>
          ) : (
            <>
              <button className="approve" onClick={props.onApprove}>
                موافقة
              </button>
              <button className="reject" onClick={() => setAskReason(true)}>
                رفض…
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function UsageBar({ usage, engine = "claude-code" }: { usage: UsageTotals; engine?: Engine }) {
  return (
    <div className="usage">
      <Stat label="التكلفة" value={costLabel(usage.costUsd, engine)} strong />
      <Stat label="مدخلات" value={num(usage.inputTokens)} />
      <Stat label="مخرجات" value={num(usage.outputTokens)} />
      <Stat label="من الكاش" value={num(usage.cacheReadTokens)} />
    </div>
  );
}

function Stat({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`stat ${strong ? "strong" : ""}`}>
      <span className="label">{label}</span>
      <span className="value">{value}</span>
    </div>
  );
}

export function TotalCost({ sessions }: { sessions: SessionInfo[] }) {
  if (!sessions.length) return null;
  const { total, missing } = totalCost(sessions);
  return (
    <div className="total-cost">
      <span>إجمالي الجلسات</span>
      {/* كل الجلسات بدون تكلفة ومحرّكاتها تعمل بالاشتراك: "ضمن اشتراكك" بدل "غير متوفر" */}
      <strong>{total === undefined && sessions.every((s) => ENGINES.find((e) => e.id === s.engine)?.reportsCost === false) ? COST_SUBSCRIPTION : usd(total)}</strong>
      {missing > 0 && total !== undefined && (
        <small className="total-note">لا يشمل {num(missing)} {missing === 1 ? "جلسة" : "جلسات"} بدون تكلفة متوفرة</small>
      )}
    </div>
  );
}

function localStorageGet(k: string) {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function localStorageSet(k: string, v: string) {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* المتصفح يمنع التخزين */
  }
}
