import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkCloneBranch, checkCloneFolderName, parseCloneProgress, redactRepoUrl, redactUrlsInText, repoNameFromUrl, validateRepoUrl } from "@seework/shared";
import { CloneManager, GIT_MISSING, checkTarget, cloneArgs, cloneErrorMessage, moveFolder, prepareClone, type CloneChild, type CloneEvent, type CloneSpawn } from "../src/clone.js";
import { Logger, setLogger, type LogRecord } from "../src/log.js";

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(path.join(os.tmpdir(), "seework-clone-"));
  dirs.push(d);
  return d;
};
let logDir = "";
beforeEach(() => {
  logDir = tmp();
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
});
afterEach(() => {
  setLogger(null);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const logText = () =>
  readdirSync(logDir)
    .map((n) => readFileSync(path.join(logDir, n), "utf8"))
    .join("\n");
const logRecords = () =>
  logText()
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as LogRecord);

describe("رابط المستودع", () => {
  it.each([
    "https://github.com/owner/repo.git",
    "https://github.com/owner/repo",
    "https://gitlab.example.com:8443/group/sub/repo.git",
    "git@github.com:owner/repo.git",
    "git@gitlab.example.com:group/repo",
    "ssh://git@github.com/owner/repo.git",
    "ssh://git@host.example.com:2222/owner/repo.git",
    "  https://github.com/owner/repo.git  ",
  ])("مقبول: %s", (url) => {
    expect(validateRepoUrl(url)).toEqual({ ok: true, url: url.trim() });
  });

  it.each([
    ["", "فارغ"],
    ["file:///C:/repos/x", "file://"],
    ["FILE:///tmp/x", "file:// بحروف كبيرة"],
    ["ext::sh -c touch% /tmp/pwned", "ext::"],
    ["ext::ssh", "ext:: بلا مسافة"],
    ["C:\\repos\\x", "مسار ويندوز"],
    ["C:/repos/x", "مسار ويندوز بشرطة أمامية"],
    ["/home/u/repo", "مسار مطلق"],
    ["./repo", "مسار نسبي"],
    ["..\\repo", "مسار يطلع لفوق"],
    ["\\\\server\\share\\repo", "مسار شبكة"],
    ["-uhttps://github.com/o/r", "يبدأ رابط المستودع بشرطة"],
    ["--upload-pack=touch /tmp/x", "خيار git"],
    ["http://github.com/o/r", "http بدون تشفير"],
    ["ftp://host/r", "بروتوكول ثاني"],
    ["git://github.com/o/r", "git://"],
    ["https://", "بلا خادم"],
    ["https://github.com/", "بلا مسار"],
    ["https://github.com/o/r x", "فيه مسافة"],
    ["https://github.com/o/r\n--upload-pack=x", "سطر جديد"],
    ["git@github.com:-oProxyCommand=x", "مسار scp يبدأ بشرطة"],
    ["-oProxyCommand=x@host:repo", "مستخدم يبدأ بشرطة"],
    ["git@-host:repo", "خادم يبدأ بشرطة"],
    ["host:repo", "scp بلا مستخدم (ممكن يكون مسار)"],
    ["https://-host/o/r", "خادم https يبدأ بشرطة"],
  ])("مرفوض: %s (%s)", (url) => {
    const r = validateRepoUrl(url);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.length).toBeGreaterThan(3);
  });

  it("معلومات الدخول تنشال قبل السجل والعرض", () => {
    expect(redactRepoUrl("https://user:s3cret@github.com/o/r.git")).toBe("https://github.com/o/r.git");
    expect(redactRepoUrl("https://ghp_token123@github.com/o/r.git")).toBe("https://github.com/o/r.git");
    expect(redactRepoUrl("ssh://git@host/o/r.git")).toBe("ssh://host/o/r.git");
    expect(redactRepoUrl("git@github.com:o/r.git")).toBe("git@github.com:o/r.git");
    expect(redactUrlsInText("fatal: unable to access 'https://bob:pw@github.com/o/r/': 403")).toBe("fatal: unable to access 'https://github.com/o/r/': 403");
  });

  it("اسم المجلد من الرابط", () => {
    expect(repoNameFromUrl("https://github.com/owner/my-repo.git")).toBe("my-repo");
    expect(repoNameFromUrl("git@github.com:owner/tool.git")).toBe("tool");
    expect(repoNameFromUrl("https://github.com/owner/repo/")).toBe("repo");
    expect(repoNameFromUrl("https://github.com/owner/repo?tab=x")).toBe("repo");
    expect(repoNameFromUrl("https://github.com/")).toBe("");
  });

  it("اسم المجلد والفرع", () => {
    expect(checkCloneFolderName("repo")).toBeNull();
    for (const bad of ["", " repo", "a/b", "a\\b", "..", "-x", "con", "x.", "a:b"]) expect(checkCloneFolderName(bad)).not.toBeNull();
    expect(checkCloneBranch(undefined)).toBeNull();
    expect(checkCloneBranch("feature/x")).toBeNull();
    for (const bad of ["-b", "--upload-pack=x", "a..b", "a b", "x.lock"]) expect(checkCloneBranch(bad)).not.toBeNull();
  });

  it("سطور التقدّم", () => {
    expect(parseCloneProgress("Receiving objects:  50% (10/20), 1.00 MiB | 2.00 MiB/s")).toEqual({ phase: "يستلم الملفات", percent: 47 });
    expect(parseCloneProgress("Resolving deltas: 100% (5/5), done.")).toEqual({ phase: "يرتّب التغييرات", percent: 95 });
    expect(parseCloneProgress("Cloning into 'repo'...")).toEqual({ phase: "يبدأ الاستنساخ", percent: 0 });
    expect(parseCloneProgress("warning: something")).toBeNull();
  });
});

