import { createHash } from "node:crypto";
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { DepsChoice, DepsInfo } from "@kecode/shared";
import { userDataDir } from "./datadir.js";
import { git } from "./git.js";
import { detectInstall, type InstallPlan } from "./install.js";

/**
 * حزم نسخة الجلسة (node_modules): كل نسخة تبدأ بدونها. بطاقة في الجلسة تعرض «اربط من المشروع الأصلي» أو «ثبّت في النسخة» أو «تجاهل».
 * الربط = junction في ويندوز (ما يحتاج صلاحيات مدير) ورابط مجلد في غيره، لـ node_modules المجلد الأصلي.
 * ما نعرض الربط إلا لو الأصل فيه node_modules وملف الـ lock نفسه بالبصمة في الأصل والنسخة،
 * وما نعرضه لـ pnpm أبداً (node_modules عنده روابط داخلية للمخزن وللحزم الشقيقة، ما جرّبناها عبر رابط).
 * أمان الحذف: حذف النسخة يحذف الرابط نفسه بس (rmSync ما يتبع الروابط، والاختبار يتأكد بـ junction حقيقي)،
 * ومع هذا نفصل الروابط بأنفسنا قبل الحذف (unlinkDepsLinks) احتياطاً.
 */

export class DepsError extends Error {}

const NODE_MODULES = "node_modules";

