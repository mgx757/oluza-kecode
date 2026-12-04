import { useState } from "react";
import type { McpServerState, ProjectMcpServer, ProjectTrustInfo, TrustDecision } from "@kecode/shared";
import { IconWarn } from "./icons";
import { Modal } from "./Modal";

export const MCP_STATE_LABEL: Record<McpServerState, string> = {
  approved: "موافَق عليه",
  declined: "مرفوض",
  changed: "تغيّر أمره بعد موافقتك",
  new: "جديد",
};

/** سطر خادم MCP مع مربع الموافقة: الأمر نفسه يظهر كاملاً لأنه بيشتغل على جهازك */
export function McpServerRow(props: { server: ProjectMcpServer; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const { server: m } = props;
  return (
    <li className="mcp-row">
      <label className="mcp-check">
        <input type="checkbox" checked={props.checked} disabled={props.disabled} onChange={(e) => props.onChange(e.target.checked)} />
        <strong dir="ltr">{m.name}</strong>
        <span className={`small-text ${m.state === "changed" ? "warn-text" : "muted"}`}>{MCP_STATE_LABEL[m.state]}</span>
      </label>
      <code className="mcp-cmd mono" dir="ltr">
        {m.command ?? m.url ?? m.kind}
      </code>
      {!!m.envKeys?.length && (
        <small className="muted">
          متغيرات البيئة: <bdi dir="ltr">{m.envKeys.join(", ")}</bdi>
        </small>
      )}
    </li>
  );
}

const count = (n: number, one: string, many: string) => (n === 1 ? one : `${n} ${many}`);

/**
 * نافذة «الثقة بالمجلد»: تطلع قبل أول جلسة على مجلد فيه سكلز أو وكلاء أو أوامر أو خوادم MCP لـ Claude،
 * أو لما يكون موثوقاً وفيه خادم MCP جديد أو تغيّر أمره. كل خادم يحتاج موافقة لحاله (افتراضياً ما يشتغل).
 */
export function TrustDialog(props: { info: ProjectTrustInfo; onDecide: (decision: TrustDecision, mcp: Record<string, boolean>) => void; onClose: () => void; cloned?: boolean }) {
  const { info } = props;
  const [mcp, setMcp] = useState<Record<string, boolean>>(() => Object.fromEntries(info.mcp.map((m) => [m.name, m.state === "approved"])));
  if (info.engine === "opencode") {
    return (
      <Modal title="الثقة بالمجلد في OpenCode" onClose={props.onClose} className="trust">
        <div className="modal-body">
          <p>هل تسمح لـ OpenCode بإرسال تعليمات <bdi dir="ltr">AGENTS.md</bdi> من مجلد الجلسة إلى النموذج؟ ينطبق القرار على المشروع <bdi dir="ltr" className="mono">{info.root}</bdi>.</p>
          <p>إضافات OpenCode وخوادم MCP وإعدادات المشروع معطّلة في Kecode. تقدر تغيّر القرار من إعدادات المجلدات الموثوقة.</p>
        </div>
        <footer className="modal-foot">
          <button type="button" className="btn" onClick={() => props.onDecide("untrusted", {})}>افتح بدون تعليمات المشروع</button>
          <button type="button" className="btn primary" onClick={() => props.onDecide("trusted", {})}>اسمح بتعليمات المشروع</button>
        </footer>
      </Modal>
    );
  }
  const parts = [
    info.skills ? count(info.skills, "سكل واحد", "سكلز") : "",
    info.agents ? count(info.agents, "وكيل واحد", "وكلاء") : "",
    info.commands ? count(info.commands, "أمر واحد", "أوامر") : "",
  ].filter(Boolean);
  return (
    <Modal title="الثقة بالمجلد" onClose={props.onClose} className="trust">
      <div className="modal-body">
        {props.cloned && (
          <p>
            استنسخت المستودع للتو في <bdi dir="ltr" className="mono">{info.root}</bdi>. محتواه من مصدر خارجي، فهو غير موثوق لين تقرر.
          </p>
        )}
        {parts.length > 0 || info.mcp.length > 0 ? (
          <>
            <p>
              {props.cloned ? "فيه إعدادات لـ Claude." : <>المجلد <bdi dir="ltr" className="mono">{info.root}</bdi> فيه إعدادات لـ Claude.</>} لو وثقت فيه، تنحمّل في جلساته:
            </p>
            <ul className="trust-list">
              {parts.length > 0 && <li>{parts.join("، ")}</li>}
              {info.mcp.length > 0 && <li>خوادم MCP اللي توافق عليها تحت (كل خادم يشغّل أمراً على جهازك)</li>}
            </ul>
          </>
        ) : (
          <p className="muted">ما فيه الحين سكلز ولا وكلاء ولا أوامر ولا خوادم MCP لـ Claude. لو أضافها المستودع لاحقاً، ما تنحمّل إلا لو وثقت فيه.</p>
        )}

        {info.mcp.length > 0 && (
          <fieldset className="field">
            <legend className="field-label">خوادم MCP</legend>
            <ul className="mcp-list">
              {info.mcp.map((m) => (
                <McpServerRow key={m.name} server={m} checked={!!mcp[m.name]} onChange={(v) => setMcp((x) => ({ ...x, [m.name]: v }))} />
              ))}
            </ul>
            <small className="muted">لو تغيّر أمر خادم بعدين (الأمر أو وسائطه أو بيئته)، ما يشتغل لين توافق عليه من جديد.</small>
          </fieldset>
        )}
        {info.mcpError && <p className="form-error">{info.mcpError}</p>}

        <div className="note" role="note">
          <IconWarn size={18} />
          <span>
            إعدادات المشروع نفسها (<bdi dir="ltr">.claude/settings.json</bdi>) ما تنحمّل أبداً، حتى مع الثقة: قواعد السماح وhooks حقته ما تشتغل، وكل تعديل وأمر يمر عليك ببطاقة.
          </span>
        </div>
        <ul className="trust-list muted small-text">
          <li>الأوامر المضمّنة (!) في السكلز معطّلة في المجلدات الموثوقة.</li>
          {info.strippedKeys > 0 && <li>{count(info.strippedKeys, "مفتاح واحد بينحذف", "مفاتيح بتنحذف")} من frontmatter السكلز والوكلاء والأوامر (مثل allowed-tools وhooks)، لأنها تعطي صلاحيات أو تشغّل أوامر.</li>}
          {info.oversize.length > 0 && <li>ما بينحمّل لأنه أكبر من الحد: {info.oversize.join("، ")}.</li>}
          <li>تقدر تغيّر القرار أو تلغيه بعدين من الإعدادات (المجلدات الموثوقة).</li>
        </ul>
      </div>
      <footer className="modal-foot">
        <button type="button" className="btn" onClick={() => props.onDecide("untrusted", {})}>
          افتح بدون إعدادات المشروع
        </button>
        <button type="button" className="btn primary" onClick={() => props.onDecide("trusted", mcp)}>
          أثق بهذا المجلد
        </button>
      </footer>
    </Modal>
  );
}