describe("وسائط git clone", () => {
  it("بلا shell: مصفوفة، البروتوكولات الخطرة ممنوعة، والرابط والمجلد بعد --", () => {
    expect(cloneArgs("https://github.com/o/r.git", "D:\\work\\r")).toEqual([
      "-c",
      "protocol.ext.allow=never",
      "-c",
      "protocol.file.allow=never",
      "clone",
      "--progress",
      "--",
      "https://github.com/o/r.git",
      "D:\\work\\r",
    ]);
    expect(cloneArgs("git@github.com:o/r.git", "/w/r", "dev")).toEqual(["-c", "protocol.ext.allow=never", "-c", "protocol.file.allow=never", "clone", "--progress", "--branch", "dev", "--", "git@github.com:o/r.git", "/w/r"]);
  });
});

describe("المجلد الهدف", () => {
  it("غير موجود: نسويه نحن؛ موجود وفاضي: مقبول؛ فيه ملفات أو ملف بنفس الاسم: مرفوض", () => {
    const parent = tmp();
    expect(checkTarget(path.join(parent, "new"))).toBe(true);
    mkdirSync(path.join(parent, "empty"));
    expect(checkTarget(path.join(parent, "empty"))).toBe(false);
    mkdirSync(path.join(parent, "full"));
    writeFileSync(path.join(parent, "full", "a.txt"), "x");
    expect(() => checkTarget(path.join(parent, "full"))).toThrow("المجلد موجود ويحتوي على ملفات");
    writeFileSync(path.join(parent, "file"), "x");
    expect(() => checkTarget(path.join(parent, "file"))).toThrow("يوجد ملف بالاسم نفسه");
  });

  it("prepareClone يتحقق من كل شي قبل التشغيل", () => {
    const parent = tmp();
    expect(prepareClone({ url: "https://github.com/o/r.git", parent, name: "r" })).toEqual({ url: "https://github.com/o/r.git", target: path.join(parent, "r"), created: true });
    expect(prepareClone({ url: "https://github.com/o/r.git", parent, name: "r", branch: " dev " }).branch).toBe("dev");
    expect(() => prepareClone({ url: "file:///x", parent, name: "r" })).toThrow("file://");
    expect(() => prepareClone({ url: "https://github.com/o/r.git", parent, name: "../r" })).toThrow();
    expect(() => prepareClone({ url: "https://github.com/o/r.git", parent: path.join(parent, "missing"), name: "r" })).toThrow("المجلد غير موجود");
    expect(() => prepareClone({ url: "https://github.com/o/r.git", parent: "relative", name: "r" })).toThrow();
    expect(() => prepareClone({ url: "https://github.com/o/r.git", parent, name: "r", branch: "--upload-pack=x" })).toThrow("اسم الفرع");
  });
});

