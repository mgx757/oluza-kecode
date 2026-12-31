import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { LEGACY_NAME } from "@seework/shared";
import { chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { atomicWriteFileSync } from "./atomic.js";
import { userDataDir } from "./datadir.js";
import { scope } from "./log.js";

/**
 * مجلد إعدادات Claude الخاص بـ SeeWork (CLAUDE_CONFIG_DIR)، منفصل عن ~/.claude اللي تستخدمه الطرفية وClaude Desktop:
 * - تسجيل الدخول والخروج والجلسات والإعدادات هنا ما تأثر على أي Claude Code ثاني، ولا العكس.
 * - ~/.claude للقراءة فقط: ننسخ منه الـ Skills والوكلاء والأوامر والقواعد وCLAUDE.md (لو المستخدم ما طفّاها)، وملف محادثة
 *   جلسة قديمة من SeeWork لما تُستأنف أول مرة.
 * - ما ننسخ أبداً بيانات الدخول (نسختين من نفس refresh token تبطل وحدة منهم الثانية)، ولا settings.json ولا ‎.claude.json
 *   (قواعد allow وhooks وخوادم MCP).
 */

const log = scope("server");

export const claudeConfigDir = () => path.join(userDataDir(), "claude");

let sharedOverride: string | undefined;
/** الاختبارات تبدّله حتى ما تنقرأ ملفات المستخدم الحقيقية أبداً */
export function setDefaultSharedClaudeDir(dir: string) {
  sharedOverride = dir;
}
/** مجلد Claude Code العام على الجهاز (للقراءة فقط) */
export const sharedClaudeDir = () => sharedOverride ?? (process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"));

// ------------------------------------------------------------------ صلاحيات المجلد

let securedDir: string | null = null;

/**
 * ينشئ المجلد ويقصر قراءته على المستخدم الحالي (فيه ‎.credentials.json والمحادثات). Claude يكتب الملف بوضع 0600 وهذا ما له
 * مفعول على ويندوز: الملف هناك يرث صلاحيات المجلد، فنضبط المجلد نفسه قبل أي تشغيل لـ Claude، وكل ملف جديد يرثها.
 */
export function ensureClaudeDir(): string {
  const dir = claudeConfigDir();
  try {
    const created = mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (process.platform !== "win32") {
      chmodSync(dir, 0o700);
      const credentials = path.join(dir, ".credentials.json");
      if (existsSync(credentials)) chmodSync(credentials, 0o600);
    } else if (created || securedDir !== dir) {
      const run = (exe: string, args: string[]) => execFileSync(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", exe), args, { encoding: "utf8", windowsHide: true, timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] });
      // بالمعرّف (SID) مو بالاسم: الاسم ممكن يتكرر بين الجهاز والدومين
      const sid = /S-1-[\d-]+/.exec(run("whoami.exe", ["/user", "/fo", "csv", "/nh"]))?.[0];
      if (!sid) throw new Error("تعذّر تحديد معرّف المستخدم الحالي");
      run("icacls.exe", [dir, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`, "/q"]);
      // ‎/inheritance:r يشيل الموروث بس: صلاحيات صريحة على المجلد (SYSTEM والمدراء مثلاً على حساب مدير) تبقى، فنشيلها
      const others = otherTrustees(dir, sid, run);
      if (others.length) {
        run("icacls.exe", [dir, "/remove", ...others.map((t) => `*${t}`), "/q"]);
        // لو واحد منهم كان المستخدم نفسه باسم مختصر (LA مثلاً) رجعت صلاحيته هنا
        run("icacls.exe", [dir, "/grant:r", `*${sid}:(OI)(CI)F`, "/q"]);
      }
      // ملف الدخول الموجود من قبل: صلاحياته الصريحة تنشال ويرث من المجلد بس
      const credentials = path.join(dir, ".credentials.json");
      if (existsSync(credentials)) run("icacls.exe", [credentials, "/reset", "/q"]);
      securedDir = dir;
    }
  } catch (err) {
    // نظام ملفات بدون صلاحيات (FAT مثلاً): نكمل، ونحاول مرة ثانية في التشغيل الجاي
    log.warn("تعذّر قصر مجلد Claude الخاص بـ SeeWork على المستخدم الحالي", { err });
  }
  return dir;
}

/**
 * أصحاب الصلاحيات الصريحة على المجلد غير المستخدم الحالي، كما يكتبهم ويندوز في SDDL: معرّف (S-1-…) أو اسم مختصر (BA، SY…)،
 * وicacls يقبل الاثنين بعد *. القراءة بـ ‎/save لأنها ما تحتاج صلاحيات خاصة، والنص ما يتأثر بلغة النظام
 */
function otherTrustees(dir: string, sid: string, run: (exe: string, args: string[]) => string): string[] {
  const out = path.join(os.tmpdir(), `seework-acl-${process.pid}-${randomUUID()}.txt`);
  try {
    run("icacls.exe", [dir, "/save", out, "/q"]);
    const sddl = readFileSync(out, "utf16le");
    return [...new Set([...sddl.matchAll(/\(([^)]*)\)/g)].map((m) => m[1]!.split(";")[5]).filter((t): t is string => !!t && /^[A-Z]{2}$|^S-1-[\d-]+$/.test(t) && t !== sid))];
  } finally {
    rmSync(out, { force: true });
  }
}

// ------------------------------------------------------------------ البيئة

/**
 * متغيرات يحطها Claude Code أو Claude Desktop لأبنائه. لو SeeWork انفتح من داخل واحد منهم يرثها، فتظهر جلساتنا باسم
 * claude-desktop وتنتظر تجديد الدخول من تطبيق ثاني. إعدادات المستخدم نفسه (Bedrock، الحدود، البروكسي…) تبقى.
 */
const INHERITED =
  /^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_JOB_DIR|CLAUDE_CONFIG_DIR|CLAUDE_SECURESTORAGE_CONFIG_DIR|CLAUDE_(AGENT_SDK|BG|PREVIEW)_\w+|CLAUDE_CODE_(ENTRYPOINT|EXECPATH|SIMPLE|ACCOUNT_UUID|USER_EMAIL|ORGANIZATION_UUID|SUBSCRIPTION_TYPE|RATE_LIMIT_TIER|CHILD_SESSION|CHILD_NOTES_DIR|OAUTH_TOKEN_FILE_DESCRIPTOR|(SESSION|HOST|SDK_HAS|MESSAGING|DESKTOP|STARTER|STARTUP)_\w+))$/i;
/** علامات إن التطبيق الأب هو اللي يعطي التوكن: وقتها CLAUDE_CODE_OAUTH_TOKEN حقه هو، مو إعداد من المستخدم */
const HOST_AUTH = /^CLAUDE_CODE_(SDK_HAS_\w*AUTH_REFRESH|HOST_AUTH_ENV_VAR|HOST_CREDS_FILE)$/i;

/** نسخة من بيئة الخادم لأي أمر Claude يشغّله SeeWork: بدون الموروث، وبمجلد إعداداتنا */
export function ownClaudeEnv(source: NodeJS.ProcessEnv): Record<string, string | undefined> {
  const hosted = Object.keys(source).some((k) => HOST_AUTH.test(k));
  const env: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(source)) {
    if (INHERITED.test(k) || (hosted && /^CLAUDE_CODE_OAUTH_(TOKEN|SCOPES)$/i.test(k))) continue;
    env[k] = v;
  }
  env.CLAUDE_CONFIG_DIR = ensureClaudeDir();
  return env;
}

// ------------------------------------------------------------------ نسخ الـ Skills والوكلاء وCLAUDE.md

/** المجلدات اللي ننسخها من ~/.claude (غيرها ما ينلمس) */
const COPIED_DIRS = ["skills", "agents", "commands", "rules"];
/** حدود كل عنصر (سكل كامل أو ملف): أكبر منها ينترك مع تحذير */
const MAX_ITEM_FILES = 2000;
const MAX_ITEM_BYTES = 50 * 1024 * 1024;
const MAX_DEPTH = 12;
const MAX_IMPORT_DEPTH = 5;

/** سجل اللي نسخناه: نعرف منه وش نحدّث ونحذف، فما نلمس شي أنشأه المستخدم أو Claude في مجلدنا */
const MANIFEST = ".seework-copied.json";
const LEGACY_MANIFEST = `.${LEGACY_NAME}-copied.json`;
interface Copied {
  size: number;
  mtimeMs: number;
  hash: string;
}
type Manifest = Record<string, Copied>;

const hashFile = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
const fwd = (p: string) => p.split(path.sep).join("/");

function readManifest(dir: string): Manifest {
  try {
    const raw = JSON.parse(readFileSync(path.join(dir, existsSync(path.join(dir, MANIFEST)) ? MANIFEST : LEGACY_MANIFEST), "utf8")) as { files?: Manifest };
    return raw.files && typeof raw.files === "object" ? raw.files : {};
  } catch {
    return {};
  }
}

/** كل ملفات عنصر (يتبع الروابط: الـ Skills غالباً روابط)؛ null = تعدى الحد */
function filesOf(root: string, rel: string): string[] | null {
  const out: string[] = [];
  let bytes = 0;
  const walk = (r: string, depth: number): boolean => {
    const full = path.join(root, r);
    const st = statSync(full, { throwIfNoEntry: false });
    if (!st) return true;
    if (st.isFile()) {
      bytes += st.size;
      out.push(r);
      return out.length <= MAX_ITEM_FILES && bytes <= MAX_ITEM_BYTES;
    }
    if (!st.isDirectory() || path.basename(r) === ".git") return true;
    return depth < MAX_DEPTH && readdirSync(full).every((n) => walk(path.join(r, n), depth + 1));
  };
  return walk(rel, 0) ? out : null;
}

/** CLAUDE.md وملفات ‎.md اللي يستوردها بـ @ بمسار نسبي (تنكسر لو نسخناه لحاله)؛ خارج المجلد يبقى مرجعه كما هو */
function claudeMdFiles(root: string): string[] {
  const seen = new Set<string>();
  const add = (rel: string, depth: number) => {
    const full = path.join(root, rel);
    if (seen.has(rel) || depth > MAX_IMPORT_DEPTH || !statSync(full, { throwIfNoEntry: false })?.isFile()) return;
    seen.add(rel);
    for (const m of readFileSync(full, "utf8").matchAll(/(?:^|\s)@([^\s`]+\.md)\b/g)) {
      if (m[1].startsWith("~") || path.isAbsolute(m[1])) continue;
      const target = path.relative(root, path.resolve(path.dirname(full), m[1]));
      if (!target.startsWith("..") && !path.isAbsolute(target)) add(target, depth + 1);
    }
  };
  add("CLAUDE.md", 0);
  return [...seen];
}

function wantedFiles(root: string): string[] {
  const out = new Set(claudeMdFiles(root));
  for (const dir of COPIED_DIRS) {
    if (!statSync(path.join(root, dir), { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const name of readdirSync(path.join(root, dir))) {
      const files = filesOf(root, path.join(dir, name));
      if (files) for (const f of files) out.add(f);
      else log.warn("لم يُنسخ عنصر من إعدادات Claude لأنه أكبر من الحد", { data: { item: `${dir}/${name}` } });
    }
  }
  return [...out];
}

const sameDir = (a: string, b: string) => {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return path.resolve(a) === path.resolve(b);
  }
};

/** مجلداتنا: مرآة لـ ~/.claude (CLAUDE.md واستيراداته خارجها: تعديل المستخدم لها هنا يبقى) */
const isMirrored = (key: string) => COPIED_DIRS.includes(key.split("/")[0]);

/**
 * مسار نقدر نكتبه أو نحذفه: من اللي ننسخه فقط (مو بيانات الدخول ولا الإعدادات، حتى لو السجل تالف)، وبدون أي رابط في
 * الطريق، لأن رابطاً في مجلدنا ممكن يوصل لـ ~/.claude نفسه فنحذف الأصل.
 */
function isOurs(dest: string, key: string): boolean {
  if (!isMirrored(key) && !/\.md$/i.test(key)) return false;
  if (fwd(path.relative(dest, path.resolve(dest, key))) !== key || key.startsWith("../")) return false;
  let p = dest;
  for (const part of key.split("/")) {
    p = path.join(p, part);
    const st = lstatSync(p, { throwIfNoEntry: false });
    if (!st) return true;
    if (st.isSymbolicLink()) return false;
  }
  return true;
}

/**
 * يجهّز مجلدنا قبل تشغيل Claude ويحدّث النسخ من ~/.claude، باتجاه واحد. مجلدات COPIED_DIRS مرآة: اللي انحذف أو تغيّر اسمه
 * في الأصل تنحذف نسخته، والأصل يغلب لو تغيّر. اللي ما نسخناه (أنشأه المستخدم أو Claude هنا) ما ينلمس.
 * share=false يشيل اللي نسخناه إلا المعدّل هنا. الفشل ما يمنع التشغيل: أسوأ شي سكل ناقص أو قديم.
 */
export function syncClaudeConfig(share: boolean): void {
  const dest = ensureClaudeDir();
  const src = sharedClaudeDir();
  try {
    if (sameDir(src, dest)) return;
    const files = readManifest(dest);
    const want = share ? wantedFiles(src).map(fwd) : [];
    const wanted = new Set(want);
    let changed = 0;
    // الحذف قبل النسخ: تغيير حالة أحرف الاسم (Foo ← foo) نفس الملف على ويندوز، فلو نسخنا أول حذفنا الجديد
    for (const [key, old] of Object.entries(files)) {
      if (wanted.has(key)) continue;
      const file = path.join(dest, key);
      try {
        if (isOurs(dest, key) && existsSync(file)) {
          if (!(share && isMirrored(key)) && hashFile(file) !== old.hash) continue;
          rmSync(file, { force: true });
          removeEmptyParents(path.dirname(file), dest);
        }
        delete files[key];
        changed++;
      } catch (err) {
        // ملف مقفول: يبقى في السجل ونحاول في التشغيل الجاي
        log.warn("تعذّر حذف نسخة قديمة من مجلد Claude الخاص بـ SeeWork", { err, data: { file: key } });
      }
    }
    for (const key of want) {
      const from = path.join(src, key);
      const to = path.join(dest, key);
      try {
        if (!isOurs(dest, key)) continue;
        const st = statSync(from);
        const old = files[key];
        const there = existsSync(to);
        if (old && there && old.size === st.size && old.mtimeMs === st.mtimeMs) continue;
        if (there) {
          const hash = hashFile(to);
          // موجود قبلنا بنفس الاسم: حق المستخدم، إلا لو مطابق للأصل (السجل انفقد)
          if (!old && hash !== hashFile(from)) continue;
          if (old && hash !== old.hash && !isMirrored(key)) continue;
        }
        mkdirSync(path.dirname(to), { recursive: true });
        copyFileSync(from, to);
        // ملف للقراءة فقط في الأصل ينتسخ بنفس الخاصية، وبعدها ما نقدر نحدّثه
        chmodSync(to, st.mode | 0o200);
        files[key] = { size: st.size, mtimeMs: st.mtimeMs, hash: hashFile(to) };
        changed++;
      } catch (err) {
        log.warn("تعذّر نسخ ملف من إعدادات Claude", { err, data: { file: key } });
      }
    }
    if (!changed) return;
    atomicWriteFileSync(path.join(dest, MANIFEST), JSON.stringify({ v: 1, files }));
    log.info("حُدّثت نسخة الـ Skills والوكلاء وCLAUDE.md في مجلد Claude الخاص بـ SeeWork", { data: { changed, files: Object.keys(files).length } });
  } catch (err) {
    log.warn("تعذّر تحديث نسخة الـ Skills والوكلاء وCLAUDE.md", { err });
  }
}

function removeEmptyParents(dir: string, root: string) {
  for (let d = dir; d !== root && d.startsWith(root + path.sep); d = path.dirname(d)) {
    try {
      rmdirSync(d);
    } catch {
      return; // فيه ملفات ثانية
    }
  }
}

// ------------------------------------------------------------------ الجلسات القديمة

const SESSION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function findTranscript(root: string, id: string): string | null {
  const projects = path.join(root, "projects");
  if (!existsSync(projects)) return null;
  return readdirSync(projects).find((p) => existsSync(path.join(projects, p, `${id}.jsonl`))) ?? null;
}

/**
 * جلسة SeeWork من قبل الفصل: محادثتها في ~/.claude/projects. ننسخها (ما ننقلها) لمجلدنا أول ما تُستأنف، فيكمّل Claude بنفس
 * الذاكرة، والأصل ما ينكتب فيه ولا ينحذف (والروابط تنتسخ كملفات، حتى ما يكتب Claude في الأصل عن طريقها). المعرّف من سجل جلسات SeeWork بس، فما ننسخ جلسات تطبيق ثاني. يرجع true لو نسخ.
 */
export function importTranscript(id: string): boolean {
  if (!SESSION_ID.test(id)) return false;
  const own = claudeConfigDir();
  const shared = sharedClaudeDir();
  try {
    if (sameDir(shared, own) || findTranscript(own, id)) return false;
    const project = findTranscript(shared, id);
    if (!project) return false;
    const from = path.join(shared, "projects", project);
    const to = path.join(own, "projects", project);
    mkdirSync(to, { recursive: true });
    // مخرجات الأدوات الكبيرة (لو فيه) قبل المحادثة: وجود ملف المحادثة = النسخ اكتمل
    if (existsSync(path.join(from, id))) cpSync(path.join(from, id), path.join(to, id), { recursive: true, dereference: true });
    const tmp = path.join(to, `${id}.${randomUUID()}.tmp`);
    try {
      copyFileSync(path.join(from, `${id}.jsonl`), tmp);
      chmodSync(tmp, 0o600);
      renameSync(tmp, path.join(to, `${id}.jsonl`));
    } finally {
      rmSync(tmp, { force: true });
    }
    log.info("نُسخت محادثة جلسة قديمة إلى مجلد Claude الخاص بـ SeeWork", { data: { engineSessionId: id } });
    return true;
  } catch (err) {
    log.warn("تعذّر نسخ محادثة جلسة قديمة", { err, data: { engineSessionId: id } });
    return false;
  }
}

/**
 * إعدادات المؤسسة اللي حمّلها Claude في مجلدنا (remote-settings.json): resolveSettings يشتغل داخل الخادم ويقرأ ~/.claude،
 * فنمررها له بأنفسنا حتى يشوف فحص عنوان API نفس اللي يشوفه Claude
 */
export function ownRemoteSettings(): Record<string, unknown> | undefined {
  const file = path.join(claudeConfigDir(), "remote-settings.json");
  if (!existsSync(file)) return undefined;
  const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : undefined;
}
