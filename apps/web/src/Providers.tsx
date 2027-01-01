import { useEffect, useRef, useState } from "react";
import { modelFit, type ClientCommand, type EngineState, type ModelProvider, type ProviderModel } from "@seework/shared";
import { composerText as tx, serverText } from "./composerLocale";
import { EXTERNAL_REL, externalHref } from "./safeUrl";
import { openAgents } from "./settingsNav";

export interface ProvidersState {
  providers: ModelProvider[];
  error?: string;
  savedId?: string;
  at: number;
}

const KEY_PAGES: Record<string, string> = { openrouter: "https://openrouter.ai/settings/keys", groq: "https://console.groq.com/keys" };
/** نماذج نعرضها بالاسم؛ الباقي في قائمة النماذج بالبحث */
const SHOWN_MODELS = 40;

/** غير المحمّل: الرقم أقصى ما يدعمه، والفعلي ينعرف لما يتحمّل */
const contextText = (n: number, max: boolean) => {
  const k = Math.max(1, Math.round(n / 1024));
  return max ? tx(`سياق حتى ${k} ألف`, `Up to ${k}K context`) : tx(`سياق ${k} ألف`, `${k}K context`);
};

/** سطر الحالة: كم نموذجاً، وكم منها مجاني */
export function providerSummary(p: ModelProvider): string {
  if (p.state === "checking") return tx("جارٍ الفحص…", "Checking…");
  if (p.state === "error") return tx("لا يعمل", "Not working");
  if (p.state === "off") return p.kind === "local" ? tx("غير مشغّل", "Not running") : tx("بدون مفتاح", "No key");
  const n = p.models.length;
  if (!n) return tx("يعمل، وليس فيه نماذج", "Running, with no models");
  const free = p.models.filter((m) => m.free).length;
  return free ? tx(`${n} نموذجاً، منها ${free} مجانية`, `${n} models, ${free} free`) : tx(n === 1 ? "نموذج واحد" : n === 2 ? "نموذجان" : n <= 10 ? `${n} نماذج` : `${n} نموذجاً`, n === 1 ? "1 model" : `${n} models`);
}

/** وصف النموذج: يصلح وكيلاً أو للمهام الخفيفة، وسببه */
export function fitText(m: ProviderModel): string {
  const fit = modelFit(m);
  if (fit === "agent") return tx("يصلح وكيلاً", "Works as an agent");
  if (fit === "light") return m.tools === false ? tx("للمهام الخفيفة: لا يستخدم الأدوات", "Light tasks only: no tool use") : tx("للمهام الخفيفة: سياقه قصير", "Light tasks only: short context");
  return "";
}

function Models(props: { models: ProviderModel[] }) {
  return (
    <details className="provider-models">
      <summary>{tx("النماذج", "Models")}</summary>
      <ul>
        {props.models.slice(0, SHOWN_MODELS).map((m) => (
          <li key={m.id}>
            <bdi dir="ltr" title={m.id}>{m.name}</bdi>
            <span className="muted small-text">{[m.context ? contextText(m.context, m.loaded === false) : "", m.loaded === false ? tx("غير محمّل", "Not loaded") : "", fitText(m)].filter(Boolean).join(" · ")}</span>
          </li>
        ))}
      </ul>
      {props.models.length > SHOWN_MODELS && <p className="muted small-text">{tx("البقية تجدها بالبحث في قائمة النماذج داخل المحادثة.", "Find the rest by searching the model list in a chat.")}</p>}
    </details>
  );
}

type Form = { id?: string; name: string; baseUrl: string; key: string };

