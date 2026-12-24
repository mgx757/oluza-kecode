import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, opendirSync, readFileSync, renameSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PACKAGES_CHOICES, PLAN_READ_ONLY, type InstallInfo, type PackagesChoice, type WorkspaceInfo } from "@kecode/shared";
import { userDataDir } from "./datadir.js";
import { git } from "./git.js";
import { detectInstall, type InstallPlan } from "./install.js";
import { memoryScope } from "./projectMemory.js";
import type { Session } from "./session.js";

/**
 * حزم نسخة الجلسة: git ما ينقل node_modules للنسخة، فالوكيل يعلق بدونها. نعرض بطاقة: ربط من المشروع الأصلي، أو تثبيت، أو تجاهل.
 *
 * الربط = junction في ويندوز (رابط رمزي في غيره) لمجلد node_modules الأصلي، يعني أي كتابة فيه تروح للمشروع الأصلي. عشان كذا:
 *   - ما نربط إلا لو ملف lock نفسه بالضبط، وnode_modules متجاهل في git، والمشروع بدون حزم محلية (workspaces أو file:)،
 *     لأن روابطها داخل node_modules ترجع لكود المشروع الأصلي مو كود النسخة. وpnpm ما نربطه: تثبيته سريع ومجلده روابط أصلاً.
 *   - أي أمر يغيّر الحزم (npm install، npm ci، حذف node_modules) نفك الربط قبله، فيشتغل على النسخة بس.
 *   - حذف النسخة يفك الربط أولاً (workspace.ts)، فما يوصل الحذف للأصل.
 */

// ------------------------------------------------------------------ اختيار المستخدم لكل مشروع

const fileFor = (scope: string) => path.join(userDataDir(), "packages", `${scope}.json`);

export function readPackagesChoice(scope: string): PackagesChoice {
  try {
    const v = (JSON.parse(readFileSync(fileFor(scope), "utf8")) as { choice?: unknown }).choice;
    return PACKAGES_CHOICES.find((c) => c === v) ?? "ask";
  } catch {
    return "ask";
  }
}

export function writePackagesChoice(dir: string, value: unknown): PackagesChoice {
  const choice = PACKAGES_CHOICES.find((c) => c === value);
  if (!choice) throw new Error("خيار الحزم غير معروف.");
  const file = fileFor(memoryScope(dir));
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ dir, choice, updatedAt: Date.now() }, null, 1));
  renameSync(tmp, file);
  return choice;
}

// ------------------------------------------------------------------ حالة الحزم في النسخة

const lst = (p: string) => {
  try {
    return lstatSync(p);
  } catch {
    return null;
  }
};

/** مجلد node_modules فيه حزم فعلاً (مو بس كاش أداة مثل .vite) */
function hasPackages(dir: string): boolean {
  try {
    const d = opendirSync(dir);
    try {
      for (let e = d.readSync(); e; e = d.readSync()) if (!e.name.startsWith(".") || e.name === ".pnpm") return true;
    } finally {
      d.closeSync();
    }
  } catch {
    /* مو مجلد أو ما ينقرأ */
  }
  return false;
}

interface Manifest { any: boolean; local: boolean }

/** any = المشروع له حزم أصلاً، local = فيه حزم من المشروع نفسه (workspaces أو مسار محلي) */
function manifest(dir: string): Manifest | null {
  try {
    const p = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as Record<string, unknown>;
    const deps = ["dependencies", "devDependencies", "optionalDependencies"].flatMap((k) => Object.values((p[k] as Record<string, unknown> | undefined) ?? {}));
    const local = p.workspaces !== undefined || deps.some((v) => /^(file|link|portal|workspace):/.test(String(v)));
    return { any: deps.length > 0 || p.workspaces !== undefined, local };
  } catch {
    return null;
  }
}

const hashes = new Map<string, { sig: string; hash: string }>();
/** بصمة ملف lock (بدون فرق نهايات الأسطر)؛ تنحسب من جديد لو تغيّر الملف بس، لأن حالة الجلسة تنقرأ كثير */
function lockHash(file: string): string | null {
  try {
    const st = statSync(file);
    const sig = `${st.size}:${st.mtimeMs}`;
    const hit = hashes.get(file);
    if (hit?.sig === sig) return hit.hash;
    const raw = readFileSync(file);
    const hash = createHash("sha256").update(raw.includes(0) ? raw : raw.toString("utf8").replace(/\r\n/g, "\n")).digest("hex");
    if (hashes.size > 200) hashes.clear();
    hashes.set(file, { sig, hash });
    return hash;
  } catch {
    return null;
  }
}

