import type { UpdateRelease } from "@seework/shared";
import { composerText as tx } from "./composerLocale";
import { Markdown } from "./Markdown";
import { Modal } from "./Modal";

/** نزل الإصدار وجاهز: تثبته الحين أو لاحقاً. زره يبقى في الشريط الجانبي */
export function InstallPrompt(props: { version: string; running: number; onInstall: () => void; onLater: () => void }) {
  return (
    <Modal title={tx("تحديث جديد جاهز", "A new update is ready")} onClose={props.onLater} className="update-ask">
      <div className="modal-body">
        <p>{tx("نزل ", "")}<bdi dir="ltr">SeeWork {props.version}</bdi>{tx(". هل تريد تثبيته الآن؟", " was downloaded. Install it now?")}</p>
        <p className="muted">{tx("يُغلق التطبيق ويتحدّث ويفتح تلقائياً.", "The app will close, update and open again.")}</p>
        {props.running > 0 && <p><strong>{tx(`توجد ${props.running} محادثة قيد التشغيل ستتوقف.`, `${props.running} running chat${props.running === 1 ? "" : "s"} will stop.`)}</strong></p>}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={props.onLater}>{tx("لاحقاً", "Later")}</button>
          <button type="button" className="btn primary" onClick={props.onInstall}>{tx("ثبّت الآن", "Install now")}</button>
        </div>
      </div>
    </Modal>
  );
}

/** أول تشغيل بعد التحديث: ملاحظات الإصدار */
export function WhatsNew(props: { release: UpdateRelease; onClose: () => void }) {
  return (
    <Modal title={tx(`ما الجديد في \u2066${props.release.version}\u2069`, `What’s new in ${props.release.version}`)} onClose={props.onClose} className="update-ask">
      <div className="modal-body">
        <Markdown text={props.release.notes} />
        <div className="modal-actions">
          <button type="button" className="btn primary" onClick={props.onClose}>{tx("تمام", "OK")}</button>
        </div>
      </div>
    </Modal>
  );
}