describe("رسائل الفشل", () => {
  it("الدخول، المستودع، الشبكة، الفرع، المجلد", () => {
    expect(cloneErrorMessage("fatal: Authentication failed for 'https://github.com/o/r/'", 128)).toContain("التحقق من الهوية");
    expect(cloneErrorMessage("git@github.com: Permission denied (publickey).", 128)).toContain("مفتاح SSH");
    expect(cloneErrorMessage("remote: Repository not found.\nfatal: repository 'https://github.com/o/r/' not found", 128)).toContain("المستودع غير موجود");
    expect(cloneErrorMessage("fatal: unable to access 'https://x/': Could not resolve host: x", 128)).toContain("خطأ في الشبكة");
    expect(cloneErrorMessage("warning: Could not find remote branch dev to clone.\nfatal: Remote branch dev not found in upstream origin", 128, "dev")).toContain("الفرع «dev» غير موجود");
    expect(cloneErrorMessage("fatal: destination path 'r' already exists and is not an empty directory.", 128)).toContain("المجلد موجود");
    expect(cloneErrorMessage("fatal: something odd with https://u:pw@host/r", 128)).not.toContain("pw");
  });
});

/** عملية git وهمية: نتحكم بسطورها ونهايتها */
class FakeChild extends EventEmitter {
  pid = 4242;
  stderr = Object.assign(new EventEmitter(), { setEncoding: () => {} });
}

function harness(opts: { stagingRoot?: () => string } = {}) {
  const spawned: { cmd: string; args: string[]; opts: Parameters<CloneSpawn>[2] }[] = [];
  let child = new FakeChild();
  const kill = vi.fn((pid: number) => {
    void pid;
    // القتل ينهي العملية بعد لحظة (مثل taskkill)
    setTimeout(() => child.emit("close", null), 5);
  });
  const spawn: CloneSpawn = (cmd, args, opts) => {
    spawned.push({ cmd, args, opts });
    child = new FakeChild();
    return child as unknown as CloneChild;
  };
  const events: CloneEvent[] = [];
  const mgr = new CloneManager({ spawn, kill, track: () => {}, throttleMs: 0, ...opts });
  return { mgr, spawned, kill, events, emit: (e: CloneEvent) => events.push(e), child: () => child };
}

