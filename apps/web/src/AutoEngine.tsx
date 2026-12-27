import { ENGINES, type ClientCommand, type Engine, type Preferences, type TaskKind } from "@seework/shared";
import type { AutoPick } from "./pickEngine";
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

/** ليش هذا المحرّك، بجملة وحدة */
export function autoPickText(p: AutoPick): string {
  const name = label(p.engine);
  if (p.why === "few") return tx(`تلقائي: ${name}. النتائج لسه ما تكفي للمقارنة، فهذا محرّكك المعتاد.`, `Auto: ${name}. There aren't enough results to compare yet, so this is your usual engine.`);
  const where = p.kind ? tx(` في «${kindLabel(p.kind)}»`, ` for ${kindLabel(p.kind).toLowerCase()}`) : "";
  if (p.why === "close") return tx(`تلقائي: ${name}. النتائج متقاربة${where}، فهذا محرّكك المعتاد.`, `Auto: ${name}. Results are close${where}, so this is your usual engine.`);
  if (p.why === "checks") return tx(`تلقائي: ${name}. نجحت فحوصه من أول مرة ${p.n} من ${p.of}${where}.`, `Auto: ${name}. Its checks passed first time in ${p.n} of ${p.of}${where}.`);
  return tx(`تلقائي: ${name}. خلص بدون خطأ ${p.n} من ${p.of}${where}.`, `Auto: ${name}. It finished without errors in ${p.n} of ${p.of}${where}.`);
}

/** سطر تحت مربع الكتابة: وش اختار SeeWork وليش، أو زر الرجوع للتلقائي بعد اختيار يدوي */
export function AutoEngineNote(props: { pick: AutoPick | null; onAuto: () => void }) {
  return (
    <p className="muted small-text auto-engine-note" role="status">
      {props.pick ? autoPickText(props.pick) : (
        <button type="button" className="link-btn" onClick={props.onAuto}>{tx("رجّع اختيار المحرّك التلقائي", "Go back to choosing the engine automatically")}</button>
      )}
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
      <p className="muted small-text">{tx("يقارن آخر 30 يوم في نفس نوع المهمة، ويبقى على محرّكك المعتاد لو النتائج قليلة أو متقاربة. تقدر تغيّره قبل الإرسال.", "Compares the last 30 days for the same type of task, and keeps your usual engine when results are few or close. You can change it before sending.")}</p>
      <label className="check-row">
        {tx("الحَكَم: محرّك يقارن المحاولات المتوازية", "Judge: an engine that compares parallel attempts")}
        <select className="input judge-select" value={judge} disabled={off} onChange={(e) => props.send({ type: "set-preference", key: "judgeEngine", value: e.target.value as Engine | "" })}>
          <option value="">{tx("متوقف", "Off")}</option>
          {choices.map((e) => <option key={e} value={e}>{label(e)}</option>)}
        </select>
      </label>
      <p className="muted small-text">{tx("يطلع زر «اسأل الحَكَم» في مقارنة المحاولات. كل سؤال يستهلك رسالة من اشتراكك، والقرار يبقى لك.", "Adds an “Ask the judge” button when you compare attempts. Each question uses one message from your plan, and the decision stays yours.")}</p>
    </section>
  );
}
