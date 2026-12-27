import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { WorkspaceInfo } from "@seework/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Logger, setLogger } from "../src/log.js";
import { openPr, PrNeedsReview, type GhRunner } from "../src/pr.js";
import { addedLines, scanSecrets, secretsInLine } from "../src/secretScan.js";
import { createWorktree, MergeNeedsReview, mergeWorktree } from "../src/workspace.js";

// القيم تتركّب وقت التشغيل: ما نبي شكل مفتاح كامل في المستودع نفسه
const GH = ["ghp", "k7Qm2Zr9Xw4Tn8Lb3Vc6Yd1Hs5Jf0Pg7Ra2E"].join("_");
const GH2 = ["ghp", "p3Wd8Nc5Bk1Ty6Mq9Zs2Xv7Lj4Hf0Rg3Ua8E"].join("_");
const AWS = ["AKIA", "Q7ZM2XW9RT4LB6VN"].join("");
const PASS = ["hV9", "tq2Lm7", "Zx4"].join("");

let dataDir: string;
let logDir: string;
let repo: string;
let origin: string;
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();
function put(root: string, rel: string, body: string | Buffer) {
  const abs = path.join(root, ...rel.split("/"));
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, body);
}

beforeEach(() => {
  [dataDir, logDir, repo, origin] = ["data", "log", "repo", "origin"].map((n) => mkdtempSync(path.join(os.tmpdir(), `seework-sec-${n}-`))) as [string, string, string, string];
  process.env.SEEWORK_DATA_DIR = dataDir;
  setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
  sh(origin, "init", "-q", "--bare", "-b", "main");
  sh(repo, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "SeeWork Test"], ["user.email", "test@seework.local"], ["core.autocrlf", "false"], ["commit.gpgsign", "false"]]) sh(repo, "config", k!, v!);
  put(repo, "a.txt", "hello\n");
  sh(repo, "add", "-A");
  sh(repo, "commit", "-q", "-m", "init");
  sh(repo, "remote", "add", "origin", origin);
  sh(repo, "push", "-q", "origin", "main");
});
afterEach(() => {
  setLogger(null);
  for (const d of [dataDir, repo, logDir, origin]) rmSync(d, { recursive: true, force: true, maxRetries: 10 });
});

let seq = 0;
async function copy(): Promise<{ ws: WorkspaceInfo; wt: string }> {
  const { workspace } = await createWorktree(repo, (0x20000000 + seq++).toString(16));
  return { ws: workspace, wt: workspace.worktreePath! };
}
async function reviewOf(p: Promise<unknown>) {
  const err = await p.then(() => null, (e: unknown) => e);
  if (err instanceof MergeNeedsReview) return err;
  throw err ?? new Error("الدمج ما توقف للمراجعة");
}