describe("تنزيل ثم اختيار المكان", () => {
  /** ينزّل مستودعاً وهمياً في المجلد المؤقت */
  const download = async (id: string, root: string) => {
    const h = harness({ stagingRoot: () => root });
    h.mgr.startStaged(id, { url: "https://github.com/o/r.git", name: "r" }, h.emit);
    const target = h.spawned[0].args.at(-1)!;
    expect(target).toBe(path.join(root, id, "r"));
    mkdirSync(target);
    writeFileSync(path.join(target, "a.txt"), "x");
    h.child().emit("close", 0);
    await until(() => h.events.some((e) => e.type === "done"));
    return { ...h, target };
  };

  it("ينتقل للمجلد المختار، وما يبقى شي في المؤقت", async () => {
    const root = path.join(tmp(), "dl"), parent = tmp();
    const h = await download("s1", root);
    await expect(h.mgr.place("s1", parent)).resolves.toBe(path.join(parent, "r"));
    expect(readFileSync(path.join(parent, "r", "a.txt"), "utf8")).toBe("x");
    expect(readdirSync(root)).toEqual([]);
    await expect(h.mgr.place("s1", parent)).rejects.toThrow("لم يعد موجوداً");
  });

  it("المكان فيه ملفات بنفس الاسم: ما يلمسها، والتنزيل باقي لمكان ثاني", async () => {
    const root = path.join(tmp(), "dl"), parent = tmp(), other = tmp();
    mkdirSync(path.join(parent, "r"));
    writeFileSync(path.join(parent, "r", "mine.txt"), "mine");
    const h = await download("s2", root);
    await expect(h.mgr.place("s2", parent)).rejects.toThrow("المجلد موجود ويحتوي على ملفات");
    await expect(h.mgr.place("s2", "relative")).rejects.toThrow();
    expect(readdirSync(path.join(parent, "r"))).toEqual(["mine.txt"]);
    await expect(h.mgr.place("s2", other)).resolves.toBe(path.join(other, "r"));
  });

  it("الإلغاء بعد التنزيل أو انقطاع صاحبه يحذف التنزيل، وبقايا القديم تنحذف مع أول تنزيل", async () => {
    const root = path.join(tmp(), "dl");
    mkdirSync(path.join(root, "old", "r"), { recursive: true });
    const h = await download("s3", root);
    expect(readdirSync(root)).toEqual(["s3"]);
    h.mgr.cancelAll(["s3"]);
    expect(readdirSync(root)).toEqual([]);
  });

  it("قرص ثاني: ينسخ ثم يحذف الأصل", async () => {
    const from = path.join(tmp(), "r"), to = path.join(tmp(), "r");
    mkdirSync(from);
    writeFileSync(path.join(from, "a.txt"), "x");
    await moveFolder(from, to, () => Promise.reject(Object.assign(new Error("x"), { code: "EXDEV" })));
    expect(readFileSync(path.join(to, "a.txt"), "utf8")).toBe("x");
    expect(existsSync(from)).toBe(false);
  });
});

const until = async (cond: () => boolean) => {
  for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(cond()).toBe(true);
};

