import { useEffect, useRef, useState } from "react";
import { ENGINES, type EditFile, type Engine, type PendingEdit, type SessionInfo, type UsageTotals } from "@kecode/shared";
import { Composer } from "./Composer";
import { DiffView } from "./DiffView";
import { FolderPicker } from "./FolderPicker";
import { IconFolder } from "./icons";
import { COST_SUBSCRIPTION, costLabel, totalCost, usd } from "./cost";
import { RichText } from "./RichText";
import { useServer, type ChangesInfo, type Decision, type EnginesInfo, type FeedItem, type WorkspaceResult } from "./useServer";
import { ChangesPanel, DeleteDialog, InstallCard, MergeDialog, ShellCard, StartDialog, UndoDialog } from "./Workspace";

const STATUS_LABEL: Record<SessionInfo["status"], string> = {
  idle: "جاهز",
  running: "يعمل…",
  "awaiting-approval": "ينتظر موافقتك",
  error: "خطأ",
};

const num = (n: number) => n.toLocaleString("en-US");
const folderName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
/** المجلد اللي اختاره المستخدم (مو مسار النسخة داخل مجلد البيانات) */
const projectDir = (s: SessionInfo) => s.workspace?.originalDir ?? s.cwd;
/** نسخة الجلسة موجودة وشغّالة */
const activeWorktree = (s: SessionInfo) => s.workspace?.mode === "worktree" && s.workspace.state === "active" && !s.workspace.missing;
/** سبب إن الجلسة ما تقبل رسائل (نسختها انتهت أو انحذفت) */
function unusableReason(s: SessionInfo): string | null {
  const ws = s.workspace;
  if (ws?.missing) return "نسخة هذه الجلسة (worktree) انحذفت من برا Kecode، فالجلسة ما تقدر تشتغل. تقدر تحذفها من القائمة.";
  if (ws?.mode === "worktree" && ws.state === "merged") return "انتهت الجلسة: حُفظت تغييراتها ودُمجت. افتح جلسة جديدة للمتابعة.";
  if (ws?.mode === "worktree" && ws.state === "discarded") return "انتهت الجلسة: حُذفت نسختها. افتح جلسة جديدة للمتابعة.";
  return null;
}

type Send = ReturnType<typeof useServer>["send"];

