import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { claudeKeyEnv, claudeLoginEnv, sdkSettingsResolver } from "../src/claudeAuth.js";
import { claudeConfigDir, ensureClaudeDir, importTranscript, ownClaudeEnv, setDefaultSharedClaudeDir, syncClaudeConfig } from "../src/claudeConfig.js";
import { ClaudeAdapter } from "../src/engines/claude.js";
import type { EngineHost } from "../src/engines/types.js";
import { isSensitivePath } from "@seework/shared";
import { getLogger, Logger, scope, setLogger } from "../src/log.js";
import { startFakeAnthropic } from "./fake-anthropic.js";

/** مجلد Claude المستقل: كله على مجلدات مؤقتة، و«~/.claude» هنا مجلد وهمي */
const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "seework-claude-config-")));
const prevData = process.env.SEEWORK_DATA_DIR;
let shared: string;
let own: string;
let n = 0;

const put = (base: string, rel: string, text: string) => {
  const f = path.join(base, rel);
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, text);
};
const read = (base: string, rel: string) => readFileSync(path.join(base, rel), "utf8");
/** كل ملفات المجلد بمحتواها ووقت تعديلها: نتأكد إن ~/.claude ما انلمس */
const snapshot = (dir: string): string[] =>
  (readdirSync(dir, { recursive: true }) as string[]).sort().map((f) => {
    const st = statSync(path.join(dir, f));
    return st.isFile() ? `${f}:${st.mtimeMs}:${readFileSync(path.join(dir, f), "utf8")}` : f;
  });

// توكنات وهمية بشكل الحقيقية (مجمّعة حتى ما يحسبها فاحص الأسرار تسريباً)
const ACCESS = ["sk", "ant", "oat01", "FakeAccess0".repeat(8)].join("-");
const REFRESH = ["sk", "ant", "ort01", "FakeRefresh0".repeat(8)].join("-");
const CREDENTIALS = { claudeAiOauth: { accessToken: ACCESS, refreshToken: REFRESH, expiresAt: 4102444800000, scopes: ["user:inference", "user:profile"], subscriptionType: "pro" } };

beforeEach(() => {
  const dir = path.join(root, String(++n));
  shared = path.join(dir, "shared");
  mkdirSync(shared, { recursive: true });
  process.env.SEEWORK_DATA_DIR = path.join(dir, "data");
  own = claudeConfigDir();
  setDefaultSharedClaudeDir(shared);
});

