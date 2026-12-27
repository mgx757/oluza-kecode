/** نافذة «إضافة وكيل»: المحرّكات اللي تحتاج تثبيت أو دخول، أو وكيل ACP من عندك. ما تطلع من صفحة الوكلاء */
import { useState } from "react";
import { ENGINES, type ClientCommand } from "@seework/shared";
import { AcpAgentsSection, type AcpAgentsState } from "../AcpAgents";
import { composerText as tx, serverText } from "../composerLocale";
import { isRemoteMode } from "../deviceAuth";
import { engineSetupStore, setupActionFor } from "../engineSetupStore";
import { stateLabel } from "../EngineUi";
import { EngineIcon } from "../icons";
import { Modal } from "../Modal";
import type { EnginesInfo } from "../useServer";
import { L } from "./strings";

export interface AddAgentProps {
  engines: EnginesInfo | null;
  acpAgents: AcpAgentsState | null;
  connected: boolean;
  send: (cmd: ClientCommand) => boolean;
  onClose: () => void;
}

export function AddAgent(props: AddAgentProps) {
  const [custom, setCustom] = useState(false);
  const missing = ENGINES.filter((e) => e.available).flatMap((e) => {
    const st = props.engines?.statuses.find((x) => x.engine === e.id);
    return st?.state === "ready" ? [] : [{ e, st, setup: st ? setupActionFor(st) : null }];
  });
  return (
    <Modal title={custom ? tx("إضافة وكيل ACP", "Add an ACP agent") : L.addAgent} onClose={props.onClose} className="agent-settings add-agent">
      <div className="modal-body">
        {custom ? (
          <AcpAgentsSection adding state={props.acpAgents} connected={props.connected} send={props.send} onCancel={() => setCustom(false)} onAdded={props.onClose} />
        ) : (
          <>
            <section className="field" aria-label={L.availableAgents}>
              <span>{L.availableAgents}</span>
              {!missing.length && <p className="muted small-text">{tx("كل المحرّكات المعروفة جاهزة عندك.", "All known engines are already set up.")}</p>}
              {missing.map(({ e, st, setup }) => (
                <div key={e.id} className="agent-mode">
                  <EngineIcon engine={e.id} size={20} />
                  <span className="grow">
                    <strong>{e.label}</strong>
                    <small className="muted">{st ? serverText(st.message) || stateLabel(st.state) : L.checking}</small>
                  </span>
                  {setup && <button
                    type="button"
                    className="btn small"
                    disabled={!props.connected}
                    onClick={() => {
                      // نافذة الإعداد تنفتح مكان هذي
                      props.onClose();
                      engineSetupStore.ask({ engine: e.id, label: e.label, ...setup });
                    }}
                  >
                    {setup.action === "install" ? L.install : setup.action === "login" ? L.signIn : L.update}
                  </button>}
                </div>
              ))}
            </section>
            {!isRemoteMode() && (
              <section className="field" aria-label={tx("وكيل ثاني", "Another agent")}>
                <span>{tx("وكيل ثاني", "Another agent")}</span>
                <div className="agent-mode">
                  <span className="grow">
                    <strong>{tx("وكيل ACP", "ACP agent")}</strong>
                    <small className="muted">{tx("أي وكيل على جهازك يدعم Agent Client Protocol.", "Any agent on your computer that supports the Agent Client Protocol.")}</small>
                  </span>
                  <button type="button" className="btn small" disabled={!props.connected} onClick={() => setCustom(true)}>{tx("إضافة", "Add")}</button>
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
