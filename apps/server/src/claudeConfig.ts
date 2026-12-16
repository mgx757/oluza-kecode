import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { atomicWriteFileSync } from "./atomic.js";
import { userDataDir } from "./datadir.js";
import { scope } from "./log.js";

/**
 * مجلد إعدادات Claude الخاص بـ Kecode (CLAUDE_CONFIG_DIR)، منفصل عن ~/.claude اللي تستخدمه الطرفية وClaude Desktop:
 * - تسجيل الدخول والخروج والجلسات والإعدادات هنا ما تأثر على أي Claude Code ثاني، ولا العكس.
 * - ~/.claude للقراءة فقط: ننسخ منه السكلز والوكلاء والأوامر والقواعد وCLAUDE.md (لو المستخدم ما طفّاها)، وملف محادثة
 *   جلسة قديمة من Kecode لما تُستأنف أول مرة.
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
      if (!sid) throw new Error("ما انعرف معرّف المستخدم الحالي");
      run("icacls.exe", [dir, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`, "/q"]);
      securedDir = dir;
    }
  } catch (err) {
    // نظام ملفات بدون صلاحيات (FAT مثلاً): نكمل، ونحاول مرة ثانية في التشغيل الجاي
    log.warn("تعذّر قصر مجلد Claude الخاص بـ Kecode على المستخدم الحالي", { err });
  }
  return dir;
}

// ------------------------------------------------------------------ البيئة

/**
 * متغيرات يحطها Claude Code أو Claude Desktop لأبنائه. لو Kecode انفتح من داخل واحد منهم يرثها، فتظهر جلساتنا باسم
 * claude-desktop وتنتظر تجديد الدخول من تطبيق ثاني. إعدادات المستخدم نفسه (Bedrock، الحدود، البروكسي…) تبقى.
 */
const INHERITED =
  /^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_JOB_DIR|CLAUDE_CONFIG_DIR|CLAUDE_SECURESTORAGE_CONFIG_DIR|CLAUDE_(AGENT_SDK|BG|PREVIEW)_\w+|CLAUDE_CODE_(ENTRYPOINT|EXECPATH|SIMPLE|ACCOUNT_UUID|USER_EMAIL|ORGANIZATION_UUID|SUBSCRIPTION_TYPE|RATE_LIMIT_TIER|CHILD_SESSION|CHILD_NOTES_DIR|OAUTH_TOKEN_FILE_DESCRIPTOR|(SESSION|HOST|SDK_HAS|MESSAGING|DESKTOP|STARTER|STARTUP)_\w+))$/i;
/** علامات إن التطبيق الأب هو اللي يعطي التوكن: وقتها CLAUDE_CODE_OAUTH_TOKEN حقه هو، مو إعداد من المستخدم */
const HOST_AUTH = /^CLAUDE_CODE_(SDK_HAS_\w*AUTH_REFRESH|HOST_AUTH_ENV_VAR|HOST_CREDS_FILE)$/i;

/** نسخة من بيئة الخادم لأي أمر Claude يشغّله Kecode: بدون الموروث، وبمجلد إعداداتنا */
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

// ------------------------------------------------------------------ نسخ السكلز والوكلاء وCLAUDE.md

/** المجلدات اللي ننسخها من ~/.claude (غيرها ما ينلمس) */
const COPIED_DIRS = ["skills", "agents", "commands", "rules"];
/** حدود كل عنصر (سكل كامل أو ملف): أكبر منها ينترك مع تحذير */
const MAX_ITEM_FILES = 2000;
const MAX_ITEM_BYTES = 50 * 1024 * 1024;
const MAX_DEPTH = 12;
const MAX_IMPORT_DEPTH = 5;

/** سجل اللي نسخناه: نعرف منه وش نحدّث ونحذف، وما نلمس شي أنشأه المستخدم أو Claude في مجلدنا */
const MANIFEST = ".kecode-copied.json";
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
    const raw = JSON.parse(readFileSync(path.join(dir, MANIFEST), "utf8")) as { files?: Manifest };
    return raw.files && typeof raw.files === "object" ? raw.files : {};
  } catch {
    return {};
  }
}