/** مزوّدو النماذج: مفاتيح الخدمات، والخوادم على الجهاز، وأي خادم متوافق مع واجهة OpenAI. المفتاح يروح للخادم مرة وحدة وما يرجع */
export function ProvidersSection(props: { state: ProvidersState | null; openCode?: EngineState | undefined; connected: boolean; send: (cmd: ClientCommand) => boolean }) {
  const { connected, send } = props;
  const [keys, setKeys] = useState<Record<string, string>>({});
  /** خدمة محفوظ مفتاحها ويبي يبدّله */
  const [changing, setChanging] = useState<string | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  /** وقت آخر طلب ننتظر رده: خطأ أقدم منه ما يخصه */
  const [asked, setAsked] = useState<number | null>(null);
  /** نموذج الخادم كما أُرسل: تغيّر بعدها = ما ينقفل */
  const sent = useRef<Form | null>(null);
  const list = props.state?.providers ?? [];
  const error = props.state?.error && (asked === null || props.state.at >= asked) ? props.state.error : null;

  useEffect(() => {
    if (connected) send({ type: "providers-check" });
  }, [connected]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (asked === null || !props.state?.savedId || props.state.at < asked) return;
    // نمسح اللي انحفظ بس: المستخدم ممكن يكون بدأ يكتب في خانة ثانية
    const id = props.state.savedId;
    setForm((f) => (f === sent.current ? null : f));
    setChanging((c) => (c === id ? null : c));
    setKeys(({ [id]: _, ...rest }) => rest);
    setAsked(null);
  }, [props.state]); // eslint-disable-line react-hooks/exhaustive-deps

  const ask = (cmd: ClientCommand) => {
    if (send(cmd)) setAsked(Date.now());
  };
  const keyNote = tx("الأوامر التي يشغّلها الوكيل في محادثات OpenCode يمكنها رؤية المفتاح", "Commands the agent runs in OpenCode chats can see this key");

  const removal = (p: ModelProvider, label: string) =>
    deleting === p.id ? (
      <>
        <button type="button" className="btn small danger" disabled={!connected} onClick={() => { ask({ type: "provider-delete", id: p.id }); setDeleting(null); }}>{tx("تأكيد الحذف", "Confirm delete")}</button>
        <button type="button" className="btn small" onClick={() => setDeleting(null)}>{tx("إلغاء", "Cancel")}</button>
      </>
    ) : <button type="button" className="btn small danger" disabled={!connected} onClick={() => setDeleting(p.id)}>{label}</button>;

  const head = (p: ModelProvider) => (
    <div className="row">
      <strong><bdi>{p.name}</bdi></strong>
      <span className={`small-text push ${p.state === "ok" ? "" : "muted"}`}>{providerSummary(p)}</span>
    </div>
  );
  const problem = (p: ModelProvider) => p.error && <p className="form-error" role="alert">{serverText(p.error)}</p>;

  return (
    <section aria-labelledby="set-providers" className="field providers">
      <div className="row">
        <p id="set-providers" className="muted small-text grow">{tx("تظهر نماذجها في قائمة نماذج محرّك HUOM ومحرّك OpenCode داخل المحادثة.", "Their models appear in the HUOM and OpenCode model lists in a chat.")}</p>
        <button type="button" className="btn small" disabled={!connected} onClick={() => send({ type: "providers-check" })}>{tx("إعادة الفحص", "Check again")}</button>
      </div>
      {props.openCode && props.openCode !== "ready" && (
        <div className="row box">
          <span className="grow">{tx("تعمل هذه النماذج بمحرّك HUOM. لتشغيلها بـ OpenCode أيضاً، جهّزه أولاً.", "These models work with the HUOM engine. To run them with OpenCode too, set it up first.")}</span>
          <button type="button" className="btn small" onClick={() => openAgents("opencode")}>{tx("إعداد OpenCode", "Set up OpenCode")}</button>
        </div>
      )}

      <h3>{tx("خدمات بمفتاح", "Services with a key")}</h3>
      <ul className="trust-entries">
        {list.filter((p) => p.kind === "cloud").map((p) => (
          <li key={p.id} className="box">
            {head(p)}
            {p.id === "groq" && <p className="muted small-text">{tx("خطته المجانية محدودة بعدد قليل من التوكنات في الدقيقة، وقد لا تكفي وكيلاً.", "Its free plan allows few tokens per minute, which may not be enough for an agent.")}</p>}
            {problem(p)}
            {(!p.keySaved || changing === p.id) ? (
              <form className="row key-row" onSubmit={(e) => { e.preventDefault(); const key = keys[p.id]?.trim(); if (key) ask({ type: "provider-save", id: p.id, key }); }}>
                <input className="input mono grow" type="password" autoComplete="off" spellCheck={false} dir="ltr" title={keyNote} aria-label={tx(`مفتاح ${p.name}`, `${p.name} key`)} placeholder={tx(`مفتاح ${p.name}`, `${p.name} key`)} value={keys[p.id] ?? ""} onChange={(e) => setKeys({ ...keys, [p.id]: e.target.value })} />
                <button type="submit" className="btn small primary" disabled={!connected || !keys[p.id]?.trim()}>{tx("حفظ المفتاح", "Save key")}</button>
                {changing === p.id ? <button type="button" className="btn small" onClick={() => setChanging(null)}>{tx("إلغاء", "Cancel")}</button>
                  : KEY_PAGES[p.id] && <a className="small-text underline" href={externalHref(KEY_PAGES[p.id]!)} target="_blank" rel={EXTERNAL_REL}>{tx("أنشئ مفتاحاً", "Create a key")}</a>}
              </form>
            ) : (
              <div className="modal-actions">
                <button type="button" className="btn small" disabled={!connected} onClick={() => setChanging(p.id)}>{tx("تغيير المفتاح", "Change key")}</button>
                {removal(p, tx("حذف المفتاح", "Delete key"))}
              </div>
            )}
          </li>
        ))}
      </ul>

      <h3>{tx("على هذا الجهاز", "On this computer")}</h3>
      <p className="muted small-text">{tx("حمّل النموذج بسياق 32 ألف توكن أو أكثر قبل أن تستخدمه وكيلاً.", "Load a model with 32K tokens of context or more before you use it as an agent.")}</p>
      <ul className="trust-entries">
        {list.filter((p) => p.kind === "local").map((p) => (
          <li key={p.id} className="box">
            {head(p)}
            {p.models.length > 0 && <Models models={p.models} />}
          </li>
        ))}
      </ul>

      <div className="row">
        <h3>{tx("خوادم أخرى", "Other servers")}</h3>
        {!form && <button type="button" className="btn small push" disabled={!connected} onClick={() => setForm({ name: "", baseUrl: "", key: "" })}>{tx("إضافة خادم", "Add server")}</button>}
      </div>
      <p className="muted small-text">{tx("أي خادم متوافق مع واجهة OpenAI.", "Any server compatible with the OpenAI API.")}</p>
      <ul className="trust-entries">
        {list.filter((p) => p.kind === "custom" && p.id !== form?.id).map((p) => (
          <li key={p.id} className="box">
            {head(p)}
            <bdi dir="ltr" className="mono small-text">{p.baseUrl}</bdi>
            {problem(p)}
            {p.models.length > 0 && <Models models={p.models} />}
            <div className="modal-actions">
              <button type="button" className="btn small" disabled={!connected || !!form} onClick={() => setForm({ id: p.id, name: p.name, baseUrl: p.baseUrl ?? "", key: "" })}>{tx("تعديل", "Edit")}</button>
              {removal(p, tx("حذف", "Delete"))}
            </div>
          </li>
        ))}
      </ul>
      {form && (
        <form className="box acp-agent-form" onSubmit={(e) => {
          e.preventDefault();
          const key = form.key.trim();
          sent.current = form;
          ask({ type: "provider-save", ...(form.id ? { id: form.id } : {}), name: form.name, baseUrl: form.baseUrl, ...(key ? { key } : {}) });
        }}>
          <label className="stack">
            <span>{tx("الاسم", "Name")}</span>
            <input className="input" value={form.name} maxLength={40} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </label>
          <label className="stack">
            <span>{tx("العنوان", "Address")}</span>
            <input className="input mono" dir="ltr" spellCheck={false} placeholder="http://127.0.0.1:8000/v1" value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} />
          </label>
          <label className="stack">
            <span>{tx("المفتاح (اختياري)", "Key (optional)")}</span>
            <input className="input mono" type="password" autoComplete="off" spellCheck={false} dir="ltr" title={keyNote} placeholder={form.id && list.find((p) => p.id === form.id)?.keySaved ? tx("محفوظ. اكتب لتغييره", "Saved. Type to change it") : ""} value={form.key} onChange={(e) => setForm({ ...form, key: e.target.value })} />
          </label>
          <div className="modal-actions">
            <button type="submit" className="btn small primary" disabled={!connected || !form.name.trim() || !form.baseUrl.trim()}>{form.id ? tx("حفظ التعديل", "Save changes") : tx("إضافة", "Add")}</button>
            <button type="button" className="btn small" onClick={() => setForm(null)}>{tx("إلغاء", "Cancel")}</button>
          </div>
        </form>
      )}
      {error && <p className="form-error" role="alert">{serverText(error)}</p>}
    </section>
  );
}
