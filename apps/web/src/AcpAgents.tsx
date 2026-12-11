import { useEffect, useState } from "react";
import type { ClientCommand, CustomAcpAgentInfo } from "@kecode/shared";
import { emptyAgentForm, formFromAgent, parseArgs, prepareSave, type AcpAgentForm } from "./acpAgentForm";
import { composerText as tx } from "./composerLocale";

export interface AcpAgentsState {
  agents: CustomAcpAgentInfo[];
  error?: string;
  savedId?: string;
  at: number;
}

/**
 * «إضافة وكيل ACP» في إدارة المحرّكات: أي وكيل يتكلم ACP على stdio ينضاف بالاسم والأمر والوسائط ومتغيرات بيئة اختيارية.
 * ينحفظ في مجلد بيانات Kecode ويطلع في قائمة المحرّكات. الأمر يحتاج تأكيداً صريحاً عند الإضافة وعند أي تغيير.
 */
export function AcpAgentsSection(props: { state: AcpAgentsState | null; connected: boolean; send: (cmd: ClientCommand) => boolean }) {
  const agents = props.state?.agents ?? [];
  /** null = النموذج مقفل، "" = إضافة، غيره = تعديل الوكيل بهذا المعرّف */
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState<AcpAgentForm>(emptyAgentForm);
  const [confirming, setConfirming] = useState(false);
  const [waiting, setWaiting] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const existing = editing ? agents.find((a) => a.id === editing) : undefined;
  const offline = !props.connected;

  // رد الخادم على طلبنا: الخطأ يرجع للنموذج، والنجاح يقفله
  useEffect(() => {
    if (waiting === null || !props.state || props.state.at < waiting) return;
    if (props.state.error) {
      setError(props.state.error);
      setConfirming(false);
    } else if (props.state.savedId) close();
    else return;
    setWaiting(null);
  }, [props.state]); // eslint-disable-line react-hooks/exhaustive-deps

  const open = (a?: CustomAcpAgentInfo) => {
    setEditing(a ? a.id : "");
    setForm(a ? formFromAgent(a) : emptyAgentForm());
    setConfirming(false);
    setError(null);
  };
  function close() {
    setEditing(null);
    setConfirming(false);
    setError(null);
  }
  const prepared = prepareSave(form, existing);
  const submit = (confirm?: string) => {
    setError(null);
    if (props.send({ ...prepared.command, ...(confirm ? { confirm } : {}) })) setWaiting(Date.now());
    else setError(tx("غير متصل بالخادم.", "Not connected to the server."));
  };
  const setEnv = (i: number, patch: Partial<AcpAgentForm["env"][number]>) => setForm((f) => ({ ...f, env: f.env.map((r, j) => (j === i ? { ...r, ...patch } : r)) }));

  return (
    <section aria-labelledby="set-acp" className="field">
      <div className="row">
        <h3 id="set-acp">{tx("وكلاء ACP المضافة", "Added ACP agents")}</h3>
        {editing === null && (
          <button type="button" className="btn small push" disabled={offline} onClick={() => open()}>
            {tx("إضافة وكيل ACP", "Add ACP agent")}
          </button>
        )}
      </div>
      <p className="muted small-text">
        {tx(
          "أي وكيل يدعم Agent Client Protocol على stdio. ينحفظ في مجلد بيانات Kecode (مو في المشروع)، ويشتغل بدون shell: الأمر ملف تنفيذي، وكل وسيط يوصل كما كتبته. ملفات .cmd و.bat تشتغل عن طريق cmd.exe فوسائطها حروف وأرقام و _ . : - فقط (وإلا استخدم .exe أو node مع ملف .js)، و.ps1 غير مقبولة.",
          "Any agent that speaks the Agent Client Protocol over stdio. Saved in Kecode's data folder (not in the project) and run without a shell: the command is an executable, and each argument is passed exactly as written. .cmd and .bat files run through cmd.exe, so their arguments may only use letters, digits and _ . : - (otherwise use an .exe, or node with a .js file); .ps1 is not accepted.",
        )}
      </p>

      {agents.length > 0 && (
        <ul className="trust-entries">
          {agents.map((a) => (
            <li key={a.id} className="box">
              <div className="row">
                <strong className="grow">{a.label}</strong>
                {a.needsConfirm && <span className="small-text accent">{tx("يحتاج تأكيد", "Needs confirmation")}</span>}
              </div>
              <bdi dir="ltr" className="mono small-text" title={a.command}>
                {[a.command, ...a.args].join(" ")}
              </bdi>
              {a.envKeys.length > 0 && (
                <p className="muted small-text">
                  {tx("متغيرات البيئة:", "Environment variables:")} <bdi dir="ltr" className="mono">{a.envKeys.join(", ")}</bdi>
                </p>
              )}
              <div className="modal-actions">
                <button type="button" className="btn small" disabled={offline || editing !== null} onClick={() => open(a)}>
                  {tx("تعديل", "Edit")}
                </button>
                {deleting === a.id ? (
                  <>
                    <button
                      type="button"
                      className="btn small danger"
                      disabled={offline}
                      onClick={() => {
                        if (props.send({ type: "acp-agent-delete", id: a.id })) setDeleting(null);
                      }}
                    >
                      {tx("تأكيد الحذف", "Confirm delete")}
                    </button>
                    <button type="button" className="btn small" onClick={() => setDeleting(null)}>
                      {tx("إلغاء", "Cancel")}
                    </button>
                  </>
                ) : (
                  <button type="button" className="btn small danger" disabled={offline} onClick={() => setDeleting(a.id)}>
                    {tx("حذف", "Delete")}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {props.state?.error && editing === null && <p className="form-error" role="alert">{props.state.error}</p>}

      {editing !== null && !confirming && (
        <form
          className="box acp-agent-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!prepared.command.label || !prepared.command.command) return setError(tx("الاسم والأمر مطلوبين.", "Name and command are required."));
            if (prepared.needsConfirm) return setConfirming(true);
            submit();
          }}
        >
          <label className="stack">
            <span>{tx("الاسم", "Name")}</span>
            <input className="input" value={form.label} maxLength={40} onChange={(e) => setForm({ ...form, label: e.target.value })} />
          </label>
          <label className="stack">
            <span>{tx("الأمر (ملف تنفيذي في PATH أو مساره الكامل)", "Command (an executable on PATH, or its full path)")}</span>
            <input className="input mono" dir="ltr" spellCheck={false} value={form.command} placeholder="my-agent" onChange={(e) => setForm({ ...form, command: e.target.value })} />
          </label>
          <label className="stack">
            <span>{tx("الوسائط (وسيط في كل سطر)", "Arguments (one per line)")}</span>
            <textarea className="input mono" dir="ltr" spellCheck={false} rows={3} value={form.args} placeholder="--acp" onChange={(e) => setForm({ ...form, args: e.target.value })} />
          </label>
          <fieldset className="stack">
            <legend>{tx("متغيرات بيئة (اختياري)", "Environment variables (optional)")}</legend>
            {form.env.map((r, i) => (
              <div key={i} className="row">
                <input className="input mono" dir="ltr" spellCheck={false} aria-label={tx("اسم المتغير", "Variable name")} placeholder="NAME" value={r.name} onChange={(e) => setEnv(i, { name: e.target.value })} />
                <input
                  className="input mono grow"
                  dir="ltr"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  aria-label={tx("القيمة", "Value")}
                  placeholder={r.value === null ? tx("القيمة المحفوظة (اكتب لتغييرها)", "Saved value (type to change)") : ""}
                  value={r.value ?? ""}
                  onChange={(e) => setEnv(i, { value: e.target.value })}
                />
                <button type="button" className="btn small" onClick={() => setForm({ ...form, env: form.env.filter((_, j) => j !== i) })}>
                  {tx("إزالة", "Remove")}
                </button>
              </div>
            ))}
            <button type="button" className="btn small" onClick={() => setForm({ ...form, env: [...form.env, { name: "", value: "" }] })}>
              {tx("إضافة متغير", "Add variable")}
            </button>
            <p className="muted small-text">
              {tx(
                "مفاتيح المزوّدين الثانيين (Anthropic وOpenAI) ومتغيرات KECODE_ ما توصل لأي وكيل ACP. القيم ما ترجع للواجهة بعد الحفظ.",
                "Other providers' keys (Anthropic, OpenAI) and KECODE_ variables never reach an ACP agent. Values aren't shown again after saving.",
              )}
            </p>
          </fieldset>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="modal-actions">
            <button type="submit" className="btn small primary" disabled={offline || waiting !== null}>
              {existing ? tx("حفظ التعديل", "Save changes") : tx("إضافة", "Add")}
            </button>
            <button type="button" className="btn small" onClick={close}>
              {tx("إلغاء", "Cancel")}
            </button>
          </div>
        </form>
      )}

      {editing !== null && confirming && (
        <div className="box acp-agent-confirm" role="alertdialog" aria-labelledby="acp-confirm-title">
          <strong id="acp-confirm-title">{tx("تأكيد أمر تشغيل الوكيل", "Confirm the agent's launch command")}</strong>
          <p className="small-text">
            {tx(
              "Kecode بيشغّل هذا الأمر على جهازك بصلاحياتك كل ما بدأت جلسة بهذا الوكيل (وعند فحص المحرّكات). تأكد إنه من مصدر تثق فيه.",
              "Kecode will run this command on your computer with your permissions whenever a session with this agent starts (and when engines are checked). Make sure it comes from a source you trust.",
            )}
          </p>
          <dl className="acp-launch">
            <dt>{tx("الأمر", "Command")}</dt>
            <dd>
              <bdi dir="ltr" className="mono">{prepared.command.command}</bdi>
            </dd>
            <dt>{tx("الوسائط", "Arguments")}</dt>
            <dd>
              {parseArgs(form.args).length ? (
                <ol dir="ltr" className="mono">
                  {parseArgs(form.args).map((a, i) => (
                    <li key={i}>{a}</li>
                  ))}
                </ol>
              ) : (
                tx("بدون", "None")
              )}
            </dd>
            <dt>{tx("متغيرات البيئة", "Environment variables")}</dt>
            <dd>{Object.keys(prepared.command.env).length ? <bdi dir="ltr" className="mono">{Object.keys(prepared.command.env).join(", ")}</bdi> : tx("بدون", "None")}</dd>
          </dl>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="modal-actions">
            <button type="button" className="btn small primary" disabled={offline || waiting !== null} onClick={() => submit(prepared.confirmText)}>
              {tx("أؤكد تشغيل هذا الأمر", "I confirm running this command")}
            </button>
            <button type="button" className="btn small" onClick={() => setConfirming(false)}>
              {tx("رجوع", "Back")}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
