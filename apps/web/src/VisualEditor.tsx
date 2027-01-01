import { useEffect, useRef } from "react";
import { fourSides, MAX_VISUAL_TEXT, shortSides, targetsKey, toHex, visualValue, type BrowserElement, type ClientCommand, type VisualEdit, type VisualProp, type VisualTarget } from "@seework/shared";
import { browserStore, nextRequest, type VisualView } from "./browserStore";
import { composerText as tx, serverText } from "./composerLocale";

/** المحرر البصري في بطاقة العنصر: التغيير يظهر في الصفحة فوراً، ومكان حفظه يظهر قبل ما ينحفظ */

export const EMPTY_EDIT: VisualEdit = { styles: {} };
export const hasEdit = (e: VisualEdit) => e.text !== undefined || Object.keys(e.styles).length > 0;

const NAMES: Record<VisualProp | "text", () => string> = {
  text: () => tx("النص", "Text"),
  color: () => tx("لون النص", "Text colour"),
  "background-color": () => tx("الخلفية", "Background"),
  "font-size": () => tx("حجم الخط", "Font size"),
  "font-weight": () => tx("سماكة الخط", "Font weight"),
  padding: () => tx("المسافة الداخلية", "Padding"),
  margin: () => tx("المسافة الخارجية", "Margin"),
  "border-radius": () => tx("استدارة الزوايا", "Corner radius"),
};

/** سبب إن التغيير يحتاج الوكيل */
const whyText = (t: VisualTarget) =>
  t.why === "many" ? tx("مكتوب في أكثر من مكان", "written in more than one place")
  : t.why === "complex" ? tx("يعتمد على متغير أو كود مركّب", "depends on a variable or more complex code")
  : tx("ليس مكتوباً في ملفات المشروع", "not written in the project's files");

/** طلب للوكيل بالتغييرات: من القيمة الحالية إلى الجديدة */
export function visualRequest(el: BrowserElement, edit: VisualEdit, only?: readonly VisualTarget[]): string {
  const wanted = (what: VisualTarget["what"]) => !only || only.some((t) => t.what === what && !t.file);
  const lines = [
    ...(edit.text !== undefined && wanted("text") ? [`- text: ${JSON.stringify(el.visual?.text ?? "")} -> ${JSON.stringify(edit.text)}`] : []),
    ...Object.entries(edit.styles).filter(([k]) => wanted(k as VisualProp)).map(([k, v]) => `- ${k}: ${el.visual?.styles[k as VisualProp] ?? "?"} -> ${v}`),
  ];
  return `${tx("عدّل هذا العنصر في الكود كما جرّبته في الصفحة، بأسلوب المشروع نفسه (متغيراته وأصنافه):", "Change this element in the code the way I tried it on the page, in the project's own style (its variables and classes):")}\n${lines.join("\n")}\n`;
}

const px = (v: string) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? String(Math.round(n * 10) / 10) : "0";
};

