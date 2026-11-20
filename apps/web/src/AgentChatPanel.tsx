import { useEffect, useState, type ReactNode } from "react";
import type { Attachment, ProjectEntry, SessionInfo } from "@kecode/shared";
import { IconClose, IconExternal } from "./icons";
import { unusableReason } from "./sessionUi";
import type { FeedItem } from "./useServer";
import { buildAgentPrompt, type LineRange } from "./workspaceModel";

/** السياق الحالي من المحرر: الملف المفتوح وتحديده (أسطر 1-based) */
export interface AgentContext {
  path: string;
  selection: LineRange | null;
}

const NEW = "__new";

const QUICK: { id: string; label: string; prompt: string }[] = [
  { id: "explain", label: "اشرح الملف", prompt: "اشرح هذا الملف (أو الأسطر المحددة) بإيجاز: وش يسوي وكيف تترابط أجزاؤه." },
  { id: "fix", label: "أصلح الأخطاء", prompt: "افحص هذا الملف (أو الأسطر المحددة) وأصلح الأخطاء والمشاكل اللي تلقاها، واشرح ما غيّرته." },
  { id: "test", label: "اكتب اختبار", prompt: "اكتب اختباراً لهذا الملف (أو الأسطر المحددة) بنفس أسلوب الاختبارات الموجودة في المشروع." },
];

const dotTone = (s: SessionInfo) => (s.status === "running" ? "accent" : s.status === "awaiting-approval" || s.status === "awaiting-answer" ? "warning" : s.status === "error" ? "danger" : "neutral");

const rangeLabel = (r: LineRange) => (r.from === r.to ? `السطر ${r.from}` : `الأسطر ${r.from}–${r.to}`);

/**
 * «مهام الوكلاء»: محادثة Kecode مضغوطة لجلسة من المشروع. نفس مكوّنات المحادثات (الرسائل وبطاقات الموافقة ومربع الكتابة)
 * بوضع مضغوط، وشرائح السياق (الملف والتحديد) تُرسل مع الرسالة بنفس آلية «عدّل بالوكيل» سابقاً.
 */
