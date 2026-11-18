import { useState } from "react";
import type { SessionInfo } from "@kecode/shared";
import { Modal } from "./Modal";
import { engineName } from "./sessionUi";
import { buildAgentPrompt, wsChip, type LineRange } from "./workspaceModel";

export const NEW_SESSION = "new";

/** هدف الطلب: جلسة موجودة أو جلسة جديدة في المشروع */
export type AgentTarget = string | typeof NEW_SESSION;

/**
 * «عدّل بالوكيل»: يرسل مسار الملف (+ نطاق الأسطر المحددة) وطلب المستخدم إلى جلسة.
 * مساحة جلسة → ترسل لها مباشرة؛ مساحة محلية → نسأل أي جلسة أو نبدأ جديدة.
 */
export function AgentEditDialog(props: {
  path: string;
  selection: LineRange | null;
  workspace: { label: string; branch?: string };
  /** جلسة المساحة (مساحة جلسة) — بدونها (محلي) يختار المستخدم من candidates */
  fixed: SessionInfo | null;
  candidates: SessionInfo[];
  titleOf: (s: SessionInfo) => string;
  onSend: (target: AgentTarget, text: string) => Promise<void>;
  onClose: () => void;
}) {
  const [prompt, setPrompt] = useState("");
  const [target, setTarget] = useState<AgentTarget>(props.fixed?.id ?? props.candidates[0]?.id ?? NEW_SESSION);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const range = props.selection ? (props.selection.from === props.selection.to ? `السطر ${props.selection.from}` : `الأسطر ${props.selection.from}–${props.selection.to}`) : null;

  const send = async () => {
    if (!prompt.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await props.onSend(target, buildAgentPrompt(props.path, props.selection, prompt));
      props.onClose();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <Modal title="عدّل بالوكيل" onClose={props.onClose}>
      <div className="modal-body ed-agent-edit">
        <p className="small-text">
          <bdi dir="ltr" className="mono">
            {props.path}
          </bdi>
          {range && <span> · {range}</span>}
          <span className="muted">
            {" "}
            · <bdi dir="ltr">{wsChip(props.workspace)}</bdi>
          </span>
        </p>
        {props.fixed ? (
          <p className="small-text">
            الجلسة: <strong>{props.titleOf(props.fixed)}</strong> <span className="muted">({engineName(props.fixed.engine)})</span>
          </p>
        ) : (
          <label className="field">
            <span className="small-text">المساحة المحلية: أي جلسة ترسل لها الطلب؟</span>
            <select className="input" value={target} onChange={(e) => setTarget(e.target.value)} aria-label="الجلسة">
              {props.candidates.map((s) => (
                <option key={s.id} value={s.id}>
                  {props.titleOf(s)} · {engineName(s.engine)}
                </option>
              ))}
              <option value={NEW_SESSION}>ابدأ جلسة جديدة</option>
            </select>
          </label>
        )}
        <label className="field">
          <span className="small-text">الطلب</span>
          <textarea className="input" rows={4} autoFocus value={prompt} placeholder="مثلاً: حوّل الدالة لـ async وأضف معالجة أخطاء" onChange={(e) => setPrompt(e.target.value)} onKeyDown={(e) => (e.ctrlKey || e.metaKey) && e.code === "Enter" && void send()} />
        </label>
        {error && (
          <p className="notice-bar" role="alert">
            {error}
          </p>
        )}
        <div className="modal-actions">
          <button type="button" className="btn small" onClick={props.onClose}>
            إلغاء
          </button>
          <button type="button" className="btn primary small" disabled={!prompt.trim() || busy} onClick={() => void send()}>
            {busy ? "جاري الإرسال…" : target === NEW_SESSION ? "ابدأ جلسة وأرسل" : "أرسل للوكيل"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
