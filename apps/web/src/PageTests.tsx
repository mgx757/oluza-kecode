import { useEffect, useState, useSyncExternalStore } from "react";
import { MAX_TEST_EXPECT, MAX_TEST_NAME, MAX_TEST_TEXT, type ClientCommand, type PageTest, type PageTestDraft, type PageTestStep, type ServerEvent } from "@seework/shared";
import { composerText as tx, serverText } from "./composerLocale";
import { Ms } from "./seework/Ms";

/** اختبارات المتصفح المحفوظة في لوحة المتصفح: تسجيل خطوات المستخدم، وتشغيلها، ونتيجة كل واحد */

export interface PageTestsView {
  scope?: string;
  tests?: PageTest[];
  running?: string | undefined;
  draft?: PageTestDraft | null;
  error?: string | undefined;
  /** صورة الصفحة في آخر تشغيل لكل اختبار، لين تتحدّث الواجهة */
  images: Record<string, string>;
}
const EMPTY: PageTestsView = { images: {} };

class PageTestStore {
  private views = new Map<string, PageTestsView>();
  private listeners = new Set<() => void>();
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  get = (sessionId: string): PageTestsView => this.views.get(sessionId) ?? EMPTY;
  private set(sessionId: string, p: Partial<PageTestsView>) {
    this.views.set(sessionId, { ...this.get(sessionId), ...p });
    for (const l of this.listeners) l();
  }
  handle(e: ServerEvent): boolean {
    if (e.type === "page-tests") {
      // الاختبارات للمشروع: كل محادثاته المفتوحة تتحدّث. الخطأ لصاحب الأمر بس
      const { done } = e;
      for (const id of new Set([e.sessionId, ...[...this.views].filter(([, v]) => v.scope === e.scope).map(([k]) => k)])) {
        const { [done?.id ?? ""]: _, ...images } = this.get(id).images;
        this.set(id, { scope: e.scope, tests: e.tests, running: e.running, ...(id === e.sessionId ? { error: e.error } : {}), ...(done ? { images: done.image ? { ...images, [done.id]: done.image } : images } : {}) });
      }
    }
    else if (e.type === "page-test-draft") this.set(e.sessionId, { ...(e.error ? {} : { draft: e.draft }), error: e.error });
    else return false;
    return true;
  }
}
export const pageTestStore = new PageTestStore();
export const usePageTests = (sessionId: string): PageTestsView => useSyncExternalStore(pageTestStore.subscribe, () => pageTestStore.get(sessionId), () => pageTestStore.get(sessionId));

export function stepLabel(s: PageTestStep): string {
  const on = s.target ? `«${s.target.replace(/^css=/, "")}»` : s.point ? tx(`النقطة ${s.point.x}، ${s.point.y}`, `the point ${s.point.x}, ${s.point.y}`) : "";
  switch (s.action) {
    case "type": return s.text ? tx(`كتابة «${s.text}» في ${on}`, `Type “${s.text}” into ${on}`) : tx(`تفريغ ${on}`, `Clear ${on}`);
    case "select": return tx(`اختيار «${s.text ?? ""}» في ${on}`, `Choose “${s.text ?? ""}” in ${on}`);
    case "press": return tx(`الضغط على مفتاح ${s.text ?? ""}`, `Press ${s.text ?? ""}`);
    case "wait_for": return tx(`انتظار ظهور «${s.text ?? ""}»`, `Wait for “${s.text ?? ""}”`);
    case "hover": return tx(`المرور فوق ${on}`, `Hover over ${on}`);
    case "drag": return tx(`سحب ${on}`, `Drag ${on}`);
    case "scroll": return tx("تمرير الصفحة", "Scroll the page");
    default: return tx(`الضغط على ${on}`, `Click ${on}`);
  }
}

/** وش صار في آخر تشغيل، بكلام المستخدم */
export function resultText(t: Pick<PageTest, "steps" | "expect" | "last">): string {
  const r = t.last;
  if (!r) return tx("لم يُشغّل بعد", "Not run yet");
  if (r.ok) return r.messages.length ? tx("نجح، وفي الصفحة أخطاء", "Passed, with page errors") : tx("نجح", "Passed");
  if (r.step === undefined) return tx("لم تُفتح الصفحة أو لم تكتمل. تأكد أن خادمها يعمل.", "The page didn’t open or finish. Check that its server is running.");
  const step = t.steps[r.step];
  if (step) return tx(`توقف عند الخطوة ${r.step + 1}: ${stepLabel(step)}`, `Stopped at step ${r.step + 1}: ${stepLabel(step)}`);
  return tx(`لم يظهر النص «${t.expect[r.step - t.steps.length] ?? ""}»`, `The text “${t.expect[r.step - t.steps.length] ?? ""}” didn’t show`);
}