describe("التعرّف على الأسرار في السطر", () => {
  it("المفاتيح المعروفة والمفتاح الخاص وكلمات السر", () => {
    expect(secretsInLine(`const t = "${GH}"`)).toMatchObject([{ kind: "key", label: "GitHub" }]);
    expect(secretsInLine(`aws ${AWS}`, "test/x.test.ts")).toMatchObject([{ kind: "key", label: "AWS" }]);
    expect(secretsInLine(["-----BEGIN RSA", "PRIVATE KEY-----"].join(" "))).toMatchObject([{ kind: "private-key" }]);
    expect(secretsInLine(`password: "${PASS}"`, "src/db.ts")).toMatchObject([{ kind: "password", value: PASS }]);
    expect(secretsInLine(`"apiKey": "${PASS}"`, "a.json")).toMatchObject([{ kind: "password" }]);
    expect(secretsInLine(`DB_PASSWORD_PROD=${PASS}\r`, ".env.production")).toMatchObject([{ kind: "password" }]);
    expect(secretsInLine(`postgres://admin:${PASS}@db.acme.io/app`, "src/db.ts")).toMatchObject([{ kind: "password", value: PASS }]);
  });

  it("الكود العادي والأمثلة ما تنمسك", () => {
    for (const [line, file] of [
      ["const token = process.env.API_TOKEN_V2;", "a.ts"],
      ["password: ${DB_PASSWORD_2}", "docker.yml"],
      ["password=<your-password-1>", ".env"],
      ['const apiKey = "your-api-key-123";', "a.ts"],
      ['tokenName: "reset-token-v2"', "a.ts"],
      ['key: "session.token.expired1"', "a.ts"],
      ["AWS_KEY=" + ["AKIA", "IOSFODNN7EXAMPLE"].join(""), ".env"],
      ["postgres://postgres:postgres@localhost:5432/app", "a.ts"],
      ["postgres://app:devpass12@localhost/app", "a.ts"],
      [`password: "${PASS}"`, "test/login.test.ts"],
      [`token = ${PASS}`, "src/a.ts"],
      ["sha512-" + "k7Qm2Zr9Xw4Tn8Lb3Vc6Yd1Hs5Jf0Pg7Ra2E==", "pnpm-lock.yaml"],
    ] as const) expect(secretsInLine(line, file), line).toEqual([]);
  });

  it("سطر طويل مصغّر ما يعلّق الفحص", () => {
    const t = Date.now();
    for (const s of ["a-", "a.", "token ", "https://a:", "x"]) secretsInLine(s.repeat(1_000_000 / s.length), "a.yml");
    expect(Date.now() - t).toBeLessThan(5000);
  });

  it("السطور المضافة: سطر يبدأ بـ ++ ما ينحسب اسم ملف", () => {
    const patch = "--- a/x.txt\n+++ b/x.txt\n@@ -1 +1,2 @@\n--- old\n+++ b/fake\n+two\n--- a/y z.txt\t\n+++ b/y z.txt\t\n@@ -0,0 +1 @@\n+three";
    expect(addedLines(patch)).toEqual([{ path: "x.txt", text: "++ b/fake" }, { path: "x.txt", text: "two" }, { path: "y z.txt", text: "three" }]);
  });
});