/** مجلد node_modules في المشروع الأصلي لو نقدر نربطه، وإلا null */
export function linkSource(ws: WorkspaceInfo, cwd: string, plan: InstallPlan): string | null {
  if (plan.manager === "pnpm") return null;
  const m = manifest(plan.absDir);
  if (!m || m.local) return null;
  const original = path.resolve(ws.originalDir, path.relative(cwd, plan.absDir));
  const source = path.join(original, "node_modules");
  if (!lst(source)?.isDirectory() || !hasPackages(source)) return null;
  const mine = lockHash(path.join(plan.absDir, plan.lock));
  return mine && mine === lockHash(path.join(original, plan.lock)) ? source : null;
}

/** حالة الحزم للواجهة: ناقصة، أو مربوطة، أو لا هذا ولا هذا (مثبّتة، أو المشروع ما يحتاجها) */
export function packagesState(ws: WorkspaceInfo, cwd: string, plan: InstallPlan): Pick<InstallInfo, "missing" | "linkable" | "linked"> {
  const dir = path.join(plan.absDir, "node_modules");
  if (hasPackages(dir)) return ws.packagesLink && lst(dir)?.isSymbolicLink() ? { linked: true } : {};
  if (existsSync(path.join(plan.absDir, ".pnp.cjs")) || manifest(plan.absDir)?.any === false) return {};
  return { missing: true, ...(!lst(dir) && linkSource(ws, cwd, plan) ? { linkable: true } : {}) };
}

// ------------------------------------------------------------------ الربط وفكّه

/** يفك رابط node_modules اللي سويناه: يحذف الرابط نفسه بس، وما يدخل داخله. false = ما فيه رابط */
export function dropPackagesLink(ws: WorkspaceInfo): boolean {
  if (!ws.packagesLink || !ws.worktreePath) return false;
  const link = path.resolve(ws.worktreePath, ws.packagesLink);
  const rel = path.relative(path.resolve(ws.worktreePath), link);
  if (path.basename(link) !== "node_modules" || rel.startsWith("..") || path.isAbsolute(rel) || !lst(link)?.isSymbolicLink()) return false;
  unlinkSync(link);
  return true;
}

function changed(s: Session) {
  s.saveMeta();
  s.emitLive({ type: "session", session: s.info() });
}

/** زر «اربط من المشروع الأصلي»: مسموح والوكيل شغّال، لأنه يضيف مجلداً ناقصاً بس */
export async function linkPackages(s: Session): Promise<void> {
  if (s.planning || s.changingMode) throw new Error(PLAN_READ_ONLY);
  const blocked = s.unusable ?? s.workspaceOpBlock;
  if (blocked) throw new Error(blocked);
  if (s.installProc) throw new Error("تثبيت الحزم شغّال الحين؛ انتظره أو أوقفه.");
  const root = s.workspace.worktreePath;
  const plan = s.hasActiveWorktree && root ? detectInstall(root, s.cwd) : null;
  const source = plan && packagesState(s.workspace, s.cwd, plan).linkable ? linkSource(s.workspace, s.cwd, plan) : null;
  if (!plan || !root || !source) throw new Error("ما نقدر نربط الحزم من المشروع الأصلي (تغيّر ملف lock أو ما عادت الحزم موجودة هناك). ثبّتها في النسخة.");
  const link = path.join(plan.absDir, "node_modules");
  symlinkSync(source, link, process.platform === "win32" ? "junction" : "dir");
  s.workspace.packagesLink = path.relative(root, link).split(path.sep).join("/");
  // لو git ما يتجاهله، يدخل في commit الوكيل: نتراجع
  const ignored = await git(["check-ignore", "-q", "--no-index", "--", "node_modules"], { cwd: plan.absDir, allowFail: true, timeoutMs: 10_000 }).catch(() => null);
  if (ignored?.code !== 0) {
    dropPackagesLink(s.workspace);
    delete s.workspace.packagesLink;
    changed(s);
    throw new Error("ما ربطت الحزم: node_modules مو متجاهل في ‎.gitignore، فممكن يدخل في الـ commit. ثبّتها في النسخة بدلها.");
  }
  s.log.info("ارتبطت حزم النسخة بالمشروع الأصلي", { data: { manager: plan.manager, dir: plan.dir } });
  changed(s);
}

/** يفك الربط لو موجود ويبلّغ الواجهة */
export function unlinkPackages(s: Session): boolean {
  if (!s.workspace.packagesLink) return false;
  const dropped = dropPackagesLink(s.workspace);
  delete s.workspace.packagesLink;
  changed(s);
  return dropped;
}

