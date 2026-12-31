import { ENGINES, type ClientCommand, type Engine, type Preferences, type TaskKind } from "@seework/shared";
import { composerText as tx } from "./composerLocale";

const label = (engine: Engine) => ENGINES.find((e) => e.id === engine)?.label ?? engine;

export function kindLabel(kind: TaskKind): string {
  switch (kind) {
    case "fix": return tx("إصلاح", "Fixes");
    case "feature": return tx("ميزات", "Features");
    case "refactor": return tx("ترتيب الكود", "Refactoring");
    case "tests": return tx("اختبارات", "Tests");
    case "docs": return tx("توثيق", "Docs");
    case "question": return tx("أسئلة", "Questions");
  }
}

/** تحت مربع الكتابة بعد اختيار يدوي: زر الرجوع للتلقائي */
export function AutoEngineReset(props: { onAuto: () => void }) {
  return (
    <p className="muted small-text auto-engine-note">
      <button type="button" className="link-btn" onClick={props.onAuto}>{tx("استعادة اختيار المحرّك التلقائي", "Go back to choosing the engine automatically")}</button>
    </p>
  );
}

/** اختيار المحرّك تلقائياً، والحَكَم: الاثنين مطفيين من البداية */
export function EngineChoiceSection(props: { preferences?: Preferences | null; engines: Engine[]; connected: boolean; send: (cmd: ClientCommand) => void }) {
  const p = props.preferences;
  const off = !props.connected || !p;
  const judge = p?.judgeEngine ?? "";
  // محرّك الحَكَم يبقى في القائمة حتى لو مو جاهز الحين
  const choices = judge && !props.engines.includes(judge) ? [judge, ...props.engines] : props.engines;
  return (
    <section aria-labelledby="set-engine-choice" className="field">
      <h3 id="set-engine-choice">{tx("اختيار المحرّك", "Choosing the engine")}</h3>
      <label className="check-row">
        <input type="checkbox" checked={p?.autoEngine ?? false} disabled={off} onChange={(e) => props.send({ type: "set-preference", key: "autoEngine", value: e.target.checked })} />
        {tx("اختر المحرّك تلقائياً حسب نتائج محرّكاتي", "Choose the engine automatically from my engines' results")}
      </label>
      <label className="check-row">
        {tx("الحَكَم: محرّك يقارن المحاولات المتوازية", "Judge: an engine that compares parallel attempts")}
        <select className="input judge-select" value={judge} disabled={off} onChange={(e) => props.send({ type: "set-preference", key: "judgeEngine", value: e.target.value as Engine | "" })}>
          <option value="">{tx("متوقف", "Off")}</option>
          {choices.map((e) => <option key={e} value={e}>{label(e)}</option>)}
        </select>
      </label>
    </section>
  );
}