/** طلب الإصلاح للوكيل: ينحط في مربع الكتابة، والمستخدم يرسله */
export function fixText(t: PageTest): string {
  const steps = t.steps.map((s, i) => `${i + 1}. ${stepLabel(s)}`).join("\n");
  return [
    tx(`فشل اختبار المتصفح «${t.name}». ابحث عن السبب في الكود وأصلحه، ثم شغّل الاختبار من جديد بأداة page_tests للتأكد. لا تغيّر الاختبار نفسه إلا إذا كان السلوك الجديد مقصودًا.`, `The browser test “${t.name}” failed. Find the cause in the code and fix it, then run the test again with page_tests to confirm. Don’t change the test itself unless the new behaviour is intended.`),
    `${tx("الصفحة", "Page")}: ${t.url}`,
    steps && `${tx("الخطوات", "Steps")}:\n${steps}`,
    t.expect.length ? `${tx("يجب أن يظهر", "Must show")}: ${t.expect.join(" | ")}` : "",
    `${tx("النتيجة", "Result")}: ${resultText(t)}`,
    t.last?.error ? `\`\`\`\n${[t.last.error, ...t.last.messages].join("\n")}\n\`\`\`` : "",
  ].filter(Boolean).join("\n\n");
}

const SKIPPED: Record<PageTestDraft["skipped"][number], () => string> = {
  password: () => tx("لم تُسجّل كلمة المرور. الاختبار يبدأ بدون تسجيل دخول، فاختر صفحة لا تحتاج إليه.", "The password wasn’t recorded. The test starts signed out, so pick a page that doesn’t need a sign-in."),
  drag: () => tx("لم يُسجّل السحب.", "Dragging wasn’t recorded."),
  address: () => tx("لم يُسجّل تغيير العنوان.", "The address change wasn’t recorded."),
};