describe("فحص الأسرار قبل الدمج", () => {
  it("تعديل وملف جديد: يوقف قبل أي commit بالمكان بدون السر، ثم «كما هي» يدمج", async () => {
    const { ws, wt } = await copy();
    put(wt, "a.txt", `hello\nkey ${GH}\n`);
    put(wt, "ملف جديد.ts", `x\n\nconst password = "${PASS}";\n`);
    const { review, message } = await reviewOf(mergeWorktree(ws, "work"));
    expect(review.reasons).toEqual(["secret"]);
    expect(message).toContain("سر محتمل");
    expect(review.secrets).toEqual([
      { path: "a.txt", kind: "key", label: "GitHub", hint: "ghp_k7…", line: 2 },
      { path: "ملف جديد.ts", kind: "password", hint: "hV…", line: 3 },
    ]);
    expect(JSON.stringify(review)).not.toContain(GH);
    expect(sh(wt, "rev-parse", "HEAD")).toBe(ws.baseCommit);

    // سر جديد بعد المراجعة: الموافقة القديمة ما تكفي
    put(wt, "a.txt", `hello\nkey ${GH2}\n`);
    const again = await reviewOf(mergeWorktree(ws, "work", { action: "asis", fingerprint: review.fingerprint }));
    expect(again.review.fingerprint).not.toBe(review.fingerprint);
    expect((await mergeWorktree(ws, "work", { action: "asis", fingerprint: again.review.fingerprint })).merged).toBe(true);
    const logs = readdirSync(logDir).map((f) => readFileSync(path.join(logDir, f), "utf8")).join("");
    for (const s of [GH, GH2, PASS]) expect(logs).not.toContain(s);
  });

  it("سر انشال من الملف وباقي في commit سابق ينمسك", async () => {
    const { ws, wt } = await copy();
    put(wt, "a.txt", `key ${GH}\n`);
    sh(wt, "commit", "-q", "-am", "one");
    put(wt, "a.txt", "clean\n");
    sh(wt, "commit", "-q", "-am", "two");
    const { review } = await reviewOf(mergeWorktree(ws, "work"));
    expect(review.secrets).toEqual([{ path: "a.txt", kind: "key", label: "GitHub", hint: "ghp_k7…", past: true }]);
  });

  it("استبعاد .env يشيل سره من الفحص، وسر موجود من قبل الجلسة ما يوقف", async () => {
    put(repo, "old.txt", `${GH}\n`);
    sh(repo, "add", "-A");
    sh(repo, "commit", "-q", "-m", "old");
    const { ws, wt } = await copy();
    put(wt, "a.txt", "changed\n");
    put(wt, ".env", Buffer.from(`\ufeffAPI_KEY=${PASS}\r\n`, "utf16le"));
    const { review } = await reviewOf(mergeWorktree(ws, "work"));
    expect(review.reasons).toEqual(["sensitive", "secret"]);
    expect(review.secrets).toMatchObject([{ path: ".env", kind: "password" }]);
    expect((await mergeWorktree(ws, "work", { action: "exclude", fingerprint: review.fingerprint })).merged).toBe(true);
  });

  it("اللي جاء من main المرفوع مو من شغل الجلسة، وتعذّر الفحص يوقف", async () => {
    const { ws, wt } = await copy();
    put(repo, "up.txt", `${GH}\n`);
    sh(repo, "add", "-A");
    sh(repo, "commit", "-q", "-m", "up");
    sh(repo, "push", "-q", "origin", "main");
    put(wt, "b.txt", "b\n");
    sh(wt, "add", "-A");
    sh(wt, "commit", "-q", "-m", "b");
    sh(wt, "merge", "-q", "--no-edit", "origin/main");
    expect(await scanSecrets(wt, ws.baseCommit!)).toEqual({ findings: [], digest: "" });
    const bad = await scanSecrets(wt, "0123456789".repeat(4));
    expect(bad.findings).toEqual([{ path: "", kind: "unscanned" }]);
    expect(bad.digest).not.toBe("");
    // ما يبقى أمر git شغّال في النسخة بعد الرد (يقفل مجلدها على ويندوز)
    renameSync(wt, `${wt}-moved`);
    renameSync(`${wt}-moved`, wt);
  });
});

describe("فحص الأسرار قبل فتح الـ PR", () => {
  it("ما يصير commit ولا رفع، ومعه نص الوصف، ثم يكمل بالبصمة بس", async () => {
    const { ws, wt } = await copy();
    put(wt, "a.txt", `${AWS}\n`);
    let created = 0;
    const gh: GhRunner = async () => (created++, { code: 0, stdout: "https://github.com/acme/app/pull/7\n", stderr: "" });
    const target = { repo: "acme/app", head: ws.branch!, base: "main" };
    const open = (allow?: string) => openPr(ws, target, { title: "t", body: `see ${GH}` }, gh, allow);
    const err = (await open().catch((e: unknown) => e)) as PrNeedsReview;
    expect(err).toBeInstanceOf(PrNeedsReview);
    expect(err.scans.secrets.findings).toEqual([
      { path: "", kind: "key", label: "GitHub", hint: "ghp_k7…" },
      { path: "a.txt", kind: "key", label: "AWS", hint: "AKIAQ7…", line: 1 },
    ]);
    await expect(open("old")).rejects.toBeInstanceOf(PrNeedsReview);
    expect([created, sh(wt, "rev-parse", "HEAD"), sh(origin, "branch", "--list", ws.branch!)]).toEqual([0, ws.baseCommit, ""]);
    expect((await open(err.fingerprint)).url).toContain("/pull/7");
    // مرفوع على فرع الجلسة: يبقى ينفحص
    expect((await scanSecrets(wt, ws.baseCommit!)).findings).toHaveLength(1);
  });
});