describe("CloneManager", () => {
  it("يشغّل git بوسائط مصفوفة بدون shell، وينقل التقدّم، وينجح", async () => {
    const parent = tmp();
    const h = harness();
    h.mgr.start("c1", { url: "https://github.com/o/r.git", parent, name: "r" }, h.emit);
    expect(h.spawned).toHaveLength(1);
    expect(path.basename(h.spawned[0].cmd, ".exe")).toBe("git");
    expect(h.spawned[0].opts.shell).toBe(false);
    expect(h.spawned[0].opts.env.GIT_TERMINAL_PROMPT).toBe("0");
    expect(h.spawned[0].args.slice(-3)).toEqual(["--", "https://github.com/o/r.git", path.join(parent, "r")]);
    h.child().stderr.emit("data", "Cloning into 'r'...\nReceiving objects:  10% (1/10)\rReceiving objects: 100% (10/10), done.\n");
    h.child().emit("close", 0);
    await until(() => h.events.some((e) => e.type === "done"));
    expect(h.events.filter((e) => e.type === "progress").map((e) => (e as { percent: number | null }).percent)).toEqual([0, 16, 85]);
    expect(h.events.at(-1)).toEqual({ type: "done", path: path.join(parent, "r") });
    expect(h.mgr.has("c1")).toBe(false);
  });

  it("الإلغاء يقتل العملية ويحذف المجلد نصف المستنسخ", async () => {
    const parent = tmp();
    const h = harness();
    h.mgr.start("c2", { url: "https://github.com/o/r.git", parent, name: "half" }, h.emit);
    // git كتب شي قبل الإلغاء
    mkdirSync(path.join(parent, "half", ".git"), { recursive: true });
    writeFileSync(path.join(parent, "half", ".git", "HEAD"), "ref");
    expect(h.mgr.cancel("c2")).toBe(true);
    expect(h.kill).toHaveBeenCalledWith(4242);
    await until(() => h.events.some((e) => e.type === "failed"));
    expect(h.events.at(-1)).toMatchObject({ type: "failed", cancelled: true });
    expect(existsSync(path.join(parent, "half"))).toBe(false);
    expect(h.mgr.cancel("c2")).toBe(false);
  });

  it("الإلغاء في مجلد فاضي كان موجوداً: يفضّيه ويخليه", async () => {
    const parent = tmp();
    mkdirSync(path.join(parent, "keep"));
    const h = harness();
    h.mgr.start("c3", { url: "git@github.com:o/r.git", parent, name: "keep" }, h.emit);
    writeFileSync(path.join(parent, "keep", "partial"), "x");
    h.mgr.cancel("c3");
    await until(() => h.events.some((e) => e.type === "failed"));
    expect(existsSync(path.join(parent, "keep"))).toBe(true);
    expect(readdirSync(path.join(parent, "keep"))).toEqual([]);
  });

  it("الفشل يحذف المجلد ويعطي رسالة عربية", async () => {
    const parent = tmp();
    const h = harness();
    h.mgr.start("c4", { url: "https://github.com/o/missing.git", parent, name: "missing" }, h.emit);
    mkdirSync(path.join(parent, "missing"));
    h.child().stderr.emit("data", "remote: Repository not found.\nfatal: repository 'https://github.com/o/missing.git/' not found\n");
    h.child().emit("close", 128);
    await until(() => h.events.some((e) => e.type === "failed"));
    expect(h.events.at(-1)).toMatchObject({ type: "failed", error: expect.stringContaining("المستودع غير موجود") });
    expect(existsSync(path.join(parent, "missing"))).toBe(false);
  });

  it("git غير مثبّت", async () => {
    const parent = tmp();
    const h = harness();
    h.mgr.start("c5", { url: "https://github.com/o/r.git", parent, name: "r" }, h.emit);
    h.child().emit("error", Object.assign(new Error("spawn git ENOENT"), { code: "ENOENT" }));
    await until(() => h.events.length > 0);
    expect(h.events.at(-1)).toEqual({ type: "failed", error: GIT_MISSING });
  });

  it("طلب غير صالح يرمي قبل أي تشغيل، والمجلد اللي فيه ملفات ما يُلمس", () => {
    const parent = tmp();
    mkdirSync(path.join(parent, "full"));
    writeFileSync(path.join(parent, "full", "keep.txt"), "mine");
    const h = harness();
    expect(() => h.mgr.start("c6", { url: "ext::sh -c x", parent, name: "x" }, h.emit)).toThrow();
    expect(() => h.mgr.start("c7", { url: "https://github.com/o/r.git", parent, name: "full" }, h.emit)).toThrow("المجلد موجود ويحتوي على ملفات");
    expect(() => h.mgr.start("bad id!", { url: "https://github.com/o/r.git", parent, name: "r" }, h.emit)).toThrow();
    expect(h.spawned).toHaveLength(0);
    expect(readFileSync(path.join(parent, "full", "keep.txt"), "utf8")).toBe("mine");
  });

  it("كلمة المرور ما توصل السجل ولا سطور التقدّم", async () => {
    const parent = tmp();
    const h = harness();
    h.mgr.start("c8", { url: "https://bob:hunter2@github.com/o/r.git", parent, name: "r" }, h.emit);
    h.child().stderr.emit("data", "fatal: unable to access 'https://bob:hunter2@github.com/o/r.git/': The requested URL returned error: 403\n");
    h.child().emit("close", 128);
    await until(() => h.events.some((e) => e.type === "failed"));
    expect(JSON.stringify(h.events)).not.toContain("hunter2");
    expect(logRecords().some((r) => r.msg === "بدأ الاستنساخ")).toBe(true);
    expect(logText()).not.toContain("hunter2");
  });
});