export function PageTests(props: { sessionId: string; connected: boolean; /** صفحة محلية مفتوحة في اللوحة */ canRecord: boolean; send: (c: ClientCommand) => void; onReport?: ((text: string) => void) | undefined; onClose: () => void }) {
  const { sessionId, connected, send } = props;
  const view = usePageTests(sessionId);
  const [open, setOpen] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  useEffect(() => {
    if (connected) send({ type: "page-tests", sessionId });
  }, [connected, sessionId]); // eslint-disable-line react-hooks/exhaustive-deps
  const { tests = [], running, draft } = view;
  const off = !connected || !!running;
  return (
    <section className="page-tests" aria-label={tx("اختبارات المتصفح", "Browser tests")}>
      <header>
        <h2>{tx("اختبارات المتصفح", "Browser tests")}{tests.length > 0 && <span className="muted"> ({tests.length})</span>}</h2>
        {running
          ? <button type="button" className="btn small" disabled={!connected} onClick={() => send({ type: "page-test-stop", sessionId })}>{tx("إيقاف", "Stop")}</button>
          : tests.length > 1 && <button type="button" className="btn small" disabled={off} onClick={() => send({ type: "page-test-run", sessionId })}>{tx("شغّل الكل", "Run all")}</button>}
        {!draft && <button type="button" className="btn small primary" disabled={off || !props.canRecord} title={props.canRecord ? undefined : tx("افتح صفحة تعمل على جهازك أولاً", "Open a page that runs on this computer first")} onClick={() => send({ type: "page-test-record", sessionId, on: true })}>{tx("سجّل اختباراً", "Record a test")}</button>}
        <button type="button" className="icon-btn small" aria-label={tx("إغلاق الاختبارات", "Close tests")} onClick={props.onClose}><Ms n="close" className="text-icon-md" /></button>
      </header>
      {view.error && <p className="page-tests-error" role="alert">{serverText(view.error)}</p>}
      {draft && !draft.on && <SaveForm key={draft.steps.length} draft={draft} connected={connected} onSave={(name, expect) => send({ type: "page-test-save", sessionId, name, expect })} onDrop={() => send({ type: "page-test-drop", sessionId })} />}
      {view.tests && !tests.length && !draft && <p className="muted">{tx("سجّل ما تفعله في الصفحة مرة واحدة، ثم أعد تشغيله بعد كل تعديل للتأكد من أن شيئاً لم يتعطل.", "Record what you do on the page once, then run it again after every change to check that nothing broke.")}</p>}
      <ul>
        {tests.map((t) => (
          <li key={t.id}>
            <div className="page-test-row">
              <span className={`page-test-dot ${running === t.id ? "run" : !t.last ? "" : t.last.ok ? "ok" : "bad"}`} aria-hidden="true" />
              <button type="button" className="page-test-name" aria-expanded={open === t.id} onClick={() => setOpen(open === t.id ? null : t.id)}>
                <strong dir="auto">{t.name}</strong>
                <small className="muted">{running === t.id ? tx("يعمل الآن…", "Running…") : resultText(t)}</small>
              </button>
              {t.last && !t.last.ok && props.onReport && <button type="button" className="btn small" disabled={off} onClick={() => props.onReport!(fixText(t))}>{tx("أصلحه", "Fix it")}</button>}
              <button type="button" className="btn small" disabled={off} onClick={() => send({ type: "page-test-run", sessionId, ids: [t.id] })}>{tx("شغّل", "Run")}</button>
            </div>
            {open === t.id && (
              <div className="page-test-more">
                <p dir="ltr" className="mono">{t.url}</p>
                <ol>{t.steps.map((s, i) => <li key={i} data-bad={(t.last && !t.last.ok && t.last.step === i) || undefined}>{stepLabel(s)}</li>)}</ol>
                {t.expect.length > 0 && <p>{tx("يجب أن يظهر: ", "Must show: ")}{t.expect.map((e) => `«${e}»`).join(tx("، ", ", "))}</p>}
                {t.last && (t.last.error || t.last.messages.length > 0) && <pre dir="ltr">{[...(t.last.error ? [t.last.error] : []), ...t.last.messages].join("\n")}</pre>}
                {view.images[t.id] && <img src={`data:image/jpeg;base64,${view.images[t.id]}`} alt={tx("الصفحة في آخر تشغيل", "The page in the last run")} />}
                <div className="row">
                  {deleting === t.id
                    ? <><button type="button" className="btn small danger" disabled={off} onClick={() => { setDeleting(null); send({ type: "page-test-delete", sessionId, id: t.id }); }}>{tx("تأكيد الحذف", "Confirm delete")}</button><button type="button" className="btn small" onClick={() => setDeleting(null)}>{tx("إلغاء", "Cancel")}</button></>
                    : <button type="button" className="btn small danger" disabled={off} onClick={() => setDeleting(t.id)}>{tx("حذف", "Delete")}</button>}
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** شريط التسجيل: يبان فوق الصفحة حتى لو قائمة الاختبارات مقفولة */
export function RecordingBar({ sessionId, connected, send }: { sessionId: string; connected: boolean; send: (c: ClientCommand) => void }) {
  const { draft } = usePageTests(sessionId);
  if (!draft?.on) return null;
  const last = draft.steps.at(-1);
  return (
    <div className="browser-note page-test-rec" role="status">
      <i aria-hidden="true" />
      <span>{last ? tx(`جارٍ التسجيل (${draft.steps.length}): ${stepLabel(last)}`, `Recording (${draft.steps.length}): ${stepLabel(last)}`) : tx("جارٍ التسجيل. استخدم الصفحة كما يستخدمها الزائر.", "Recording. Use the page as a visitor would.")}</span>
      <button type="button" className="btn small" disabled={!connected} onClick={() => send({ type: "page-test-record", sessionId, on: false })}>{tx("إنهاء التسجيل", "Finish")}</button>
    </div>
  );
}

/** نص ما ينحفظ كامل يخلي الاختبار ينجح وهو ما تأكد منه: نقول قبل الحفظ */
export function expectProblem(wanted: readonly string[]): string | null {
  if (wanted.length > MAX_TEST_EXPECT) return tx(`أقصى عدد ${MAX_TEST_EXPECT} نصوص. احذف ما لا تحتاجه.`, `Up to ${MAX_TEST_EXPECT} texts. Remove the ones you don’t need.`);
  return wanted.some((t) => t.length > MAX_TEST_TEXT) ? tx(`أقصى طول للنص الواحد ${MAX_TEST_TEXT} حرف.`, `Each text can have up to ${MAX_TEST_TEXT} characters.`) : null;
}

function SaveForm({ draft, connected, onSave, onDrop }: { draft: PageTestDraft; connected: boolean; onSave: (name: string, expect: string[]) => void; onDrop: () => void }) {
  const [name, setName] = useState("");
  const [expect, setExpect] = useState("");
  const wanted = expect.split("\n").map((x) => x.trim()).filter(Boolean);
  const problem = expectProblem(wanted);
  return (
    <form className="page-test-save" onSubmit={(e) => { e.preventDefault(); if (name.trim() && !problem) onSave(name.trim(), wanted); }}>
      <ol>{draft.steps.map((s, i) => <li key={i}>{stepLabel(s)}</li>)}</ol>
      {!draft.steps.length && <p className="muted">{tx("لم تُسجّل خطوات. سيتأكد الاختبار من فتح الصفحة وظهور النص فقط.", "No steps were recorded. The test will only check that the page opens and shows the text.")}</p>}
      {draft.skipped.map((k) => <p key={k} className="page-tests-error">{SKIPPED[k]()}</p>)}
      <label className="stack"><span>{tx("اسم الاختبار", "Test name")}</span><input className="input" autoFocus dir={name ? "auto" : undefined} maxLength={MAX_TEST_NAME} value={name} onChange={(e) => setName(e.target.value)} /></label>
      <label className="stack"><span>{tx("نص يجب أن يظهر في النهاية (كل نص في سطر)", "Text that must show at the end (one per line)")}</span><textarea className="input" rows={2} dir={expect ? "auto" : undefined} value={expect} aria-invalid={!!problem} onChange={(e) => setExpect(e.target.value)} /></label>
      {problem && <p className="page-tests-error" role="alert">{problem}</p>}
      <div className="row">
        <button type="submit" className="btn small primary" disabled={!connected || !name.trim() || !!problem || (!draft.steps.length && !wanted.length)}>{tx("احفظ الاختبار", "Save the test")}</button>
        <button type="button" className="btn small" disabled={!connected} onClick={onDrop}>{tx("تجاهل التسجيل", "Discard")}</button>
      </div>
    </form>
  );
}
