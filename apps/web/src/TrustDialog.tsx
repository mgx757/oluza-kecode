import { useState } from "react";
import { engineCaps, type McpServerState, type ProjectHook, type ProjectMcpServer, type ProjectTrustInfo, type TrustDecision } from "@seework/shared";
import { IconWarn } from "./icons";
import { Modal } from "./Modal";
import { composerText as tx, pick } from "./composerLocale";

export const MCP_STATE_LABEL: Record<McpServerState, [string, string]> = {
  approved: ["موافَق عليه", "Approved"],
  declined: ["مرفوض", "Declined"],
  changed: ["تغيّر أمره بعد موافقتك", "Command changed since you approved it"],
  new: ["جديد", "New"],
};

/** سطر خادم MCP مع مربع الموافقة: الأمر نفسه يظهر كاملاً لأنه بيشتغل على جهازك */
export function McpServerRow(props: { server: ProjectMcpServer; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const { server: m } = props;
  return (
    <li className="mcp-row">
      <label className="mcp-check">
        <input type="checkbox" checked={props.checked} disabled={props.disabled} onChange={(e) => props.onChange(e.target.checked)} />
        <strong dir="ltr">{m.name}</strong>
        <span className={`small-text ${m.state === "changed" ? "warn-text" : "muted"}`}>{tx(...MCP_STATE_LABEL[m.state])}</span>
      </label>
      <code className="mcp-cmd mono" dir="ltr">
        {m.command ?? m.url ?? m.kind}
      </code>
      {!!m.envKeys?.length && (
        <small className="muted">
          {tx("متغيرات البيئة:", "Environment variables:")} <bdi dir="ltr">{m.envKeys.join(", ")}</bdi>
        </small>
      )}
    </li>
  );
}

/** متى يشتغل الـ hook */
const HOOK_WHEN: Record<string, [string, string]> = {
  PreToolUse: ["قبل كل أداة", "Before each tool"],
  PostToolUse: ["بعد كل أداة", "After each tool"],
  PostToolUseFailure: ["بعد أداة تفشل", "After a tool fails"],
  UserPromptSubmit: ["مع كل رسالة ترسلها", "With each message you send"],
  SessionStart: ["عند بدء الجلسة", "When a session starts"],
  Stop: ["عندما ينهي الوكيل دوره", "When the agent finishes a turn"],
  SubagentStop: ["عندما ينتهي وكيل فرعي", "When a subagent finishes"],
  PreCompact: ["قبل ضغط السياق", "Before the context is compacted"],
};

/** سطر hook مع مربع الموافقة: الأمر كامل، ومتى يشتغل، والملفات اللي يشغّلها */
export function HookRow(props: { hook: ProjectHook; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const { hook: h } = props;
  const when = HOOK_WHEN[h.event];
  return (
    <li className="mcp-row">
      <label className="mcp-check">
        <input type="checkbox" checked={props.checked} disabled={props.disabled} onChange={(e) => props.onChange(e.target.checked)} />
        <strong>{when ? tx(...when) : h.event}</strong>
        {h.matcher && <bdi dir="ltr" className="mono small-text">{h.matcher}</bdi>}
        <span className={`small-text ${h.state === "changed" ? "warn-text" : "muted"}`}>{h.state === "changed" ? tx("تغيّر بعد موافقتك", "Changed since you approved it") : tx(...MCP_STATE_LABEL[h.state])}</span>
      </label>
      <code className="mcp-cmd mono" dir="ltr">{h.command}</code>
      {h.files.length > 0 && (
        <small className="muted">
          {tx("يشغّل من المشروع:", "Runs from the project:")} <bdi dir="ltr">{h.files.join(", ")}</bdi>
        </small>
      )}
    </li>
  );
}

const count = (n: number, one: [string, string], many: [string, string]) => (n === 1 ? tx(...one) : `${n} ${tx(...many)}`);

/**
 * نافذة «الثقة بالمجلد»: تطلع قبل أول جلسة على مجلد فيه Skills أو وكلاء أو أوامر أو خوادم MCP لـ Claude،
 * أو لما يكون موثوقاً وفيه خادم MCP جديد أو تغيّر أمره. كل خادم يحتاج موافقة لحاله (افتراضياً ما يشتغل).
 */
export function TrustDialog(props: { info: ProjectTrustInfo; onDecide: (decision: TrustDecision, mcp: Record<string, boolean>, hooks?: Record<string, boolean>) => void; onClose: () => void; cloned?: boolean }) {
  const { info } = props;
  const [mcp, setMcp] = useState<Record<string, boolean>>(() => Object.fromEntries(info.mcp.map((m) => [m.name, m.state === "approved"])));
  const infoHooks = info.hooks ?? [];
  const [hooks, setHooks] = useState<Record<string, boolean>>(() => Object.fromEntries(infoHooks.map((h) => [h.key, h.state === "approved"])));
  if (engineCaps(info.engine ?? "claude-code").trust === "project") {
    return (
      <Modal title={tx("الثقة بالمجلد في OpenCode", "Folder trust in OpenCode")} onClose={props.onClose} className="trust">
        <div className="modal-body">
          <p>
            {pick(
              <>هل تسمح لـ OpenCode بإرسال تعليمات <bdi dir="ltr">AGENTS.md</bdi> من مجلد الجلسة إلى النموذج؟ ينطبق القرار على المشروع <bdi dir="ltr" className="mono">{info.root}</bdi>.</>,
              <>Allow OpenCode to send the <bdi dir="ltr">AGENTS.md</bdi> instructions from the session folder to the model? The decision applies to the project <bdi dir="ltr" className="mono">{info.root}</bdi>.</>,
            )}
          </p>
          <p>{tx("إضافات OpenCode وخوادم MCP وإعدادات المشروع معطّلة في SeeWork. يمكنك تغيير القرار من إعدادات المجلدات الموثوقة.", "OpenCode plugins, MCP servers and project settings are disabled in SeeWork. You can change the decision in the trusted folders settings.")}</p>
        </div>
        <footer className="modal-foot">
          <button type="button" className="btn" onClick={() => props.onDecide("untrusted", {})}>{tx("افتح بدون تعليمات المشروع", "Open without project instructions")}</button>
          <button type="button" className="btn primary" onClick={() => props.onDecide("trusted", {})}>{tx("اسمح بتعليمات المشروع", "Allow project instructions")}</button>
        </footer>
      </Modal>
    );
  }
  const parts = [
    info.skills ? count(info.skills, ["مهارة واحدة", "one skill"], ["Skills", "skills"]) : "",
    info.agents ? count(info.agents, ["وكيل واحد", "one agent"], ["وكلاء", "agents"]) : "",
    info.commands ? count(info.commands, ["أمر واحد", "one command"], ["أوامر", "commands"]) : "",
  ].filter(Boolean);
  return (
    <Modal title={tx("الثقة بالمجلد", "Folder trust")} onClose={props.onClose} className="trust">
      <div className="modal-body">
        {props.cloned && (
          <p>
            {pick(
              <>
                استنسخت المستودع للتو في <bdi dir="ltr" className="mono">{info.root}</bdi>. محتواه من مصدر خارجي، فهو غير موثوق حتى تقرر.
              </>,
              <>
                You just cloned the repository into <bdi dir="ltr" className="mono">{info.root}</bdi>. Its contents come from an outside source, so it isn't trusted until you decide.
              </>,
            )}
          </p>
        )}
        {parts.length > 0 || info.mcp.length > 0 || infoHooks.length > 0 ? (
          <>
            <p>
              {props.cloned ? tx("توجد إعدادات لـ Claude.", "It has Claude settings.") : pick(<>المجلد <bdi dir="ltr" className="mono">{info.root}</bdi> توجد إعدادات لـ Claude.</>, <>The folder <bdi dir="ltr" className="mono">{info.root}</bdi> has Claude settings.</>)}{" "}
              {tx("إذا وثقت به، فستُحمَّل في جلساته:", "If you trust it, its sessions load:")}
            </p>
            <ul className="trust-list">
              {parts.length > 0 && <li>{parts.join(tx("، ", ", "))}</li>}
              {info.mcp.length > 0 && <li>{tx("خوادم MCP التي توافق عليها أدناه (كل خادم يشغّل أمراً على جهازك)", "The MCP servers you approve below (each server runs a command on your device)")}</li>}
              {infoHooks.length > 0 && <li>{tx("الـ hooks التي توافق عليها أدناه", "The hooks you approve below")}</li>}
            </ul>
          </>
        ) : (
          <p className="muted">{tx("لا توجد الآن مهارات ولا وكلاء ولا أوامر ولا خوادم MCP لـ Claude. إذا أضافها المستودع لاحقاً، فلن تُحمَّل إلا إذا وثقت به.", "There are no Claude skills, agents, commands or MCP servers right now. If the repository adds them later, they only load if you trust it.")}</p>
        )}

        {info.mcp.length > 0 && (
          <fieldset className="field">
            <legend className="field-label">{tx("خوادم MCP", "MCP servers")}</legend>
            <ul className="mcp-list">
              {info.mcp.map((m) => (
                <McpServerRow key={m.name} server={m} checked={!!mcp[m.name]} onChange={(v) => setMcp((x) => ({ ...x, [m.name]: v }))} />
              ))}
            </ul>
            <small className="muted">{tx("إذا تغيّر أمر خادم لاحقاً (الأمر أو وسائطه أو بيئته)، فلن يعمل حتى توافق عليه من جديد.", "If a server's command changes later (the command, its arguments or environment), it won't run until you approve it again.")}</small>
          </fieldset>
        )}
        {info.mcpError && <p className="form-error">{info.mcpError}</p>}
        {infoHooks.length > 0 && (
          <fieldset className="field">
            <legend className="field-label">{tx("hooks: أوامر تعمل تلقائياً", "Hooks: commands that run by themselves")}</legend>
            <ul className="mcp-list">
              {infoHooks.map((h) => (
                <HookRow key={h.key} hook={h} checked={!!hooks[h.key]} onChange={(v) => setHooks((x) => ({ ...x, [h.key]: v }))} />
              ))}
            </ul>
            <small className="muted">{tx("ما توافق عليه يعمل على جهازك مع Claude دون بطاقة في كل مرة. إذا تغيّر الأمر أو السكربت الذي يشغّله، فيتوقف حتى توافق من جديد. لا نتابع الملفات التي يستدعيها السكربت.", "A hook you approve runs on your computer with Claude, without a card each time. If its command or the script it runs changes, it stops until you approve it again. Files that the script itself loads aren't tracked.")}</small>
          </fieldset>
        )}

        <div className="note" role="note">
          <IconWarn size={18} />
          <span>
            {pick(
              <>
                إعدادات المشروع نفسها (<bdi dir="ltr">.claude/settings.json</bdi>) لا يُحمَّل منها إلا الـ hooks التي توافق عليها: قواعد السماح لا تعمل، وكل تعديل وأمر من الوكيل يمر عليك ببطاقة.
              </>,
              <>
                The project's own settings (<bdi dir="ltr">.claude/settings.json</bdi>) aren't loaded, except the hooks you approve: its allow rules don't apply, and every edit and command from the agent comes to you as a card.
              </>,
            )}
          </span>
        </div>
        <ul className="trust-list muted small-text">
          <li>{tx("الأوامر المضمّنة (!) في المهارات معطّلة في المجلدات الموثوقة.", "Inline commands (!) in skills are disabled in trusted folders.")}</li>
          {info.strippedKeys > 0 && <li>{tx(
                `${info.strippedKeys === 1 ? "مفتاح واحد سيُحذف" : `${info.strippedKeys} مفاتيح ستُحذف`} من frontmatter المهارات والوكلاء والأوامر (مثل allowed-tools وhooks)، لأنها تعطي صلاحيات أو تشغّل أوامر.`,
                `${info.strippedKeys === 1 ? "One key" : `${info.strippedKeys} keys`} will be removed from skill, agent and command frontmatter (such as allowed-tools and hooks), because they grant permissions or run commands.`,
              )}</li>}
          {!!info.unsupportedHooks && <li>{tx(`${info.unsupportedHooks} من الـ hooks نوعها لا يشغّله SeeWork.`, `${info.unsupportedHooks} of the hooks are a kind SeeWork doesn't run.`)}</li>}
          {info.oversize.length > 0 && <li>{tx(`لن يُحمَّل لأنه أكبر من الحد: ${info.oversize.join("، ")}.`, `Not loaded because it's over the size limit: ${info.oversize.join(", ")}.`)}</li>}
          <li>{tx("يمكنك تغيير القرار أو إلغاؤه لاحقاً من الإعدادات (المجلدات الموثوقة).", "You can change or undo the decision later in Settings (Trusted folders).")}</li>
        </ul>
      </div>
      <footer className="modal-foot">
        <button type="button" className="btn" onClick={() => props.onDecide("untrusted", {})}>
          {tx("افتح بدون إعدادات المشروع", "Open without project settings")}
        </button>
        <button type="button" className="btn primary" onClick={() => props.onDecide("trusted", mcp, hooks)}>
          {tx("أثق بهذا المجلد", "Trust this folder")}
        </button>
      </footer>
    </Modal>
  );
}