const CHANGES_PACKAGES = new RegExp(
  "(?:^|[\\s;&|\"'`(/\\\\])(?:npm|pnpm|yarn|bun)(?:\\.cmd|\\.exe)?[\"']?" +
    // خيارات قبل الأمر الفرعي مثل --prefix x
    "(?:\\s+-[^\\s;&|]*(?:\\s+[^\\s;&|-][^\\s;&|]*)??)*" +
    "\\s+(?:ci|i|in|ins|inst|install|isntall|clean-install|install-test|it|cit|add|remove|rm|r|un|uninstall|unlink|update|up|upgrade|dedupe|ddp|prune|rebuild|rb|link|ln|audit\\s+(?:[^;&|]*\\s)?(?:--)?fix)(?=$|[\\s;&|\"'`)])",
  "i",
);
/** yarn لحاله = تثبيت */
const BARE_YARN = /(?:^|[;&|(]\s*|\n\s*)yarn(?:\.cmd)?(?!\s+(?:-v|--version|-h|--help)\b)\s*(?:--?[\w-]+\s*)*(?=$|[;&|)\n])/i;
/** حذف node_modules أو شي داخله (الكاش مثل node_modules/.vite ما ينحسب)، بالترتيب العادي أو عبر | */
const MODULES = "node_modules(?![\\\\/]\\.)";
const DELETES = new RegExp(
  `(?:^|[\\s;&|"'\`(])(?:rm|rmdir|rd|del|erase|ri|remove-item|rimraf)\\s[^;&|\\n]*${MODULES}` + `|${MODULES}[^;&\\n]*\\|[^;&\\n]*\\b(?:rm|del|ri|remove-item)\\b` + `|\\bfind\\s[^;&|\\n]*${MODULES}[^;&|\\n]*-delete\\b`,
  "i",
);

/** أمر ممكن يغيّر node_modules نفسه: تثبيت أو حذف حزمة، أو حذف المجلد. الزيادة في الحذر هنا تكلفتها إعادة تثبيت بس */
export function changesPackages(command: string): boolean {
  return CHANGES_PACKAGES.test(command) || BARE_YARN.test(command) || DELETES.test(command);
}

/** قبل ما يشتغل أمر من الوكيل أو الفحوص: لو بيغيّر الحزم وهي مربوطة، نفك الربط عشان ما يوصل للمشروع الأصلي */
export function protectOriginalPackages(s: Session, command: string) {
  if (!s.workspace.packagesLink || !changesPackages(command)) return;
  if (!unlinkPackages(s)) return;
  s.log.info("انفك ربط الحزم قبل أمر يغيّرها");
  s.publish({ type: "notice", sessionId: s.id, text: "فكّيت ربط الحزم قبل هذا الأمر عشان ما يغيّر حزم مشروعك الأصلي. التثبيت الحين داخل النسخة بس." });
}

/** «تجاهل»: البطاقة ما ترجع في هذي الجلسة */
export function dismissPackages(s: Session) {
  if (!s.hasActiveWorktree) return;
  s.workspace.packagesDismissed = true;
  changed(s);
}

/** عند بداية جلسة في نسخة جديدة: ينفّذ اختيار المستخدم المحفوظ لهذا المشروع. لو ما ينفع الربط تبقى البطاقة تسأل */
export async function applyPackagesChoice(s: Session): Promise<void> {
  const choice = readPackagesChoice(s.memory.scope);
  const install = choice === "ask" ? undefined : s.info().install;
  if (!install?.missing) return;
  if (choice === "never") return dismissPackages(s);
  if (choice === "link") {
    if (install.linkable) await linkPackages(s).catch((err) => s.log.warn("تعذّر ربط الحزم المحفوظ للمشروع", { err }));
    return;
  }
  // التثبيت يكمّل في الخلفية، وأول رسالة تنتظره (sendAfterPackages)
  void s.installPackages().catch((err) => s.log.warn("تعذّر بدء تثبيت الحزم المحفوظ للمشروع", { err }));
}

/** سطر لتعليمات المحرّك عن حزم النسخة */
export function packagesPrompt(s: Session): string {
  if (!s.hasActiveWorktree) return "";
  const info = s.info().install;
  if (info?.missing)
    return (
      "# Packages in this session copy\n" +
      `You are working in a separate git copy of the project, and its packages are not installed (no node_modules). Kecode shows the user a card to link or install them (\`${info.command}\`). ` +
      "If a command fails because packages are missing, do not install them yourself: tell the user to use the install button on that card, and continue with what does not need them."
    );
  if (info?.linked)
    return (
      "# Packages in this session copy\n" +
      "node_modules here is a link to the user's original project. Read and run from it normally, but never edit files inside it. " +
      "If you need to add, remove or reinstall packages, use the package manager as usual: Kecode removes the link first, so the full install happens only in this copy."
    );
  return "";
}
