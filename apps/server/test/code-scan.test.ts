import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_MERGE_GUARD } from "@seework/shared";
import { riskInLine, scanCode } from "../src/codeScan.js";
import { evaluate } from "../src/mergeGuard.js";

describe("أنماط الكود الخطرة", () => {
  it.each([
    ["a.ts", "exec(`git log ${name}`)", "command"],
    ["a.js", 'child_process.execSync("rm " + dir)', "command"],
    ["a.ts", "const v = eval(input);", "eval"],
    ["a.ts", 'new Function("a", body)', "eval"],
    ["a.ts", "el.innerHTML = comment.body;", "html"],
    ["a.tsx", "<div dangerouslySetInnerHTML={{ __html: body }} />", "html"],
    ["a.ts", "db.query(`SELECT * FROM users WHERE id = ${id}`)", "sql"],
    ["a.ts", 'const q = "SELECT * FROM users WHERE id = " + id;', "sql"],
    ["a.ts", "prisma.$queryRawUnsafe(q)", "sql"],
    ["a.ts", "https.get(u, { rejectUnauthorized: false })", "tls"],
    ["a.py", 'os.system(f"rm {name}")', "command"],
    ["a.py", "subprocess.run(cmd, shell=True)", "command"],
    ["a.py", 'cur.execute(f"SELECT * FROM t WHERE id={i}")', "sql"],
    ["a.py", 'cur.execute("SELECT * FROM t WHERE id=%s" % i)', "sql"],
    ["a.py", "pickle.loads(data)", "deserialize"],
    ["a.py", "yaml.load(f)", "deserialize"],
    ["a.py", "requests.get(u, verify=False)", "tls"],
    ["a.php", "shell_exec('ls ' . $dir);", "command"],
    ["a.php", '$db->query("SELECT * FROM t WHERE id=$id");', "sql"],
    ["a.go", 'q := fmt.Sprintf("SELECT * FROM t WHERE id=%s", id)', "sql"],
    ["A.java", 'String q = "SELECT * FROM t WHERE id=" + id;', "sql"],
    ["A.cs", 'var q = $"SELECT * FROM t WHERE id={id}";', "sql"],
  ])("%s: %s", (file, line, kind) => expect(riskInLine(line, file)).toBe(kind));

  it.each([
    ["a.ts", "const m = re.exec(`${a}`);"],
    ["a.ts", 'exec("git status")'],
    ["a.ts", 'el.innerHTML = "";'],
    ["a.ts", "el.innerHTML = DOMPurify.sanitize(body);"],
    ["a.ts", "if (el.innerHTML === old) return;"],
    ["a.ts", "page.$eval(sel, fn)"],
    ["a.ts", "sql`SELECT * FROM users WHERE id = ${id}`"],
    ["a.ts", 'db.query("SELECT * FROM users WHERE id = $1", [id])'],
    ["a.ts", 'label = "Select a file from " + folder;'],
    ["a.ts", "// eval(input)"],
    ["a.py", 'cur.execute("SELECT * FROM t WHERE id=%s", (i,))'],
    ["a.py", "yaml.load(f, Loader=yaml.SafeLoader)"],
    ["a.py", "model.eval()"],
    ["a.py", 'subprocess.run(["ls", d])'],
    ["a.php", "$res = curl_exec($ch);"],
    ["a.md", "eval(input)"],
    ["test/a.ts", "eval(input)"],
    ["src/a.test.ts", "eval(input)"],
  ])("سليم: %s: %s", (file, line) => expect(riskInLine(line, file)).toBeNull());
});

describe("فحص نسخة الجلسة", () => {
  let repo: string;
  const sh = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", windowsHide: true }).trim();
  const put = (name: string, body: string) => {
    mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
    writeFileSync(path.join(repo, name), body);
  };
  const commit = () => (sh("add", "-A"), sh("commit", "-q", "-m", "x"), sh("rev-parse", "HEAD"));
  beforeEach(() => {
    repo = mkdtempSync(path.join(os.tmpdir(), "seework-code-"));
    sh("init", "-q", "-b", "main");
    for (const [k, v] of [["user.name", "SeeWork Test"], ["user.email", "test@seework.local"], ["core.autocrlf", "false"], ["commit.gpgsign", "false"]]) sh("config", k!, v!);
    put("a.ts", "eval(old);\n");
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  it("الأسطر الجديدة بس، المحفوظة والجديدة، ويوقف الدمج", async () => {
    const base = commit();
    expect(await scanCode(repo, [base])).toEqual({ findings: [], digest: "" });
    put("a.ts", "eval(old);\n\neval(fresh);\n");
    commit();
    put("src/b.py", "x = 1\nos.system(cmd)\n");
    const r = await scanCode(repo, [base]);
    expect(r.findings).toEqual([
      { path: "a.ts", line: 3, kind: "eval", code: "eval(fresh);" },
      { path: "src/b.py", line: 2, kind: "command", code: "os.system(cmd)" },
    ]);
    expect((await scanCode(repo, [base], ["src/b.py"])).findings).toHaveLength(1);
    expect(evaluate([], DEFAULT_MERGE_GUARD, new Set(), { code: r }).review).toMatchObject({ reasons: ["code"], code: r.findings });
  });

  it("اللي انرفع قبل ما ينذكر مرة ثانية", async () => {
    const base = commit();
    put("a.ts", "eval(old);\neval(pushed);\n");
    const pushed = commit();
    put("a.ts", "eval(old);\neval(pushed);\neval(fresh);\n");
    expect((await scanCode(repo, [base, pushed])).findings.map((f) => f.code)).toEqual(["eval(fresh);"]);
  });
});
