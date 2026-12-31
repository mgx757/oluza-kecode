import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, opendirSync, readdirSync, readFileSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { mkdir, readdir, realpath, symlink } from "node:fs/promises";
import path from "node:path";
import { PACKAGES_CHOICES, PLAN_READ_ONLY, type InstallInfo, type PackageManager, type PackagesChoice, type WorkspaceInfo } from "@seework/shared";
import { userDataDir } from "./datadir.js";
import { git } from "./git.js";
import { detectInstall, LOCKS, type InstallPlan } from "./install.js";
import { memoryScope } from "./projectMemory.js";
import type { Session } from "./session.js";

/**
 * حزم نسخة الجلسة: git ما ينقل node_modules للنسخة، فالوكيل يعلق بدونها. نربطها من المشروع الأصلي لحالها، ولو ما ينفع الربط
 * تطلع بطاقة: تثبيت أو تجاهل.
 *
 * ولو المشروع الأصلي نفسه ناقصه الحزم: نثبّتها فيه مرة وحدة (بضغطة، أو باختيار محفوظ)، وبعدها ترتبط بها كل النسخ.
 *
 * الربط = مجلد node_modules حقيقي في النسخة، وكل حزمة داخله رابط (junction في ويندوز) للحزمة الأصلية. حزم المشروع نفسه
 * (workspaces أو file:) ترجع لكود النسخة، وكاش الأدوات (.vite) يبقى في النسخة. الكتابة داخل حزمة تروح للمشروع الأصلي، عشان كذا:
 *   - ما نربط إلا لو الحزم المطلوبة وملف lock نفسها بالضبط، والمثبّت في الأصل ما ينقصه شي، وnode_modules متجاهل في git.
 *     وpnpm ما نربطه: تثبيته سريع ومجلده روابط أصلاً.
 *   - أي أمر يغيّر الحزم (npm install، npm ci، حذف node_modules) نفك الربط قبله، فيشتغل على النسخة بس.
 *   - حذف النسخة يفك الربط أولاً (workspace.ts)، فما يوصل الحذف للأصل.
 */

// ------------------------------------------------------------------ اختيار المستخدم لكل مشروع

const fileFor = (scope: string) => path.join(userDataDir(), "packages", `${scope}.json`);

