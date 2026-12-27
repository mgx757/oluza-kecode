/** إعدادات وكيل واحد: النموذج ومستوى التفكير والصلاحيات اللي تبدأ بها كل محادثة جديدة معه */
import { useState, type ReactNode } from "react";
import { DEFAULT_MODEL, engineCaps, modelLabel, type ApprovalMode, type Engine, type ModelChoice, type ReasoningEffort } from "@seework/shared";
import { agentDefaults, saveAgentDefaults, type AgentDefaults } from "../agentDefaults";
import { FullAccessDialog, ModeIcon, swModeLabel } from "../ApprovalModeUi";
import { composerText as tx } from "../composerLocale";
import { effortLabel } from "../EffortSelector";
import { localModel } from "../models";
import { Modal } from "../Modal";
import { NEW_CHAT_MODE } from "../approvalMode";
import { L } from "./strings";

const MODES: ApprovalMode[] = ["ask", "partial", "full"];

export function AgentSettings(props: {
  engine: Engine;
  label: string;
  /** المحرّك يدعم اختيار النموذج */
  canPickModel: boolean;
  models: ModelChoice[];
  /** مستويات آخر محادثة له، لو قائمة النماذج ما تذكرها */
  efforts?: readonly ReasoningEffort[];
  /** حسابه أو مفتاحه (Claude وOpenCode) */
  account?: ReactNode;
  onClose: () => void;
}) {
  const [d, setD] = useState<AgentDefaults>(() => agentDefaults(props.engine));
  const [askFull, setAskFull] = useState(false);
  const change = (next: AgentDefaults) => {
    setD(next);
    saveAgentDefaults(props.engine, next);
  };
  const known = props.models.filter((m) => m.value !== DEFAULT_MODEL).map(localModel);
  const models = d.model && d.model !== DEFAULT_MODEL && !known.some((m) => m.value === d.model) ? [{ value: d.model, label: modelLabel(d.model, props.models) }, ...known] : known;
  const picked: ModelChoice | undefined = models.find((m) => m.value === d.model);
  const levels = picked?.supportedEfforts ?? props.efforts;
  const mode = d.mode ?? NEW_CHAT_MODE;
  if (askFull) return <FullAccessDialog direct={false} folder="" onClose={() => setAskFull(false)} onConfirm={() => { change({ ...d, mode: "full" }); setAskFull(false); }} />;
  return (
    <Modal title={L.settingsFor(props.label)} onClose={props.onClose} className="agent-settings">
      <div className="modal-body">
        <p className="muted small-text">{tx("تنطبق على كل محادثة جديدة مع هذا الوكيل. المحادثات المفتوحة تبقى مثل ما هي.", "Applies to every new chat with this agent. Open chats stay as they are.")}</p>
        {props.canPickModel && (
          <label className="field">
            <span>{L.model}</span>
            <select value={d.model ?? ""} onChange={(e) => change({ ...d, model: e.target.value || undefined, effort: undefined })}>
              <option value="">{tx("آخر نموذج استخدمته", "Last model I used")}</option>
              <option value={DEFAULT_MODEL}>{tx("الافتراضي من المحرّك", "Engine default")}</option>
              {models.map((m) => <option key={m.value} value={m.value}>{m.label}{m.paid ? tx(" (مدفوع خارج اشتراكك)", " (paid, outside your plan)") : ""}</option>)}
            </select>
            {!known.length && <small className="muted">{tx("باقي نماذجه تطلع هنا بعد أول محادثة معه.", "Its other models appear here after your first chat with it.")}</small>}
          </label>
        )}
        {engineCaps(props.engine).effort && (
          <label className="field">
            <span>{L.thinkingLevel}</span>
            <select value={d.effort ?? ""} disabled={!levels?.length} onChange={(e) => change({ ...d, effort: (e.target.value || undefined) as ReasoningEffort | undefined })}>
              <option value="">{effortLabel(null)}</option>
              {(levels ?? (d.effort ? [d.effort] : [])).map((l) => <option key={l} value={l}>{effortLabel(l)}</option>)}
            </select>
            {!levels?.length && <small className="muted">{levels ? tx("هذا النموذج ما له مستويات تفكير.", "This model has no thinking levels.") : tx("اختر نموذجاً، أو ابدأ محادثة معه أول مرة عشان تطلع المستويات.", "Choose a model, or start a first chat with it to see the levels.")}</small>}
          </label>
        )}
        <fieldset className="field agent-modes">
          <legend>{L.permissions}</legend>
          {MODES.map((m) => (
            <label key={m} className="agent-mode">
              <input type="radio" name="agent-mode" checked={mode === m} onChange={() => (m === "full" ? setAskFull(true) : change({ ...d, mode: m }))} />
              <ModeIcon mode={m} />
              <span>
                <strong>{swModeLabel(m)}</strong>
                <small className="muted">{modeHint(m)}</small>
              </span>
            </label>
          ))}
        </fieldset>
        {props.account}
      </div>
    </Modal>
  );
}

const modeHint = (m: ApprovalMode) => (m === "ask" ? L.modeAskHint : m === "partial" ? L.modePartialHint : L.modeFullHint);