export function AgentChatPanel(props: {
  project: ProjectEntry | undefined;
  /** جلسات المشروع */
  sessions: SessionInfo[];
  titleOf: (s: SessionInfo) => string;
  /** الجلسة صاحبة مساحة العمل الحالية (تُختار تلقائياً) */
  ownerId: string | undefined;
  /** مفتاح الجذر: يتغيّر لما تتغيّر مساحة العمل فيرجع الاختيار التلقائي */
  rootKey: string;
  ctx: AgentContext | null;
  feeds: Record<string, FeedItem[]>;
  loaded: Record<string, true>;
  loadHistory: (id: string) => void;
  sendPrompt: (sessionId: string, text: string, attachments: Attachment[]) => Promise<void>;
  onOpenSession: (id: string) => void;
  onNew: () => void;
  /** جلسة جديدة بدأتها اللوحة: تُختار أول ما تظهر */
  hint: { id: string; n: number } | null;
  renderChat: (session: SessionInfo, mode: "workspace", extra: { compact?: boolean; composerTop?: ReactNode; wrapPrompt?: (t: string) => string }) => ReactNode;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  // شرائح أُزيلت: ترجع لما يتغيّر الملف أو التحديد
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  useEffect(() => setPicked(null), [props.rootKey]);
  useEffect(() => {
    if (props.hint) setPicked(props.hint.id);
  }, [props.hint?.n]); // eslint-disable-line react-hooks/exhaustive-deps

  const usable = props.sessions.filter((s) => !unusableReason(s));
  const exists = (id: string | null | undefined) => (id && props.sessions.some((s) => s.id === id) ? id : undefined);
  const sel = props.sessions.find((s) => s.id === (exists(picked) ?? exists(props.ownerId) ?? usable[0]?.id));

  // سجل الجلسة المختارة (يتجاهل ما انطلب قبل)
  useEffect(() => {
    if (sel && !props.loaded[sel.id]) props.loadHistory(sel.id);
  }, [sel?.id, props.loaded]); // eslint-disable-line react-hooks/exhaustive-deps

  const fileKey = props.ctx ? `f:${props.ctx.path}` : "";
  const selKey = props.ctx?.selection ? `s:${props.ctx.path}:${props.ctx.selection.from}-${props.ctx.selection.to}` : "";
  const fileOn = !!props.ctx && !dismissed.has(fileKey);
  const selOn = !!props.ctx?.selection && !dismissed.has(selKey);
  const dismiss = (k: string) => setDismissed((d) => new Set(d).add(k));
  /** السياق اللي يُرسل: الملف لو شريحته موجودة، وتحديده لو شريحته موجودة */
  const sendCtx = fileOn && props.ctx ? { path: props.ctx.path, selection: selOn ? props.ctx.selection : null } : null;
  const wrap = (text: string) => (sendCtx ? buildAgentPrompt(sendCtx.path, sendCtx.selection, text, "الملف الحالي") : text);
  const blocked = !sel || !!unusableReason(sel) || !!sel.workspaceOp;

  const top = (
    <div className="ag-ctx">
      {(fileOn || selOn) && (
        <div className="ag-chips" aria-label="سياق الرسالة">
          {fileOn && props.ctx && (
            <span className="ag-chip" title="الملف الحالي">
              <bdi dir="ltr" className="mono">
                {props.ctx.path}
              </bdi>
              <button type="button" className="ag-chip-x" aria-label="إزالة الملف من السياق" onClick={() => dismiss(fileKey)}>
                <IconClose size={11} />
              </button>
            </span>
          )}
          {fileOn && selOn && props.ctx?.selection && (
            <span className="ag-chip" title="التحديد في المحرر">
              {rangeLabel(props.ctx.selection)}
              <button type="button" className="ag-chip-x" aria-label="إزالة التحديد من السياق" onClick={() => dismiss(selKey)}>
                <IconClose size={11} />
              </button>
            </span>
          )}
        </div>
      )}
      <div className="ag-quick" role="group" aria-label="إجراءات سريعة">
        {QUICK.map((q) => (
          <button key={q.id} type="button" className="ag-quick-btn" disabled={blocked || !sendCtx} title={sendCtx ? undefined : "افتح ملفاً أولاً"} onClick={() => sel && void props.sendPrompt(sel.id, wrap(q.prompt), []).catch(() => {})}>
            {q.label}
          </button>
        ))}
      </div>
    </div>
  );

  return (
    <div className="ag-chat">
      <div className="ag-head">
        {sel && <span className={`ag-dot tone-${dotTone(sel)} ${sel.status === "running" ? "run" : ""}`} role="img" aria-label={sel.status === "running" ? "يعمل" : "الحالة"} />}
        <select
          className="input ag-pick"
          aria-label="الجلسة"
          value={sel?.id ?? ""}
          onChange={(e) => (e.target.value === NEW ? props.onNew() : setPicked(e.target.value))}
        >
          {!sel && <option value="">{props.sessions.length ? "اختر جلسة…" : "ما فيه جلسات"}</option>}
          {props.sessions.map((s) => (
            <option key={s.id} value={s.id} disabled={!!unusableReason(s)}>
              {props.titleOf(s)}
            </option>
          ))}
          <option value={NEW}>+ جلسة جديدة</option>
        </select>
        {sel && (
          <button type="button" className="icon-btn small" aria-label="فتح في الجلسات" title="فتح في الجلسات" onClick={() => props.onOpenSession(sel.id)}>
            <IconExternal size={14} />
          </button>
        )}
      </div>
      {sel ? (
        <div className="ag-body">{props.renderChat(sel, "workspace", { compact: true, composerTop: top, wrapPrompt: wrap })}</div>
      ) : (
        <div className="ag-none">
          <p className="muted">{props.project ? "ما فيه جلسة لهذا المشروع بعد." : "اختر مشروعاً."}</p>
          <button type="button" className="btn primary small" disabled={!props.project} onClick={props.onNew}>
            + جلسة جديدة
          </button>
        </div>
      )}
    </div>
  );
}