export function readPackagesChoice(scope: string): PackagesChoice {
  try {
    const v = (JSON.parse(readFileSync(fileFor(scope), "utf8")) as { choice?: unknown }).choice;
    return PACKAGES_CHOICES.find((c) => c === v) ?? "link";
  } catch {
    // ما اختار: الربط ما يغيّر مشروعه، ولو ما ينفع تطلع البطاقة
    return "link";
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

/** المشروع يطلب حزماً أصلاً (ملف ما ينقرأ = نعم) */
function needsPackages(dir: string): boolean {
  try {
    const p = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as Record<string, unknown>;
    return p.workspaces !== undefined || ["dependencies", "devDependencies", "optionalDependencies"].some((k) => Object.keys((p[k] as object | undefined) ?? {}).length > 0);
  } catch {
    return true;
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

/** الحزم اللي يطلبها package.json؛ null = ما فيه ملف أو ما ينقرأ */
function wants(dir: string): string | null {
  try {
    const p = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as Record<string, unknown>;
    return JSON.stringify(["dependencies", "devDependencies", "optionalDependencies", "workspaces", "overrides", "resolutions"].map((k) => p[k] ?? null));
  } catch {
    return null;
  }
}

/** ملف lock اللي يحكم مجلد الحزم: الأقرب له، منه لين جذر المستودع */
function lockFor(root: string, dir: string): { file: string; manager: PackageManager } | null {
  for (let d = dir; ; d = path.dirname(d)) {
    for (const l of LOCKS) if (existsSync(path.join(d, l.file))) return { file: path.join(d, l.file), manager: l.manager };
    if (path.relative(root, d) === "" || path.dirname(d) === d) return null;
  }
}

const complete = new Map<string, { sig: string; ok: boolean }>();
/**
 * المثبّت في المشروع الأصلي فيه كل اللي في package-lock.json؟ (npm يكتب المثبّت في ملف مخفي). ينقص لو المشروع أخذ حزمة جديدة
 * من دمج أو pull وما تثبّتت فيه بعد
 */
function installedAll(lock: string): boolean {
  const hidden = path.join(path.dirname(lock), "node_modules", ".package-lock.json");
  try {
    const sig = [lock, hidden].map((f) => statSync(f)).map((st) => `${st.size}:${st.mtimeMs}`).join("|");
    const hit = complete.get(lock);
    if (hit?.sig === sig) return hit.ok;
    type Entry = { version?: string; optional?: boolean; devOptional?: boolean; peer?: boolean; link?: boolean; inBundle?: boolean };
    const [want, have] = [lock, hidden].map((f) => (JSON.parse(readFileSync(f, "utf8")) as { packages?: Record<string, Entry> }).packages ?? {});
    const ok = Object.entries(want).every(
      ([k, v]) => !k.includes("node_modules/") || v.optional || v.devOptional || v.peer || v.link || v.inBundle || have[k]?.version === v.version,
    );
    if (complete.size > 200) complete.clear();
    complete.set(lock, { sig, ok });
    return ok;
  } catch {
    // npm قديم أو yarn: ما فيه ملف نقارن به
    return true;
  }
}

/** جذر المشروع الأصلي: الجلسة تشتغل في نفس المجلد الفرعي داخل النسخة */
const originalRoot = (ws: WorkspaceInfo, cwd: string) => path.resolve(ws.originalDir, path.relative(cwd, ws.worktreePath!));

/** مجلد node_modules الأصلي لمجلد حزم في النسخة، لو نقدر نربطه، وإلا null */
function linkSource(top: string, root: string, dir: string): string | null {
  const from = path.join(top, path.relative(root, dir));
  const source = path.join(from, "node_modules");
  if (!lst(source)?.isDirectory() || !hasPackages(source)) return null;
  const mine = wants(dir);
  if (!mine || mine !== wants(from)) return null;
  // ملف lock مو محفوظ في git: موجود في الأصل بس، والحزم المطلوبة نفسها تكفي
  const lock = lockFor(root, dir);
  const theirs = lock ? path.join(top, path.relative(root, lock.file)) : lockFor(top, from)?.file;
  if (!theirs) return source;
  if (theirs.endsWith("pnpm-lock.yaml")) return null;
  if (lock && lockHash(lock.file) !== lockHash(theirs)) return null;
  return theirs.endsWith("package-lock.json") && !installedAll(theirs) ? null : source;
}

/** تثبيت الحزم في المشروع الأصلي نفسه */
export interface SharedInstall {
  dir: string;
  command: string;
  args: string[];
}

/** الأصل ناقصه الحزم وقائمته نفس قائمة النسخة: وين نثبّت وبأي أمر. null = ما ينفع، فالتثبيت في النسخة بس */
export function sharedInstall(ws: WorkspaceInfo, cwd: string, plan: InstallPlan): SharedInstall | null {
  const root = ws.worktreePath;
  // pnpm ما نربطه، وyarn الحديث ممكن ما يسوي node_modules
  if (!root || plan.manager === "pnpm" || existsSync(path.join(plan.absDir, ".yarnrc.yml"))) return null;
  const top = originalRoot(ws, cwd);
  const dir = path.join(top, path.relative(root, plan.absDir));
  const lock = lockHash(path.join(dir, plan.lock));
  const mine = wants(plan.absDir);
  if (!lock || lock !== lockHash(path.join(plan.absDir, plan.lock)) || !mine || mine !== wants(dir)) return null;
  // ارتبط مجلده بشي ثاني: ما نكتب عبر الرابط
  if (lst(path.join(dir, "node_modules"))?.isSymbolicLink()) return null;
  // npm ci يمسح الموجود أول، وممكن محادثات ثانية مربوطة به: نكمّل الناقص بس، وبدون ما يتغيّر ملف lock
  const args = plan.manager === "npm" && hasPackages(path.join(dir, "node_modules")) ? ["install", "--no-save"] : plan.args;
  return { dir, args, command: [plan.manager, ...args].join(" ") };
}

const linkedDirs = (ws: WorkspaceInfo): string[] => [...(ws.packagesLink ? [ws.packagesLink] : []), ...(ws.packagesLinks ?? [])];
/** في النسخة حزم مربوطة بالمشروع الأصلي */
export const hasLinkedPackages = (ws: WorkspaceInfo): boolean => linkedDirs(ws).length > 0;
const slashes = (p: string) => p.split(path.sep).join("/");

/** حالة الحزم للواجهة: ناقصة، أو مربوطة، أو لا هذا ولا هذا (مثبّتة، أو المشروع ما يحتاجها) */
export function packagesState(ws: WorkspaceInfo, cwd: string, plan: InstallPlan): Pick<InstallInfo, "missing" | "linkable" | "shareCommand" | "linked"> {
  const dir = path.join(plan.absDir, "node_modules");
  const root = ws.worktreePath!;
  if (hasPackages(dir)) return linkedDirs(ws).includes(slashes(path.relative(root, dir))) ? { linked: true } : {};
  if (existsSync(path.join(plan.absDir, ".pnp.cjs")) || !needsPackages(plan.absDir)) return {};
  if (linkSource(originalRoot(ws, cwd), root, plan.absDir)) return { missing: true, linkable: true };
  const shared = sharedInstall(ws, cwd, plan);
  return { missing: true, ...(shared ? { shareCommand: shared.command } : {}) };
}

// ------------------------------------------------------------------ الربط وفكّه

/** يفك الروابط داخل مجلد حزم، وما يدخل داخل أي رابط. الباقي (كاش أداة) يبقى */
function clearLinks(dir: string) {
  for (const name of readdirSync(dir)) {
    const at = path.join(dir, name);
    const st = lst(at);
    if (st?.isSymbolicLink()) unlinkSync(at);
    else if (st?.isDirectory() && name.startsWith("@")) {
      for (const inner of readdirSync(at)) if (lst(path.join(at, inner))?.isSymbolicLink()) unlinkSync(path.join(at, inner));
      if (!readdirSync(at).length) rmdirSync(at);
    }
  }
  if (!readdirSync(dir).length) rmdirSync(dir);
}

/** يفك كل روابط الحزم اللي سويناها: يحذف الروابط نفسها بس. false = ما فيه رابط */
export function dropPackagesLink(ws: WorkspaceInfo): boolean {
  if (!ws.worktreePath) return false;
  const root = path.resolve(ws.worktreePath);
  let dropped = false;
  for (const name of linkedDirs(ws)) {
    const dir = path.resolve(root, name);
    const rel = path.relative(root, dir);
    if (path.basename(dir) !== "node_modules" || rel.startsWith("..") || path.isAbsolute(rel)) continue;
    const st = lst(dir);
    if (st?.isSymbolicLink()) unlinkSync(dir);
    else if (st?.isDirectory()) clearLinks(dir);
    else continue;
    dropped = true;
  }
  return dropped;
}

function changed(s: Session) {
  s.saveMeta();
  s.emitLive({ type: "session", session: s.info() });
}

/** يعبّي node_modules في النسخة بروابط لحزم المشروع الأصلي */
async function fill(source: string, target: string, top: string, root: string) {
  const link = async (from: string, at: string) => {
    let to = from;
    const st = lst(from);
    if (st?.isSymbolicLink()) {
      const real = await realpath(from).catch(() => null);
      if (!real) return;
      const own = path.relative(top, real);
      // حزمة من المشروع نفسه: النسخة تستخدم كودها هي
      const local = !own.startsWith("..") && !path.isAbsolute(own) && !own.split(path.sep).includes("node_modules");
      to = local ? path.join(root, own) : real;
      if (local && !existsSync(to)) return;
    } else if (!st?.isDirectory()) return;
    await symlink(to, at, process.platform === "win32" ? "junction" : "dir");
  };
  for (const name of await readdir(source)) {
    const from = path.join(source, name);
    if (name.startsWith("@") && lst(from)?.isDirectory()) {
      await mkdir(path.join(target, name), { recursive: true });
      for (const inner of await readdir(from)) await link(path.join(from, inner), path.join(target, name, inner));
    } else if (!name.startsWith(".") || name === ".bin") await link(from, path.join(target, name));
  }
}

/** اللي يتجاهله git من هذي المسارات */
async function ignoredBy(root: string, names: string[]): Promise<Set<string>> {
  const r = await git(["check-ignore", "-z", "--no-index", "--stdin"], { cwd: root, input: names.map((n) => `${n}\0`).join(""), allowFail: true, timeoutMs: 10_000 }).catch(() => null);
  return new Set((r?.code === 0 ? r.stdout.toString("utf8") : "").split("\0"));
}

const NOT_IGNORED = "لم تُربط الحزم: node_modules غير متجاهَل في ‎.gitignore، فقد يدخل في الـ commit. ثبّتها في النسخة بدلاً من ذلك.";

/** قبل التثبيت في الأصل: هل ينفع لهذي الجلسة، وبأي أمر */
export async function planShared(s: Session): Promise<{ plan: InstallPlan; shared: SharedInstall }> {
  const root = s.workspace.worktreePath;
  const plan = s.hasActiveWorktree && root ? detectInstall(root, s.cwd) : null;
  const shared = plan ? sharedInstall(s.workspace, s.cwd, plan) : null;
  if (!plan || !root || !shared) throw new Error("لا يمكن تثبيت الحزم في المشروع الأصلي لهذه المحادثة: قائمة حزمه تختلف عن النسخة. ثبّتها في النسخة.");
  const name = slashes(path.relative(root, path.join(plan.absDir, "node_modules")));
  if (!(await ignoredBy(root, [name])).has(name)) throw new Error(NOT_IGNORED);
  return { plan, shared };
}

/** بعد التثبيت في الأصل: يربط النسخة. true = ارتبط مجلد الجلسة */
export async function linkShared(s: Session, plan: InstallPlan): Promise<boolean> {
  const linked = await linkAll(s).catch((err) => (s.log.warn("تعذّر ربط الحزم بعد تثبيتها في الأصل", { err }), [] as string[]));
  return linked.includes(slashes(path.relative(s.workspace.worktreePath!, path.join(plan.absDir, "node_modules"))));
}

/** أقصى مجلدات حزم نربطها في مشروع واحد */
const MAX_LINKED = 200;

/** يربط كل مجلد حزم ناقص في النسخة ونقدر نربطه. يرجع اللي ارتبط (مسارات نسبية لـ node_modules) */
async function linkAll(s: Session): Promise<string[]> {
  const root = s.workspace.worktreePath;
  if (!s.hasActiveWorktree || !root || s.installProc) return [];
  const top = originalRoot(s.workspace, s.cwd);
  const listed = await git(["ls-files", "-z", "--", ":(glob)**/package.json"], { cwd: root, allowFail: true, timeoutMs: 30_000 });
  const ready = listed.stdout
    .toString("utf8")
    .split("\0")
    .filter((f) => f && !f.split("/").includes("node_modules"))
    .slice(0, MAX_LINKED)
    .flatMap((f) => {
      const dir = path.dirname(path.join(root, f));
      const target = path.join(dir, "node_modules");
      const source = hasPackages(target) ? null : linkSource(top, root, dir);
      return source ? [{ name: slashes(path.relative(root, target)), source, target }] : [];
    });
  if (!ready.length) return [];
  for (const d of ready) mkdirSync(d.target, { recursive: true });
  // لو git ما يتجاهله، يدخل في commit الوكيل: ما نربطه
  const ignored = await ignoredBy(root, ready.map((d) => d.name));
  const use = ready.filter((d) => ignored.has(d.name) || (clearLinks(d.target), false));
  if (!use.length) return [];
  // قبل الربط: لو توقف الخادم في نصه، حذف النسخة لازم يعرف إن فيها روابط
  s.workspace.packagesLinks = [...new Set([...(s.workspace.packagesLinks ?? []), ...use.map((d) => d.name)])];
  s.saveMeta();
  const realTop = await realpath(top);
  try {
    for (const d of use) await fill(d.source, d.target, realTop, root);
  } catch (err) {
    // ربط ناقص أسوأ من بدون ربط: نرجع للبطاقة
    unlinkPackages(s);
    s.packagesDropped = false;
    throw err;
  }
  s.log.info("ارتبطت حزم النسخة بالمشروع الأصلي", { data: { dirs: use.length } });
  changed(s);
  return use.map((d) => d.name);
}

/** زر «اربط من المشروع الأصلي»: مسموح والوكيل شغّال، لأنه يضيف حزماً ناقصة بس */
export async function linkPackages(s: Session): Promise<void> {
  if (s.planning || s.changingMode) throw new Error(PLAN_READ_ONLY);
  const blocked = s.unusable ?? s.workspaceOpBlock;
  if (blocked) throw new Error(blocked);
  if (s.installProc) throw new Error("تثبيت الحزم قيد التشغيل الآن؛ انتظره أو أوقفه.");
  const root = s.workspace.worktreePath;
  const plan = s.hasActiveWorktree && root ? detectInstall(root, s.cwd) : null;
  if (!plan || !root || !packagesState(s.workspace, s.cwd, plan).linkable) throw new Error("لا يمكن ربط الحزم من المشروع الأصلي (تغيّر ملف lock أو لم تعد الحزم موجودة هناك). ثبّتها في النسخة.");
  const linked = await linkAll(s);
  if (!linked.includes(slashes(path.relative(root, path.join(plan.absDir, "node_modules"))))) {
    throw new Error(NOT_IGNORED);
  }
}

/** يفك الربط لو موجود ويبلّغ الواجهة */
export function unlinkPackages(s: Session): boolean {
  if (!hasLinkedPackages(s.workspace)) return false;
  const dropped = dropPackagesLink(s.workspace);
  delete s.workspace.packagesLink;
  delete s.workspace.packagesLinks;
  s.packagesDropped = true;
  changed(s);
  return dropped;
}

/** بعد الدور وقبل الرسالة: أمر غيّر حزم مجلد واحد فك الربط عن الكل، فالمجلدات اللي ما تثبّت فيها شي ترجع مربوطة */
export async function relinkPackages(s: Session): Promise<void> {
  if (!s.packagesDropped || s.busy || s.workspaceOp || s.installProc) return;
  s.packagesDropped = false;
  await linkAll(s).catch((err) => s.log.warn("تعذّر إرجاع ربط الحزم", { err }));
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
  if (!hasLinkedPackages(s.workspace) || !changesPackages(command)) return;
  if (!unlinkPackages(s)) return;
  s.log.info("فُكّ ربط الحزم قبل أمر يغيّرها");
  s.publish({ type: "notice", sessionId: s.id, text: "فُكّ ربط الحزم قبل هذا الأمر حتى لا يغيّر حزم مشروعك الأصلي. التثبيت الآن داخل النسخة فقط." });
}

/** «تجاهل»: البطاقة ما ترجع في هذي الجلسة */
export function dismissPackages(s: Session) {
  if (!s.hasActiveWorktree) return;
  s.workspace.packagesDismissed = true;
  changed(s);
}

/** عند بداية جلسة في نسخة جديدة: ينفّذ اختيار المستخدم لهذا المشروع (الربط لو ما اختار). لو ما ينفع الربط تطلع البطاقة */
export async function applyPackagesChoice(s: Session): Promise<void> {
  const choice = readPackagesChoice(s.memory.scope);
  if (choice === "link" || choice === "main") {
    await linkAll(s).catch((err) => s.log.warn("تعذّر ربط حزم المشروع بالنسخة", { err }));
    if (choice === "main" && s.info().install?.shareCommand) {
      // مثل «ثبّت»: يبدأ قبل ما نرجع، فأول رسالة تنتظره
      const { plan, shared } = await planShared(s).catch((err) => (s.log.warn("تعذّر تثبيت الحزم في المشروع الأصلي", { err }), { plan: null, shared: null }));
      if (plan && shared) void s.installShared(plan, shared).catch((err) => s.log.warn("تعذّر بدء تثبيت الحزم في المشروع الأصلي", { err }));
    }
    return;
  }
  const install = choice === "ask" ? undefined : s.info().install;
  if (!install?.missing) return;
  if (choice === "never") return dismissPackages(s);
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
      `You are working in a separate git copy of the project, and its packages are not installed (no node_modules). SeeWork shows the user a card to link or install them (\`${info.command}\`). ` +
      "If a command fails because packages are missing, do not install them yourself: tell the user to use the install button on that card, and continue with what does not need them."
    );
  if (hasLinkedPackages(s.workspace))
    return (
      "# Packages in this session copy\n" +
      "The packages in node_modules here are links to the user's original project. Read and run from it normally, but never edit files inside it. " +
      "If you need to add, remove or reinstall packages, use the package manager as usual: SeeWork removes the links first, so the full install happens only in this copy."
    );
  return "";
}
