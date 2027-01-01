import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { MAX_PAGE_TESTS, MAX_TEST_EXPECT, MAX_TEST_NAME, MAX_TEST_STEPS, MAX_TEST_TEXT, type PageTest, type PageTestDraft, type PageTestResult, type PageTestStep } from "@seework/shared";
import { capturePreview, previewUrlProblem } from "./agentPreview.js";
import { STEP_ACTIONS } from "./agentPreviewSteps.js";
import { atomicWriteFileSync } from "./atomic.js";
import { userDataDir } from "./datadir.js";
import { redactSecrets, scope as logScope } from "./log.js";

/**
 * اختبارات المتصفح المحفوظة لكل مشروع، في مجلد بيانات SeeWork: المستخدم يسجّلها من لوحة المتصفح، أو يحفظها الوكيل.
 * كل تشغيل في متصفح خلفية بملف تعريف جديد، فما يعتمد على دخول المستخدم ولا على تشغيل قبله. الصفحات المحلية بس.
 */
const log = logScope("server");

export class PageTestError extends Error {}

const fileFor = (scope: string) => path.join(userDataDir(), "page-tests", `${scope}.json`);
const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

export function readPageTests(scope: string): PageTest[] {
  try {
    const raw = JSON.parse(readFileSync(fileFor(scope), "utf8")) as { tests?: unknown };
    return Array.isArray(raw.tests) ? raw.tests.filter((t): t is PageTest => typeof t?.id === "string" && typeof t.name === "string" && typeof t.url === "string" && !previewUrlProblem(t.url) && Array.isArray(t.steps) && Array.isArray(t.expect)) : [];
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") log.warn("تعذّرت قراءة اختبارات المتصفح", { err });
    return [];
  }
}
function write(scope: string, dir: string, tests: PageTest[]) {
  mkdirSync(path.dirname(fileFor(scope)), { recursive: true });
  atomicWriteFileSync(fileFor(scope), JSON.stringify({ v: 1, dir, tests }, null, 1));
}

/** id = تعديل الاسم والنصوص المتوقعة بس، وبدونه اختبار جديد من draft */
export function savePageTest(scope: string, dir: string, cmd: { id?: unknown; name?: unknown; expect?: unknown }, draft?: Pick<PageTestDraft, "url" | "steps" | "mobile">): PageTest {
  const tests = readPageTests(scope);
  const name = text(cmd.name, MAX_TEST_NAME);
  if (!name) throw new PageTestError("اكتب اسماً للاختبار.");
  const expect = [...new Set((Array.isArray(cmd.expect) ? cmd.expect : []).map((t) => redactSecrets(text(t, MAX_TEST_TEXT))).filter(Boolean))].slice(0, MAX_TEST_EXPECT);
  if (cmd.id !== undefined) {
    const old = tests.find((t) => t.id === cmd.id);
    if (!old) throw new PageTestError("الاختبار غير موجود (ربما حُذف من نافذة أخرى).");
    // نتيجة سابقة كانت لنصوص ثانية
    if (JSON.stringify(old.expect) !== JSON.stringify(expect)) delete old.last;
    Object.assign(old, { name, expect });
    write(scope, dir, tests);
    return old;
  }
  if (!draft) throw new PageTestError("لا توجد خطوات مسجّلة. سجّلها من جديد.");
  if (previewUrlProblem(draft.url)) throw new PageTestError("تسجيل الاختبارات للصفحات التي تعمل على جهازك فقط.");
  if (!draft.steps.length && !expect.length) throw new PageTestError("سجّل خطوة واحدة على الأقل، أو اكتب نصاً يجب أن يظهر.");
  if (tests.length >= MAX_PAGE_TESTS) throw new PageTestError(`أقصى عدد لاختبارات المشروع ${MAX_PAGE_TESTS}. احذف ما لا تحتاجه.`);
  const test: PageTest = { id: randomUUID(), name, url: draft.url, steps: draft.steps.slice(0, MAX_TEST_STEPS).filter((s) => STEP_ACTIONS.includes(s.action)), expect, ...(draft.mobile ? { mobile: true } : {}) };
  write(scope, dir, [...tests, test]);
  return test;
}