export function App() {
  const server = useServer();
  const { sessions, feeds, lost, loaded, connected, lastError, dirListing, engines, checking, folderInfo, changes, confirm, result, undoConfirm, send, loadHistory, deleteSession } = server;
  const [localError, setLocalError] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [cwd, setCwd] = useState(() => localStorageGet("kecode.cwd") ?? "");
  // من فتح متصفح المجلدات: الشريط الجانبي يعبّي الحقل، والجلسة تفتح جلسة جديدة في المجلد المختار
  const [picker, setPicker] = useState<null | "sidebar" | "session">(null);
  /** نافذة بدء الجلسة (بعد فحص المجلد) */
  const [starting, setStarting] = useState<{ dir: string; engine: Engine } | null>(null);
  /** جلسة نسألها وش نسوي بنسختها قبل الحذف */
  const [deleting, setDeleting] = useState<SessionInfo | null>(null);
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
    // نفحص المجلد أولاً (git؟ تعديلات غير محفوظة؟) ونعرض نافذة البدء
    setStarting({ dir: d, engine });
    send({ type: "inspect-folder", path: d });
  };

  // الخادم يطلب تأكيداً ثانياً: فيه ملفات ما اندمجت بتنحذف مع النسخة
  useEffect(() => {
    if (!confirm) return;
    server.clearConfirm();
    const s = sessions[confirm.sessionId];
    const ok = window.confirm(
      `انتبه: نسخة الجلسة فيها ${num(confirm.files)} ${confirm.files === 1 ? "ملف تغيّر وما اندمج" : "ملفات تغيّرت وما اندمجت"}${s ? ` (الفرع ${s.workspace.branch})` : ""}. بتنحذف نهائياً ولا يمكن استرجاعها. متأكد؟`,
    );
    if (!ok) return;
    if (confirm.action === "discard") send({ type: "discard-workspace", sessionId: confirm.sessionId, confirmFiles: confirm.files });
    else deleteSession(confirm.sessionId, "discard", confirm.files);
  }, [confirm]); // eslint-disable-line react-hooks/exhaustive-deps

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
              <span className="name">{folderName(projectDir(s))}</span>
              <span className={`status ${lost[s.id] || s.workspace?.missing ? "error" : s.status}`}>
                {lost[s.id] ? "انقطعت" : s.workspace?.missing ? "النسخة مفقودة" : unusableReason(s) ? "انتهت" : STATUS_LABEL[s.status]}
                {s.workspace?.mode === "worktree" && s.workspace.branch && <bdi dir="ltr" className="branch-chip">{s.workspace.branch}</bdi>}
              </span>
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
            changes={changes[active.id]}
            result={result?.sessionId === active.id ? result : null}
            onClearResult={server.clearResult}
            onPickFolder={() => setPicker("session")}
            onPickEngine={(engine) => startSession(projectDir(active), engine)}
            onDelete={() => {
              if (activeWorktree(active) && !lost[active.id]) return setDeleting(active);
              if (window.confirm(`حذف جلسة «${folderName(projectDir(active))}» نهائياً؟ بينمسح سجلها من القرص، وملفات المشروع ما تتأثر.`)) deleteSession(active.id);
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

      {starting && (
        <StartDialog
          dir={starting.dir}
          engine={starting.engine}
          info={folderInfo}
          git={engines?.git}
          onClose={() => setStarting(null)}
          onSaveCopy={(copyFiles) => send({ type: "set-project-config", path: starting.dir, copyFiles })}
          onStart={(isolation, copyFiles) => {
            send({ type: "start-session", cwd: starting.dir, engine: starting.engine, isolation, ...(copyFiles?.length ? { copyFiles } : {}) });
            setStarting(null);
          }}
        />
      )}

      {undoConfirm && (
        <UndoDialog
          confirm={undoConfirm}
          onClose={server.clearUndoConfirm}
          onConfirm={() => {
            // الخادم يتأكد مرة ثانية: لو تغيّر ملف جديد بعد هذا التأكيد يرجّع تأكيداً جديداً بدل ما يتراجع
            send({ type: "undo-shell", sessionId: undoConfirm.sessionId, id: undoConfirm.id, acknowledged: undoConfirm.changed });
            server.clearUndoConfirm();
          }}
        />
      )}

      {deleting && (
        <DeleteDialog
          session={deleting}
          onClose={() => setDeleting(null)}
          onKeep={() => {
            deleteSession(deleting.id, "keep");
            setDeleting(null);
          }}
          onDiscard={() => {
            deleteSession(deleting.id, "discard");
            setDeleting(null);
          }}
        />
      )}

      <FolderPicker
        open={picker !== null}
        initialPath={picker === "session" && active ? projectDir(active) : cwd}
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

export function SessionView(props: {
  session: SessionInfo;
  lost?: boolean;
  feed: FeedItem[];
  send: Send;
  engines: EnginesInfo | null;
  checking: boolean;
  changes?: ChangesInfo;
  result?: WorkspaceResult | null;
  onClearResult?: () => void;
  onPickFolder: () => void;
  onPickEngine: (e: Engine) => void;
  onDelete: () => void;
}) {
  const { session, feed, send } = props;
  const ws = session.workspace;
  const endRef = useRef<HTMLDivElement>(null);
  const busy = session.status === "running" || session.status === "awaiting-approval";
  const unusable = unusableReason(session);
  const worktree = activeWorktree(session) && !props.lost;
  const [showChanges, setShowChanges] = useState(false);
  const [merging, setMerging] = useState(false);
  /** طلبنا تغييرات ولسا ما وصل الرد */
  const [askedAt, setAskedAt] = useState(0);
  const loadingChanges = askedAt > (props.changes?.at ?? 0);
  const requestChanges = () => {
    setAskedAt(Date.now());
    send({ type: "get-changes", sessionId: session.id });
  };
  const turns = feed.filter((f) => f.kind === "turn" || f.kind === "shell").length;

  useEffect(() => {
    // أقواس المعقوفة مهمة: كروم الحديث يرجّع Promise من scrollIntoView، وReact يعامل أي قيمة راجعة كدالة تنظيف
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [feed.length]);

  // اللوحة مفتوحة: نحدّثها بعد كل دور أو أمر غيّر ملفات
  useEffect(() => {
    if (showChanges && worktree) requestChanges();
  }, [showChanges, turns]); // eslint-disable-line react-hooks/exhaustive-deps

  const pending = feed.filter((f) => (f.kind === "edit" || f.kind === "request") && f.state === "pending");

  return (
    <>
      <header className="session-header">
        <div className="session-title">
          <h2>{folderName(ws?.originalDir ?? session.cwd)}</h2>
          {ws?.mode === "worktree" ? (
            <div className="ws-meta">
              <span className="branch-chip" dir="ltr">{ws.branch}</span>
              <span className="ws-muted">
                نسخة مستقلة من <bdi dir="ltr">{ws.baseBranch ?? "HEAD منفصل"}</bdi> في
              </span>
              <span className="path" dir="ltr" title={`النسخة: ${session.cwd}`}>
                {ws.originalDir}
              </span>
            </div>
          ) : (
            <div className="ws-meta">
              <span className="path" dir="ltr">
                {session.cwd}
              </span>
              <span className="ws-muted">{ws?.git ? "· مباشرة في المجلد" : "· مباشرة في المجلد (مو مستودع git: العزل والتراجع غير متوفرين)"}</span>
            </div>
          )}
          {session.unsaved && <p className="unsaved-warning">تنبيه: الجلسة ما تنحفظ على القرص حالياً، فبتضيع لو أُعيد تشغيل الخادم. التفاصيل في السجل (pnpm logs).</p>}
          {unusable && <p className="unsaved-warning">{unusable}</p>}
        </div>
        <div className="session-header-end">
          <UsageBar usage={session.usage} engine={session.engine} />
          {worktree && session.install && (
            <div className="install-box">
              <bdi dir="ltr" className="install-cmd" title="الأمر اللي بينشغّل داخل النسخة">
                {session.install.command}
              </bdi>
              {session.install.running ? (
                <>
                  <span className="ws-muted">جاري التثبيت…</span>
                  <button className="ghost small" onClick={() => send({ type: "stop-install", sessionId: session.id })}>
                    إيقاف
                  </button>
                </>
              ) : (
                <button className="ghost small" disabled={busy} title={busy ? "أوقف الجلسة أولاً" : "يشغّل الأمر داخل نسخة الجلسة (يشغّل سكربتات الحزم مثل postinstall)"} onClick={() => send({ type: "install-packages", sessionId: session.id })}>
                  تثبيت الحزم
                </button>
              )}
            </div>
          )}
          {worktree && (
            <>
              <button className={`ghost small ${showChanges ? "on" : ""}`} onClick={() => setShowChanges((v) => !v)}>
                التغييرات
              </button>
              <button
                className="approve small"
                disabled={busy || !!session.install?.running}
                title={busy ? "أوقف الجلسة أولاً" : session.install?.running ? "تثبيت الحزم شغّال" : "commit في النسخة ثم دمج في الفرع الأصلي"}
                onClick={() => {
                  requestChanges();
                  setMerging(true);
                }}
              >
                حفظ ودمج
              </button>
              <button
                className="ghost small delete-session"
                disabled={busy || !!session.install?.running}
                title={busy ? "أوقف الجلسة أولاً" : session.install?.running ? "تثبيت الحزم شغّال" : "حذف النسخة وفرعها"}
                onClick={() => {
                  if (window.confirm(`حذف نسخة الجلسة (المجلد والفرع ${ws.branch})؟ المجلد الأصلي ما يتأثر.`)) send({ type: "discard-workspace", sessionId: session.id });
                }}
              >
                حذف النسخة
              </button>
            </>
          )}
          <button className="ghost delete-session" disabled={busy && !props.lost} title={busy && !props.lost ? "أوقف الجلسة أولاً ثم احذفها" : "حذف الجلسة وسجلها"} onClick={props.onDelete}>
            حذف
          </button>
        </div>
      </header>

      {props.result && (
        <div className={`ws-result ${props.result.ok ? "ok" : "bad"}`}>
          <span>{props.result.message}</span>
          <button className="icon-btn ghost-icon" aria-label="إغلاق" onClick={props.onClearResult}>
            ×
          </button>
        </div>
      )}

      {showChanges && worktree && <ChangesPanel changes={props.changes} loading={loadingChanges} onRefresh={requestChanges} onClose={() => setShowChanges(false)} />}

      {merging && worktree && (
        <MergeDialog
          session={session}
          changes={loadingChanges ? undefined : props.changes}
          onClose={() => setMerging(false)}
          onMerge={(message) => {
            setMerging(false);
            props.onClearResult?.();
            send({ type: "merge-workspace", sessionId: session.id, message });
          }}
        />
      )}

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
          disabled={props.lost || !!unusable}
          disabledHint={unusable ?? undefined}
          cwd={ws?.originalDir ?? session.cwd}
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
    case "install":
      return <InstallCard item={item} />;
    case "shell":
      return <ShellCard item={item} onUndo={() => send({ type: "undo-shell", sessionId, id: item.key.replace(/^shell-/, "") })} />;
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