export function VisualEditor(props: { sessionId: string; el: BrowserElement; view: VisualView; connected: boolean; send: (c: ClientCommand) => void; onAsk: (request: string) => void; onBack: () => void }) {
  const { sessionId, el, view, connected, send } = props;
  const { edit } = view;
  const now = el.visual!;
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  useEffect(() => {
    if (view.relook !== "needed" || !connected) return;
    const req = nextRequest();
    browserStore.patch(sessionId, { visual: { ...view, relook: "asked", req } });
    send({ type: "browser-visual", sessionId, edit: view.edit, req });
  }, [view.relook, connected]); // eslint-disable-line react-hooks/exhaustive-deps

  const apply = (next: VisualEdit) => {
    // الحفظ ممكن كتب في الملفات: تعديل جديد الحين يضيّع رده والتراجع عنه
    if (view.busy) return;
    clearTimeout(timer.current);
    const req = nextRequest();
    browserStore.patch(sessionId, { visual: { ...(view.undo ? { undo: view.undo } : {}), edit: next, req } });
    send({ type: "browser-act", sessionId, act: { kind: "style", edit: hasEdit(next) ? next : null } });
    // مكان الحفظ يبحث في ملفات المشروع: بعد ما يهدأ التعديل
    if (hasEdit(next)) timer.current = setTimeout(() => send({ type: "browser-visual", sessionId, edit: next, req }), 400);
  };
  const setStyle = (prop: VisualProp, raw: string) => {
    const value = visualValue(prop, raw);
    if (value === null) return;
    const { [prop]: _, ...rest } = edit.styles;
    // رجع لقيمته الأصلية: ما هو تعديل
    // لون شفاف ونفسه بدون شفافية لونان مختلفان
    const same = value === now.styles[prop] || (!/^rgba|\//.test(now.styles[prop]) && toHex(now.styles[prop]) !== null && toHex(now.styles[prop]) === value) || value === shortSides(fourSides(now.styles[prop]));
    apply({ ...edit, styles: same ? rest : { ...rest, [prop]: value } });
  };
  const setText = (text: string) => {
    const { text: _, ...rest } = edit;
    apply(text === now.text ? rest : { ...rest, text });
  };
  const value = (prop: VisualProp) => edit.styles[prop] ?? now.styles[prop];
  const color = (prop: "color" | "background-color") => (
    <label>
      <span>{NAMES[prop]()}</span>
      <input type="color" value={toHex(value(prop)) ?? "#ffffff"} onChange={(e) => setStyle(prop, e.target.value)} />
    </label>
  );
  const size = (prop: "font-size" | "border-radius", max: number) => (
    <label>
      <span>{NAMES[prop]()}</span>
      <input type="number" min={0} max={max} dir="ltr" value={px(value(prop))} onChange={(e) => setStyle(prop, `${e.target.value}px`)} />
    </label>
  );
  const sides = (prop: "padding" | "margin") => {
    const four = fourSides(value(prop));
    const names = [tx("أعلى", "Top"), tx("يمين", "Right"), tx("أسفل", "Bottom"), tx("يسار", "Left")];
    return (
      <fieldset>
        <legend>{NAMES[prop]()}</legend>
        {four.map((v, i) => (
          <label key={i}>
            <span>{names[i]}</span>
            <input type="number" min={prop === "margin" ? -500 : 0} max={500} dir="ltr" value={px(v)} onChange={(e) => setStyle(prop, shortSides(four.map((x, k) => `${k === i ? e.target.value : px(x)}px`) as [string, string, string, string]))} />
          </label>
        ))}
      </fieldset>
    );
  };
  const targets = view.targets ?? [];
  const direct = targets.filter((t) => t.file);
  const rest = targets.filter((t) => !t.file);
  const changed = hasEdit(edit);
  const run = (cmd: { save: string } | { undo: true }) => {
    const req = nextRequest();
    browserStore.patch(sessionId, { visual: { ...view, req, busy: true, error: undefined } });
    send({ type: "browser-visual", sessionId, req, ...("save" in cmd ? { edit, save: cmd.save } : { undo: true }) });
  };
  const weight = Math.round(Number(value("font-weight")) / 100) * 100 || 400;
  return (
    <>
      <div className="visual-fields" aria-busy={!!view.busy}>
        {now.text !== undefined && (
          <label className="wide">
            <span>{NAMES.text()}</span>
            <input type="text" dir="auto" maxLength={MAX_VISUAL_TEXT} value={edit.text ?? now.text} onChange={(e) => setText(e.target.value)} />
          </label>
        )}
        {color("color")}
        {color("background-color")}
        {size("font-size", 200)}
        <label>
          <span>{NAMES["font-weight"]()}</span>
          <select dir="ltr" value={weight} onChange={(e) => setStyle("font-weight", e.target.value)}>{[100, 200, 300, 400, 500, 600, 700, 800, 900].map((n) => <option key={n} value={n}>{n}</option>)}</select>
        </label>
        {size("border-radius", 500)}
        {sides("padding")}
        {sides("margin")}
      </div>
      {targets.length > 0 && (
        <ul className="visual-targets" aria-label={tx("أماكن الحفظ", "Where it's saved")}>
          {targets.map((t) => (
            <li key={t.what}>
              <strong>{NAMES[t.what]()}</strong>
              {t.file ? <bdi dir="ltr" className="mono">{t.file}:{t.line}</bdi> : <span className="muted">{tx("يحتاج إلى الوكيل: ", "Needs the agent: ")}{whyText(t)}</span>}
              {t.file && (t.count ?? 1) > 1 && <span className="visual-many">{tx(`يغيّر ${t.count} عناصر في الصفحة (${"\u2066"}${t.selector}${"\u2069"})`, `Changes ${t.count} elements on the page (${t.selector})`)}</span>}
            </li>
          ))}
        </ul>
      )}
      {view.error && <p className="browser-card-note" role="alert">{serverText(view.error)}</p>}
      {view.undo && !view.error && (!changed || (view.targets && !direct.length)) && <p className="browser-card-note" role="status">{changed ? tx("حُفظ الباقي في الكود. هذه التعديلات تحتاج إلى الوكيل.", "The rest is saved to the code. These changes need the agent.") : tx("حُفظ في الكود.", "Saved to the code.")}</p>}
      <footer className="browser-dialog-actions">
        {changed && <button type="button" className="btn small primary" disabled={!direct.length || view.busy || !connected} onClick={() => run({ save: targetsKey(targets) })}>{view.busy ? tx("جارٍ الحفظ…", "Saving…") : tx("احفظ في الكود", "Save to the code")}</button>}
        {changed && (rest.length > 0 || !view.targets) && <button type="button" className={`btn small ${view.targets && !direct.length ? "primary" : ""}`} disabled={!view.targets && !view.error} onClick={() => props.onAsk(visualRequest(el, edit, view.targets))}>{tx("اطلبه من الوكيل", "Ask the agent")}</button>}
        {!changed && view.undo && <button type="button" className="btn small" disabled={view.busy || !connected} onClick={() => run({ undo: true })}>{tx("تراجع", "Undo")}</button>}
        {changed && <button type="button" className="btn small" disabled={view.busy} onClick={() => apply(EMPTY_EDIT)}>{tx("أعد الشكل الأصلي", "Reset")}</button>}
        <button type="button" className="btn small" onClick={props.onBack}>{tx("رجوع", "Back")}</button>
      </footer>
    </>
  );
}