function isLink(p: string): boolean {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/** موجود كمجلد حقيقي (مو رابط) */
function isRealDir(p: string): boolean {
  try {
    const st = lstatSync(p);
    return st.isDirectory() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

function fingerprint(file: string): string | null {
  try {
    return createHash("sha256").update(readFileSync(file)).digest("hex");
  } catch {
    return null;
  }
}

/** جذر المستودع الأصلي من مجلد الجلسة: مجلد الجلسة داخل النسخة يقابل المجلد الأصلي داخل المستودع */
export function originalRoot(worktreeRoot: string, cwd: string, originalDir: string): string {
  const prefix = path.relative(path.resolve(worktreeRoot), path.resolve(cwd));
  if (!prefix || prefix.startsWith("..") || path.isAbsolute(prefix)) return path.resolve(originalDir);
  return path.resolve(originalDir, ...prefix.split(/[\\/]/).map(() => ".."));
}

export interface DepsPlan extends InstallPlan {
  /** حالة node_modules في مجلد التثبيت داخل النسخة */
  state: DepsInfo["state"];
  /** node_modules الأصلي اللي نربط له (لو الربط متاح) */
  linkTarget?: string;
  /** سبب عدم إتاحة الربط (يظهر للمستخدم) */
  linkReason?: string;
}

/** يفحص حالة الحزم في النسخة وإمكانية الربط من الأصل؛ null لو النسخة ما فيها ملف lock */
export function inspectDeps(worktreeRoot: string, cwd: string, originalDir: string): DepsPlan | null {
  const plan = detectInstall(worktreeRoot, cwd);
  if (!plan) return null;
  const here = path.join(plan.absDir, NODE_MODULES);
  // رابط مكسور (الأصل انحذف) = غير مثبّت
  const state: DepsInfo["state"] = isLink(here) ? (existsSync(here) ? "linked" : "missing") : existsSync(here) ? "installed" : "missing";
  const out: DepsPlan = { ...plan, state };
  if (state !== "missing") return out;
  if (isLink(here)) return { ...out, linkReason: "فيه رابط node_modules مكسور في النسخة؛ احذفه أو ثبّت في النسخة." };
  if (plan.manager === "pnpm") return { ...out, linkReason: "pnpm يربط الحزم بمخزنه بروابط داخلية، فالربط من المشروع الأصلي غير مضمون. ثبّت في النسخة." };
  const origDir = path.join(originalRoot(worktreeRoot, cwd, originalDir), plan.dir);
  const target = path.join(origDir, NODE_MODULES);
  if (!isRealDir(target)) return { ...out, linkReason: "المجلد الأصلي ما فيه node_modules." };
  const a = fingerprint(path.join(origDir, plan.lockFile));
  const b = fingerprint(path.join(plan.absDir, plan.lockFile));
  if (!a || a !== b) return { ...out, linkReason: `ملف ${plan.lockFile} في النسخة يختلف عن الأصلي، فالحزم ممكن ما تطابق. ثبّت في النسخة.` };
  return { ...out, linkTarget: target };
}

/** سطر في ملف الاستبعاد: مسار مرسى بدون شرطة أخيرة (نمط node_modules/ ما يطابق الرابط لأن git يشوفه ملفاً مو مجلداً) */
export function excludeLine(dir: string): string {
  const rel = dir === "." ? "" : `${dir.split(/[\\/]/).join("/")}/`;
  return `/${rel}${NODE_MODULES}`;
}

/**
 * يضيف الرابط لملف الاستبعاد اللي يقرأه git في النسخة (git rev-parse --git-path info/exclude).
 * git ما يدعم ملف استبعاد خاص بكل worktree: info/exclude مشترك مع الأصل، والسطر مرسى على node_modules فقط
 * (اللي هو متجاهل في الأصل عادةً، وما يأثر على ملف متتبَّع)، فما يدخل الرابط أي commit.
 */
export async function excludeLink(worktreeRoot: string, dir: string): Promise<void> {
  const r = await git(["rev-parse", "--git-path", "info/exclude"], { cwd: worktreeRoot, timeoutMs: 10_000 });
  const file = path.resolve(worktreeRoot, r.stdout.toString("utf8").trim());
  const line = excludeLine(dir);
  let text = "";
  try {
    text = readFileSync(file, "utf8");
  } catch {
    mkdirSync(path.dirname(file), { recursive: true });
  }
  if (text.split(/\r?\n/).includes(line)) return;
  appendFileSync(file, `${text && !text.endsWith("\n") ? "\n" : ""}${line}\n`);
}

/** «اربط من المشروع الأصلي»: يعيد الفحص (ما نثق بحالة قديمة) ثم ينشئ الرابط ويستبعده من git */
export async function linkDeps(worktreeRoot: string, cwd: string, originalDir: string): Promise<DepsPlan> {
  const plan = inspectDeps(worktreeRoot, cwd, originalDir);
  if (!plan) throw new DepsError("ما لقيت ملف lock في النسخة.");
  if (plan.state !== "missing") throw new DepsError("الحزم موجودة في النسخة من قبل.");
  if (!plan.linkTarget) throw new DepsError(plan.linkReason ?? "الربط غير متاح.");
  const link = path.join(plan.absDir, NODE_MODULES);
  // نستبعد قبل الإنشاء: لو فشل الاستبعاد ما يبقى رابط ممكن يدخل commit
  await excludeLink(worktreeRoot, plan.dir);
  try {
    symlinkSync(realpathSync(plan.linkTarget), link, process.platform === "win32" ? "junction" : "dir");
  } catch (err) {
    throw new DepsError(`تعذّر إنشاء الرابط (${(err as NodeJS.ErrnoException).code ?? (err as Error).message}). ثبّت في النسخة بدلاً منه.`);
  }
  return { ...plan, state: "linked" };
}

/** أعمق مستوى ندوّر فيه على روابط node_modules قبل حذف النسخة */
const UNLINK_DEPTH = 4;

/**
 * يفصل كل رابط node_modules داخل النسخة (يحذف الرابط نفسه، ما يدخل فيه) قبل حذف مجلدها.
 * ما يدخل مجلداً عبر رابط ولا node_modules حقيقي ولا .git. يرجع عدد الروابط المحذوفة.
 */
export function unlinkDepsLinks(worktreeRoot: string): number {
  let count = 0;
  const walk = (dir: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.name === NODE_MODULES && isLink(p)) {
        // rmSync بدون recursive على رابط يحذف الرابط فقط (unlink)
        rmSync(p, { force: true });
        count++;
        continue;
      }
      if (depth >= UNLINK_DEPTH || e.name === ".git" || e.name === NODE_MODULES || !e.isDirectory() || e.isSymbolicLink()) continue;
      walk(p, depth + 1);
    }
  };
  walk(worktreeRoot, 0);
  return count;
}

// ---------------------------------------------------------------- تذكّر الاختيار لكل مشروع

const depsDir = () => path.join(userDataDir(), "deps");
const fileFor = (scope: string) => path.join(depsDir(), `${scope}.json`);
const CHOICES: readonly DepsChoice[] = ["link", "install", "ignore"];

export function readDepsChoice(scope: string): DepsChoice | null {
  try {
    const raw = JSON.parse(readFileSync(fileFor(scope), "utf8")) as { choice?: unknown };
    return CHOICES.includes(raw.choice as DepsChoice) ? (raw.choice as DepsChoice) : null;
  } catch {
    return null;
  }
}

export function writeDepsChoice(scope: string, dir: string | null, choice: DepsChoice): void {
  if (!CHOICES.includes(choice)) throw new DepsError("اختيار غير صالح.");
  if (!/^[\w-]+$/.test(scope)) throw new DepsError("مفتاح المشروع غير صالح.");
  mkdirSync(depsDir(), { recursive: true });
  const file = fileFor(scope);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ dir, choice, updatedAt: Date.now() }, null, 1));
  renameSync(tmp, file);
}
