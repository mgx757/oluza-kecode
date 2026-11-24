import { useState } from "react";
import { BRAIN_INJECT_MAX_BYTES, type BrainBudget } from "@seework/shared";
import { kb, SOURCE_LABEL, tokensLabel } from "./brainModel";
import { CopyButton } from "./EngineUi";
import { Modal } from "./Modal";

/**
 * شريط الحقن (ملصوق تحت الصفحة): مقياس مكدّس لسقف الحقن المشترك (العامة ثم المشروع)، و«≈ N توكن»،
 * وتنبيه التعدّي بالوثائق اللي ما انحقنت، و«معاينة ما يراه الوكيل» (النص المركّب بالضبط، للقراءة والنسخ).
 * الأرقام من المحفوظ عند الخادم (مو المسودة).
 */
export function InjectionBar(props: { budget?: BrainBudget; injection?: string; project?: string; dirty?: boolean }) {
  const [open, setOpen] = useState(false);
  const b = props.budget;
  if (!b || !props.project) {
    return (
      <footer className="br-inject" aria-label="ميزانية الحقن">
        <p className="muted br-inject-none">اختر مشروعاً من الشريط لتشوف ميزانية الحقن (القواعد العامة + وثائق المشروع).</p>
      </footer>
    );
  }
  const cap = b.capBytes || BRAIN_INJECT_MAX_BYTES;
  const g = b.bySource?.global ?? 0;
  const p = b.bySource?.project ?? 0;
  const pct = (n: number) => `${Math.min(100, (n / cap) * 100)}%`;
  const over = b.over;
  return (
    <footer className={`br-inject ${over ? "over" : ""}`} aria-label="ميزانية الحقن">
      <div className="br-inject-info">
        <span className="br-inject-title">
          الحقن في <bdi dir="ltr">{props.project}</bdi>
        </span>
        <span className="br-inject-tokens">{tokensLabel(b)}</span>
        {props.dirty && <span className="muted br-inject-note">حسب المحفوظ</span>}
      </div>
      <div className="br-inject-main">
        <div className="br-meter" role="meter" aria-label="المحقون من سقف الحقن" aria-valuemin={0} aria-valuemax={cap} aria-valuenow={b.injectedBytes} aria-valuetext={`${kb(b.injectedBytes)} من ${kb(cap)}: العامة ${kb(g)}، المشروع ${kb(p)}`}>
          <span className="br-meter-seg global" style={{ inlineSize: pct(g) }} />
          <span className="br-meter-seg project" style={{ inlineSize: pct(p) }} />
        </div>
        <div className="br-legend">
          <span>
            <span className="br-swatch global" aria-hidden="true" />
            {SOURCE_LABEL.global} <bdi dir="ltr">{kb(g)}</bdi>
          </span>
          <span>
            <span className="br-swatch project" aria-hidden="true" />
            {SOURCE_LABEL.project} <bdi dir="ltr">{kb(p)}</bdi>
          </span>
          <span>
            <span className="br-swatch rest" aria-hidden="true" />
            متبقٍ <bdi dir="ltr">{kb(Math.max(0, cap - b.injectedBytes))}</bdi>
          </span>
          <span className="br-inject-num" dir="ltr">
            {kb(b.injectedBytes)} / {kb(cap)}
          </span>
        </div>
        {over && (
          <p className="br-inject-over" role="alert">
            تعدّى السقف، فما انحقن: {b.dropped.map((d) => `${d.title} (${SOURCE_LABEL[d.source]})`).join("، ")}. قلّل حجمها أو غيّر ترتيبها.
          </p>
        )}
      </div>
      <button type="button" className="btn small br-inject-preview" disabled={!props.injection} title={props.injection ? "النص اللي ينضاف لتعليمات كل جلسة جديدة" : "ما فيه شي يُحقن"} onClick={() => setOpen(true)}>
        معاينة ما يراه الوكيل
      </button>
      {open && (
        <Modal title="ما يراه الوكيل" onClose={() => setOpen(false)} className="br-inject-dialog">
          <div className="modal-body">
            <p className="muted small-text">
              النص بالضبط كما ينضاف لتعليمات كل جلسة جديدة في <bdi dir="ltr">{props.project}</bdi>: العامة أولاً ثم وثائق المشروع بالترتيب، لحد السقف. للقراءة فقط.
            </p>
            <div className="br-inject-text">
              <div className="br-inject-copy">
                <CopyButton text={props.injection ?? ""} />
              </div>
              <pre dir="ltr" tabIndex={0} aria-label="نص الحقن">
                {props.injection}
              </pre>
            </div>
          </div>
          <div className="modal-foot">
            <div className="modal-actions">
              <button type="button" className="btn" onClick={() => setOpen(false)}>
                إغلاق
              </button>
            </div>
          </div>
        </Modal>
      )}
    </footer>
  );
}
