import { useEffect, useState } from "react";
import { MAX_SECRET_CHARS, SECRET_NAME, type ClientCommand, type FolderInfo } from "@seework/shared";
import { composerText as tx, serverText } from "./composerLocale";
import { Ms } from "./seework/Ms";

/** أسرار المشروع: القيمة تروح للخادم مرة وحدة عند الحفظ وتنمسح من الحقل، وما ترجع للواجهة */
export function ProjectSecrets(props: { dir: string; info: FolderInfo | null; connected: boolean; send: (cmd: ClientCommand) => boolean }) {
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [agent, setAgent] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const { list, error } = props.info?.secrets ?? { list: [] };
  const off = !props.info || !props.connected;
  // الاسم يبقى لو انرفض، عشان يعدّله؛ القيمة تنمسح دايماً
  useEffect(() => {
    if (!sent) return;
    setSent(null);
    if (!error) {
      setName("");
      setAgent(false);
    }
  }, [props.info]); // eslint-disable-line react-hooks/exhaustive-deps
  const ready = SECRET_NAME.test(name) && !!value;
  const add = () => {
    if (!ready || !props.send({ type: "save-secret", path: props.dir, name, value, agent })) return;
    setSent(name);
    setValue("");
  };
  return (
    <section aria-labelledby="set-secrets" className="field">
      <strong id="set-secrets">{tx("أسرار المشروع", "Project secrets")}</strong>
      <small className="muted">
        {tx(
          "مفاتيح مشروعك كمتغيّرات بيئة. تُحفظ في مخزن كلمات المرور الخاص بنظامك، وتصل إلى الطرفية التي تفتحها هنا. لا يراها الوكيل إلا إذا سمحت له.",
          "Your project's keys, as environment variables. They're kept in your system's password store and available in terminals you open here. The agent can't see them unless you allow it.",
        )}
      </small>
      {list.length > 0 && (
        <ul className="secret-rows">
          {list.map((s) => (
            <li key={s.name}>
              <span className="mono" dir="ltr">{s.name}</span>
              <label className="checks-auto">
                <input type="checkbox" checked={s.agent} disabled={off} onChange={(e) => props.send({ type: "save-secret", path: props.dir, name: s.name, agent: e.target.checked })} />
                {tx("يراه الوكيل", "Agent can see it")}
              </label>
              <button
                type="button"
                className="icon-btn small"
                aria-label={tx(`حذف ${s.name}`, `Delete ${s.name}`)}
                title={tx("حذف", "Delete")}
                disabled={off}
                onClick={() => window.confirm(tx(`حذف ${s.name}؟ لا يمكن استعادة قيمته.`, `Delete ${s.name}? Its value can't be recovered.`)) && props.send({ type: "delete-secret", path: props.dir, name: s.name })}
              >
                <Ms n="delete" className="text-icon-lg" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="secret-add">
        <input className="input mono" dir="ltr" aria-label={tx("اسم السر", "Secret name")} placeholder="DATABASE_URL" spellCheck={false} autoComplete="off" maxLength={64} disabled={off} value={name} onChange={(e) => setName(e.target.value.toUpperCase().replace(/[\s-]+/g, "_"))} />
        <input
          className="input mono"
          dir="ltr"
          type="password"
          aria-label={tx("قيمة السر", "Secret value")}
          placeholder={list.some((s) => s.name === name) ? tx("قيمة جديدة بدلاً من المحفوظة", "New value to replace the saved one") : tx("القيمة", "Value")}
          autoComplete="off"
          spellCheck={false}
          maxLength={MAX_SECRET_CHARS}
          disabled={off}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            add();
          }}
        />
        <button type="button" className="btn" disabled={off || !ready} onClick={add}>{tx("حفظ السر", "Save secret")}</button>
      </div>
      <label className="checks-auto">
        <input type="checkbox" checked={agent} disabled={off} onChange={(e) => setAgent(e.target.checked)} />
        {tx("اسمح للوكيل برؤيته", "Let the agent see it")}
      </label>
      <small className="muted">
        {tx(
          "السر المسموح يستطيع الوكيل قراءته واستخدامه في أوامره. يسري التغيير على الطرفيات الجديدة، وعلى الوكيل من تشغيله التالي.",
          "The agent can read an allowed secret and use it in its commands. Changes apply to new terminals, and to the agent the next time it starts.",
        )}
      </small>
      {error && <p className="form-error" role="alert">{serverText(error)}</p>}
    </section>
  );
}