export function deletePageTest(scope: string, dir: string, id: unknown): void {
  const tests = readPageTests(scope);
  const left = tests.filter((t) => t.id !== id);
  if (left.length === tests.length) throw new PageTestError("الاختبار غير موجود (ربما حُذف من نافذة أخرى).");
  write(scope, dir, left);
}

export interface PageTestRun {
  result: PageTestResult;
  /** آخر شكل للصفحة (jpeg base64) */
  image?: string;
}

export async function runPageTest(t: Pick<PageTest, "url" | "steps" | "expect" | "mobile">, signal?: AbortSignal): Promise<PageTestRun> {
  const at = Date.now();
  const steps: PageTestStep[] = [...t.steps, ...t.expect.map((x) => ({ action: "wait_for" as const, text: x }))];
  try {
    const r = await capturePreview({ url: t.url, device: t.mobile ? "mobile" : "desktop", ...(steps.length ? { steps } : {}), ...(signal ? { signal } : {}) });
    const failed = r.steps?.failed;
    return {
      result: { at, ok: !failed, ...(failed ? { step: r.steps!.done, error: redactSecrets(failed).slice(0, 1000) } : {}), messages: r.messages.slice(0, 10).map((m) => redactSecrets(m)), ms: Date.now() - at },
      image: r.image,
    };
  } catch (err) {
    return { result: { at, ok: false, error: redactSecrets((err as Error).message).slice(0, 1000), messages: [], ms: Date.now() - at } };
  }
}

/** يحفظ نتيجة تشغيل، من المستخدم أو الوكيل. null = انحذف وهو يشتغل، أو تغيّر وش يتأكد منه: النتيجة لتعريف قديم */
export function keepResult(scope: string, dir: string, ran: PageTest, result: PageTestResult): PageTest | null {
  const now = readPageTests(scope);
  const same = now.find((x) => x.id === ran.id);
  const what = (t: PageTest) => JSON.stringify([t.url, t.steps, t.expect]);
  if (!same || what(same) !== what(ran)) return null;
  same.last = result;
  write(scope, dir, now);
  return same;
}

/** المشاريع اللي اختباراتها شغّالة، والاختبار الحالي */
const running = new Map<string, { id: string; abort: AbortController }>();
export const runningPageTest = (scope: string): string | undefined => running.get(scope)?.id;

/** يشغّلها وحدة ورا الثانية ويحفظ نتيجة كل وحدة. changed = قبل كل اختبار وبعده */
export async function runPageTests(scope: string, dir: string, ids: readonly unknown[] | undefined, changed: (done?: { id: string; image?: string }) => void): Promise<PageTest[]> {
  if (running.has(scope)) throw new PageTestError("اختبارات هذا المشروع تعمل الآن.");
  const list = readPageTests(scope).filter((t) => !ids || ids.includes(t.id));
  if (!list.length) throw new PageTestError("لا توجد اختبارات محفوظة لتشغيلها.");
  const abort = new AbortController();
  const done: PageTest[] = [];
  try {
    for (const t of list) {
      if (abort.signal.aborted) break;
      running.set(scope, { id: t.id, abort });
      changed();
      const { result, image } = await runPageTest(t, abort.signal);
      if (abort.signal.aborted) break;
      const saved = keepResult(scope, dir, t, result);
      if (saved) {
        done.push(saved);
        changed({ id: t.id, ...(image ? { image } : {}) });
      }
    }
    log.info("اشتغلت اختبارات المتصفح", { data: { tests: done.length, failed: done.filter((t) => !t.last?.ok).length } });
  } finally {
    running.delete(scope);
    changed();
  }
  return done;
}

export const stopPageTests = (scope: string): void => running.get(scope)?.abort.abort();
export const stopAllPageTests = (): void => running.forEach((r) => r.abort.abort());