/** كل ملفات عنصر (يتبع الروابط: السكلز غالباً روابط)؛ null = تعدى الحد */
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
      else log.warn("ما نسخنا عنصراً من إعدادات Claude لأنه أكبر من الحد", { data: { item: `${dir}/${name}` } });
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

/**
 * يجهّز مجلدنا قبل تشغيل Claude ويحدّث النسخ من ~/.claude. باتجاه واحد: الملف اللي تغيّر عندنا بعد نسخه (أو أنشأه المستخدم
 * هنا) يبقى كما هو. share=false يشيل اللي نسخناه. الفشل ما يمنع التشغيل: أسوأ شي سكل ناقص أو قديم.
 */
export function syncClaudeConfig(share: boolean): void {
  const dest = ensureClaudeDir();
  const src = sharedClaudeDir();
  try {
    if (sameDir(src, dest)) return;
    const prev = readManifest(dest);
    const next: Manifest = {};
    let changed = 0;
    for (const rel of share ? wantedFiles(src) : []) {
      const key = fwd(rel);
      const from = path.join(src, rel);
      const to = path.join(dest, rel);
      try {
        const st = statSync(from);
        const old = prev[key];
        const there = existsSync(to);
        if (old && there && old.size === st.size && old.mtimeMs === st.mtimeMs) {
          next[key] = old;
          continue;
        }
        if (there && (!old || hashFile(to) !== old.hash)) {
          // نسخة المستخدم عندنا تغلب؛ نبقي السطر القديم حتى ما ننساها ولا نحذفها
          if (old) next[key] = old;
          continue;
        }
        mkdirSync(path.dirname(to), { recursive: true });
        copyFileSync(from, to);
        next[key] = { size: st.size, mtimeMs: st.mtimeMs, hash: hashFile(to) };
        changed++;
      } catch (err) {
        if (prev[key]) next[key] = prev[key];
        log.warn("تعذّر نسخ ملف من إعدادات Claude", { err, data: { file: key } });
      }
    }
    for (const [key, old] of Object.entries(prev)) {
      if (next[key]) continue;
      changed++;
      const file = path.resolve(dest, key);
      if (!file.startsWith(path.resolve(dest) + path.sep) || !existsSync(file) || hashFile(file) !== old.hash) continue;
      rmSync(file, { force: true });
      removeEmptyParents(path.dirname(file), dest);
    }
    if (!changed) return;
    atomicWriteFileSync(path.join(dest, MANIFEST), JSON.stringify({ v: 1, files: next }));
    log.info("حُدّثت نسخة السكلز والوكلاء وCLAUDE.md في مجلد Claude الخاص بـ Kecode", { data: { changed, files: Object.keys(next).length } });
  } catch (err) {
    log.warn("تعذّر تجهيز مجلد Claude الخاص بـ Kecode", { err });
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
 * جلسة Kecode من قبل الفصل: محادثتها في ~/.claude/projects. ننسخها (ما ننقلها) لمجلدنا أول ما تُستأنف، فيكمّل Claude بنفس
 * الذاكرة. المعرّف من سجل جلسات Kecode بس، فما ننسخ جلسات تطبيق ثاني. يرجع true لو نسخ.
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
    if (existsSync(path.join(from, id))) cpSync(path.join(from, id), path.join(to, id), { recursive: true });
    const tmp = path.join(to, `${id}.${randomUUID()}.tmp`);
    try {
      copyFileSync(path.join(from, `${id}.jsonl`), tmp);
      renameSync(tmp, path.join(to, `${id}.jsonl`));
    } finally {
      rmSync(tmp, { force: true });
    }
    log.info("نُسخت محادثة جلسة قديمة لمجلد Claude الخاص بـ Kecode", { data: { engineSessionId: id } });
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