afterAll(() => {
  process.env.SEEWORK_DATA_DIR = prevData;
  setDefaultSharedClaudeDir(path.join(root, "none"));
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe("بيئة Claude المستقلة", () => {
  it("مجلد SeeWork دايماً، حتى لو CLAUDE_CONFIG_DIR معرّف في النظام، في طريقة الدخول وطريقة المفتاح", () => {
    const source = { PATH: "/bin", CLAUDE_CONFIG_DIR: "/home/u/.claude", claude_securestorage_config_dir: "/x" };
    expect(claudeLoginEnv(source)).toEqual({ PATH: "/bin", CLAUDE_CONFIG_DIR: own });
    expect(claudeKeyEnv(source, "k").CLAUDE_CONFIG_DIR).toBe(own);
    expect(source.CLAUDE_CONFIG_DIR).toBe("/home/u/.claude");
  });

  it("الموروث من Claude Desktop ينشال ومعه توكنه، وإعدادات المستخدم تبقى", () => {
    const env = ownClaudeEnv({
      CLAUDECODE: "1", CLAUDE_CODE_ENTRYPOINT: "claude-desktop", CLAUDE_CODE_SESSION_ID: "s", CLAUDE_CODE_CHILD_SESSION: "1", CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH: "1",
      CLAUDE_CODE_MESSAGING_SOCKET: "m", CLAUDE_CODE_ACCOUNT_UUID: "a", CLAUDE_CODE_OAUTH_TOKEN: "host-token", CLAUDE_AGENT_SDK_VERSION: "1",
      CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CODE_MAX_OUTPUT_TOKENS: "9", HTTPS_PROXY: "p",
    });
    expect(env).toEqual({ CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CODE_MAX_OUTPUT_TOKENS: "9", HTTPS_PROXY: "p", CLAUDE_CONFIG_DIR: own });
  });

  it("CLAUDE_CODE_OAUTH_TOKEN اللي حطه المستخدم بنفسه (بدون تطبيق أب) يبقى", () => {
    expect(ownClaudeEnv({ CLAUDE_CODE_OAUTH_TOKEN: "mine" }).CLAUDE_CODE_OAUTH_TOKEN).toBe("mine");
  });

  it("فحص عنوان API يشوف إعدادات المؤسسة المحمّلة في مجلد SeeWork", async () => {
    put(own, "remote-settings.json", JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://gw.example" } }));
    const managed = (await sdkSettingsResolver(root)).find((s) => s.source === "managed");
    expect(managed?.settings.env?.ANTHROPIC_BASE_URL).toBe("https://gw.example");
  });
});

describe("نسخ السكلز والوكلاء وCLAUDE.md", () => {
  it("ينسخ المطلوب بس: ولا بيانات دخول ولا إعدادات ولا جلسات، وما يلمس الأصل", () => {
    put(shared, "skills/a/SKILL.md", "skill a");
    put(shared, "skills/a/scripts/run.mjs", "run");
    put(shared, "skills/a/.git/config", "git");
    put(shared, "agents/b.md", "agent b");
    put(shared, "commands/x/c.md", "cmd c");
    put(shared, "rules/r.md", "rule");
    put(shared, "CLAUDE.md", "hi @RTK.md and @docs/more.md, mail me@x.md @~/else.md @../outside.md");
    put(shared, "RTK.md", "rtk");
    put(shared, "docs/more.md", "more");
    put(path.dirname(shared), "outside.md", "outside");
    for (const f of [".credentials.json", ".claude.json", "settings.json", "settings.local.json", "projects/p/s.jsonl", "plugins/p.json", "history.jsonl", "other.md"]) put(shared, f, "{}");
    const before = snapshot(shared);
    syncClaudeConfig(true);
    const copied = (readdirSync(own, { recursive: true }) as string[]).filter((f) => statSync(path.join(own, f)).isFile()).map((f) => f.split(path.sep).join("/")).sort();
    expect(copied).toEqual([".seework-copied.json", "CLAUDE.md", "RTK.md", "agents/b.md", "commands/x/c.md", "docs/more.md", "rules/r.md", "skills/a/SKILL.md", "skills/a/scripts/run.mjs"]);
    expect(snapshot(shared)).toEqual(before);
  });

  it("يحدّث اللي تغيّر ويشيل اللي انحذف من الأصل، ومجلده الفاضي", () => {
    put(shared, "skills/a/SKILL.md", "v1");
    put(shared, "skills/gone/SKILL.md", "x");
    syncClaudeConfig(true);
    // ما نسخناها: ما تنلمس مهما صار في الأصل
    const untouched = { ".credentials.json": "cred", "settings.json": "{}", "projects/p/s.jsonl": "s", "plugins/x.md": "p", "notes.md": "n", "skills/mine/SKILL.md": "mine" };
    for (const [f, text] of Object.entries(untouched)) put(own, f, text);
    put(shared, "skills/a/SKILL.md", "version 2");
    rmSync(path.join(shared, "skills/gone"), { recursive: true });
    syncClaudeConfig(true);
    expect(read(own, "skills/a/SKILL.md")).toBe("version 2");
    expect(existsSync(path.join(own, "skills/gone"))).toBe(false);
    for (const [f, text] of Object.entries(untouched)) expect(read(own, f)).toBe(text);
    // الأصل انحذف كله: نسخنا تروح، والباقي مكانه
    rmSync(shared, { recursive: true });
    syncClaudeConfig(true);
    expect(existsSync(path.join(own, "skills/a"))).toBe(false);
    for (const [f, text] of Object.entries(untouched)) expect(read(own, f)).toBe(text);
  });

  it("تغيير الاسم: القديم يروح والجديد يجي من أول تشغيل، حتى لو الفرق بس في حالة الأحرف", () => {
    for (const d of ["skills/old", "skills/Case"]) put(shared, `${d}/SKILL.md`, d);
    for (const f of ["agents/old.md", "commands/old.md", "rules/old.md"]) put(shared, f, f);
    syncClaudeConfig(true);
    renameSync(path.join(shared, "skills/old"), path.join(shared, "skills/new"));
    renameSync(path.join(shared, "skills/Case"), path.join(shared, "skills/case"));
    for (const d of ["agents", "commands", "rules"]) renameSync(path.join(shared, d, "old.md"), path.join(shared, d, "new.md"));
    syncClaudeConfig(true);
    expect(readdirSync(path.join(own, "skills")).sort()).toEqual(["case", "new"]);
    expect(read(own, "skills/case/SKILL.md")).toBe("skills/Case");
    for (const d of ["agents", "commands", "rules"]) expect(readdirSync(path.join(own, d))).toEqual(["new.md"]);
  });

  it("نسخة تعدّلت في مجلد SeeWork: ما تمنع المرآة (تنحذف مع الأصل وتتحدّث معه)", () => {
    put(shared, "skills/a/SKILL.md", "a");
    put(shared, "skills/b/SKILL.md", "b");
    syncClaudeConfig(true);
    put(own, "skills/a/SKILL.md", "edited");
    put(own, "skills/b/SKILL.md", "edited");
    rmSync(path.join(shared, "skills/a"), { recursive: true });
    put(shared, "skills/b/SKILL.md", "b version 2");
    syncClaudeConfig(true);
    expect(existsSync(path.join(own, "skills/a"))).toBe(false);
    expect(read(own, "skills/b/SKILL.md")).toBe("b version 2");
  });

  it("سجل النسخ انفقد: النسخ المطابقة ترجع له فتنحذف مع أصلها", () => {
    put(shared, "skills/a/SKILL.md", "a");
    syncClaudeConfig(true);
    rmSync(path.join(own, ".seework-copied.json"));
    syncClaudeConfig(true);
    rmSync(path.join(shared, "skills/a"), { recursive: true });
    syncClaudeConfig(true);
    expect(existsSync(path.join(own, "skills/a"))).toBe(false);
  });

  it("سجل تالف يذكر ملفات مو حقنا: ما ينحذف شي", () => {
    const outside = path.join(path.dirname(own), "outside.md");
    const keys = [".credentials.json", "settings.json", "projects/p/s.jsonl", "../outside.md", "skills/../../outside.md", "skills\\..\\..\\outside.md", outside];
    for (const f of keys.slice(0, 3)) put(own, f, "x");
    writeFileSync(outside, "x");
    put(own, ".seework-copied.json", JSON.stringify({ v: 1, files: Object.fromEntries(keys.map((k) => [k, { size: 1, mtimeMs: 1, hash: createHash("sha256").update("x").digest("hex") }])) }));
    syncClaudeConfig(true);
    syncClaudeConfig(false);
    for (const f of keys.slice(0, 3)) expect(read(own, f)).toBe("x");
    expect(readFileSync(outside, "utf8")).toBe("x");
  });

  it("المستخدم ربط skills في مجلد SeeWork بالأصل: الأصل ما ينحذف ولا ينكتب فيه", () => {
    put(shared, "skills/a/SKILL.md", "a");
    syncClaudeConfig(true);
    rmSync(path.join(own, "skills"), { recursive: true });
    symlinkSync(path.join(shared, "skills"), path.join(own, "skills"), "junction");
    const before = snapshot(shared);
    syncClaudeConfig(true);
    syncClaudeConfig(false);
    expect(snapshot(shared)).toEqual(before);
  });

  it("اللي انشأه أو عدّله المستخدم في مجلد SeeWork يبقى، حتى مع إيقاف النسخ", () => {
    put(own, "skills/mine/SKILL.md", "mine");
    put(own, "agents/same.md", "my own");
    put(shared, "agents/same.md", "shared");
    put(shared, "CLAUDE.md", "v1");
    put(shared, "skills/a/SKILL.md", "a");
    syncClaudeConfig(true);
    expect(read(own, "agents/same.md")).toBe("my own");
    put(own, "CLAUDE.md", "edited here");
    put(shared, "CLAUDE.md", "v2 from shared");
    syncClaudeConfig(true);
    expect(read(own, "CLAUDE.md")).toBe("edited here");
    syncClaudeConfig(false);
    expect(read(own, "CLAUDE.md")).toBe("edited here");
    expect(read(own, "skills/mine/SKILL.md")).toBe("mine");
    expect(read(own, "agents/same.md")).toBe("my own");
    expect(existsSync(path.join(own, "skills/a"))).toBe(false);
  });

  it("بدون ~/.claude أصلاً: المجلد ينشأ وما فيه خطأ", () => {
    rmSync(shared, { recursive: true });
    syncClaudeConfig(true);
    expect(existsSync(own)).toBe(true);
  });
});

describe("الجلسات القديمة", () => {
  const id = "11111111-2222-4333-8444-555555555555";

  it("تنتسخ مرة وحدة مع مجلد مخرجاتها، والنسخة اللي عندنا ما تنكتب فوقها", () => {
    put(shared, `projects/D--w/${id}.jsonl`, "old");
    put(shared, `projects/D--w/${id}/tool-results/1.txt`, "out");
    put(shared, "projects/D--w/99999999-2222-4333-8444-555555555555.jsonl", "someone else");
    const before = snapshot(shared);
    expect(importTranscript(id)).toBe(true);
    expect(read(own, `projects/D--w/${id}/tool-results/1.txt`)).toBe("out");
    expect(readdirSync(path.join(own, "projects/D--w")).sort()).toEqual([id, `${id}.jsonl`]);
    put(own, `projects/D--w/${id}.jsonl`, "old + new turns");
    expect(importTranscript(id)).toBe(false);
    expect(read(own, `projects/D--w/${id}.jsonl`)).toBe("old + new turns");
    expect(snapshot(shared)).toEqual(before);
  });

  it("نسخ فقط: الأصل للقراءة فقط وفيه رابط، والكتابة في نسختنا ما توصل له", () => {
    put(shared, `projects/D--w/${id}.jsonl`, "old");
    put(shared, "elsewhere/out.txt", "out");
    mkdirSync(path.join(shared, `projects/D--w/${id}`));
    symlinkSync(path.join(shared, "elsewhere"), path.join(shared, `projects/D--w/${id}/linked`), "junction");
    const source = path.join(shared, `projects/D--w/${id}.jsonl`);
    chmodSync(source, 0o444);
    const before = { files: snapshot(shared), ino: statSync(source).ino };
    expect(importTranscript(id)).toBe(true);
    writeFileSync(path.join(own, `projects/D--w/${id}.jsonl`), "new turn", { flag: "a" });
    writeFileSync(path.join(own, `projects/D--w/${id}/linked/out.txt`), "changed");
    expect(read(own, `projects/D--w/${id}.jsonl`)).toBe("oldnew turn");
    expect({ files: snapshot(shared), ino: statSync(source).ino }).toEqual(before);
    chmodSync(source, 0o644);
  });

  it("معرّف مو UUID أو مو موجود: ما يسوي شي", () => {
    put(shared, "projects/D--w/x.jsonl", "x");
    expect(importTranscript("../D--w/x")).toBe(false);
    expect(importTranscript("x")).toBe(false);
    expect(importTranscript(id)).toBe(false);
  });
});

describe("ملف الدخول", () => {
  it.runIf(process.platform === "win32")("ويندوز: المستخدم الحالي وحده له صلاحية، للملف الموجود من قبل وللجديد", () => {
    put(own, ".credentials.json", "{}");
    // المسار كامل: PATH ممكن يكون فيه whoami حق Git
    const sys = (exe: string) => path.join(process.env.SystemRoot!, "System32", exe);
    // مثل حساب مدير (جهاز CI): صلاحيات صريحة لـ SYSTEM والمدراء على المجلد والملف، و‎/inheritance:r ما يشيلها
    execFileSync(sys("icacls.exe"), [own, "/grant", "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F", "/q"], { stdio: "ignore" });
    execFileSync(sys("icacls.exe"), [path.join(own, ".credentials.json"), "/grant", "*S-1-5-32-544:F", "/q"], { stdio: "ignore" });
    ensureClaudeDir();
    put(own, "later.json", "{}");
    const sid = /S-1-[\d-]+/.exec(execFileSync(sys("whoami.exe"), ["/user", "/fo", "csv", "/nh"], { encoding: "utf8" }))![0];
    for (const f of [own, path.join(own, ".credentials.json"), path.join(own, "later.json")]) {
      const out = path.join(path.dirname(own), "acl.txt");
      execFileSync(sys("icacls.exe"), [f, "/save", out], { stdio: "ignore" });
      const acl = readFileSync(out, "utf16le");
      const aces = [...acl.matchAll(/\(([^)]*)\)/g)].map((m) => m[1].split(";"));
      // صف واحد: سماح كامل للمستخدم (LA = حساب المدير المحلي كما يكتبه ويندوز في SDDL). الرسالة فيها الصلاحيات كاملة لو فشل
      expect(aces, `${path.basename(f)} (user ${sid}): ${acl.replace(/\0/g, "").trim()}`).toHaveLength(1);
      expect([aces[0][0], aces[0][2]]).toEqual(["A", "FA"]);
      expect([sid, "LA"]).toContain(aces[0][5]);
    }
  });

  it.runIf(process.platform !== "win32")("غير ويندوز: المجلد 0700 والملف 0600", () => {
    put(own, ".credentials.json", "{}");
    chmodSync(own, 0o755);
    chmodSync(path.join(own, ".credentials.json"), 0o644);
    ensureClaudeDir();
    expect(statSync(own).mode & 0o777).toBe(0o700);
    expect(statSync(path.join(own, ".credentials.json")).mode & 0o777).toBe(0o600);
  });

  it("التوكنات تنمسح من السجل بأي شكل، والملف مصنّف حساس", () => {
    const dir = path.join(root, "redact-logs");
    const logger = new Logger({ dir, level: "debug", console: false });
    const text = JSON.stringify(CREDENTIALS);
    logger.write("error", "server", text, { err: new Error(text), data: { note: text, body: `Bearer ${ACCESS}` } });
    logger.write("debug", "engine:claude", `stderr ${ACCESS} ${REFRESH}`);
    const logged = readdirSync(dir).map((f) => readFileSync(path.join(dir, f), "utf8")).join("");
    expect(logged).toContain("stderr");
    for (const t of [ACCESS, REFRESH]) expect(logged).not.toContain(t);
    expect(isSensitivePath(path.join(own, ".credentials.json"))).toBe(true);
  });
});

/** Claude Code الحقيقي (المرفق مع SDK) على خادم وهمي وتوكن وهمي: الفصل كامل من أوله لآخره */
describe("Claude الحقيقي في المجلد المستقل", () => {
  let fake: Awaited<ReturnType<typeof startFakeAnthropic>>;
  const saved: Record<string, string | undefined> = {};
  beforeAll(async () => {
    fake = await startFakeAnthropic();
    // أي طلب لغير الخادم الوهمي يروح لبروكسي ميت: الاختبار ما يطلع للإنترنت
    const env = { ANTHROPIC_BASE_URL: fake.url, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", HTTPS_PROXY: "http://127.0.0.1:9", NO_PROXY: "127.0.0.1,localhost", CLAUDE_CODE_ENTRYPOINT: "claude-desktop" };
    for (const [k, v] of Object.entries(env)) {
      saved[k] = process.env[k];
      process.env[k] = v;
    }
  });
  afterAll(async () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await fake?.stop();
  });

  async function turn(cwd: string, text: string, resumeId?: string) {
    const out = { id: "", errors: [] as string[], done: false, resumeFailed: false, texts: [] as string[] };
    const host: EngineHost = {
      onText: (t) => void out.texts.push(`text:${t}`),
      onTextDelta: (t, first) => void out.texts.push(`${first ? "first" : "delta"}:${t}`),
      onToolUse: () => {},
      requestApproval: async () => ({ approved: false, reason: "x" }),
      onToolDone: () => {},
      onTurnDone: () => void (out.done = true),
      onError: (m) => void out.errors.push(m),
      onEnded: () => {},
      onEngineSessionId: (id) => void (out.id = id),
      onResumeFailed: () => void (out.resumeFailed = true),
    };
    const a = new ClaudeAdapter(() => ({ mode: "claudeLogin" }));
    a.start({ cwd, uploadsDir: path.join(root, "uploads"), log: scope("engine:claude"), resumeId }, host);
    a.send(text, []);
    for (let i = 0; i < 900 && !out.done && !out.errors.length; i++) await new Promise((r) => setTimeout(r, 50));
    await a.close();
    return out;
  }

  it("يستخدم دخول مجلده، ويحمّل النسخ، ويكتب جلساته عنده، ويكمّل جلسة قديمة من ~/.claude", async () => {
    const cwd = path.join(root, "proj");
    mkdirSync(cwd, { recursive: true });
    put(shared, "CLAUDE.md", "SHARED_MEMORY_PROBE");
    put(shared, "skills/pskill/SKILL.md", "---\nname: pskill\ndescription: SKILL_PROBE\n---\nhi\n");
    put(shared, ".credentials.json", JSON.stringify({ claudeAiOauth: null }));
    put(own, ".credentials.json", JSON.stringify(CREDENTIALS));
    const prevLogger = getLogger();
    setLogger(new Logger({ dir: path.join(path.dirname(own), "logs"), level: "debug", console: false }));
    const before = snapshot(shared);
    fake.reset([], "تم");
    const first = await turn(cwd, "FIRST_MESSAGE_PROBE");
    expect(first.errors).toEqual([]);
    // الرد ينبث وهو ينكتب، وبعده النص كاملاً
    expect(first.texts).toEqual(["first:تم", "text:تم"]);
    expect(fake.bodies.join("\n")).toContain("SHARED_MEMORY_PROBE");
    expect(fake.bodies.join("\n")).toContain("SKILL_PROBE");
    const projects = path.join(own, "projects");
    const slug = readdirSync(projects).find((p) => existsSync(path.join(projects, p, `${first.id}.jsonl`)));
    expect(slug).toBeTruthy();
    // هوية الجلسة حقنا، مو claude-desktop الموروثة من البيئة
    expect(read(projects, `${slug}/${first.id}.jsonl`)).not.toContain("claude-desktop");
    expect(snapshot(shared)).toEqual(before);

    // نحاكي جلسة من قبل الفصل: محادثتها في المجلد العام بس
    put(shared, `projects/${slug}/${first.id}.jsonl`, read(projects, `${slug}/${first.id}.jsonl`));
    rmSync(projects, { recursive: true, force: true });
    const old = snapshot(shared);
    fake.reset([], "تم");
    const second = await turn(cwd, "SECOND", first.id);
    expect(second).toMatchObject({ errors: [], resumeFailed: false, id: first.id });
    expect(fake.bodies.join("\n")).toContain("FIRST_MESSAGE_PROBE");
    expect(snapshot(shared)).toEqual(old);

    // بعد دورين حقيقيين بسجل debug: التوكن في ملف الدخول بس، مو في السجلات ولا المحادثات ولا أي ملف ثاني
    setLogger(prevLogger);
    const data = path.dirname(own);
    const all = (readdirSync(data, { recursive: true }) as string[]).filter((f) => statSync(path.join(data, f)).isFile());
    expect(all.some((f) => f.startsWith("logs"))).toBe(true);
    const leaked = all.filter((f) => [ACCESS, REFRESH].some((t) => readFileSync(path.join(data, f)).includes(t)));
    expect(leaked).toEqual([path.join("claude", ".credentials.json")]);
  }, 90_000);
});
