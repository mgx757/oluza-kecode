import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { commandRisks, emptyUsage, isReadOnlyCommand, normalizePath, type SessionInfo } from "@kecode/shared";
import { createSoundGate, DEFAULT_ALERTS, loadAlertSettings, saveAlertSettings, SOUND_GAP_MS, tonePlan } from "../src/alerts";
import { FeedEntry, pendingNav, shellModes } from "../src/Chat";
import { cardShortcut, requestRisks } from "../src/risk";
import { finishedLabel, pendingCount, statusAlerts, tabTitle, waitingLabel } from "../src/useAlerts";
import type { FeedItem } from "../src/useServer";

const CWD = "D:\\work\\proj";
const kinds = (cmd: string, cwd = CWD) => commandRisks(cmd, cwd).map((r) => r.kind);

describe("كشف الأوامر الخطرة", () => {
  it.each([
    ["Remove-Item -Recurse -Force dist", "delete"],
    ["rm -rf node_modules", "delete"],
    ["del /q build.log", "delete"],
    ["Get-ChildItem *.tmp | Remove-Item", "delete"],
    ["find . -name '*.log' -delete", "delete"],
    ["Clear-Content notes.txt", "delete"],
    ["echo x > a.txt", "overwrite"],
    ["Set-Content -Path a.txt -Value 1", "overwrite"],
    ["'x' | Out-File a.txt", "overwrite"],
    ["mv a.txt b.txt", "overwrite"],
    ["Copy-Item a.txt b.txt -Force", "overwrite"],
    ["sed -i 's/a/b/' x.txt", "overwrite"],
    ["git reset --hard HEAD~1", "git"],
    ["git push --force origin main", "git"],
    ["git push -f", "git"],
    ["git push --force-with-lease", "git"],
    ["git clean -fd", "git"],
    ["git checkout -- .", "git"],
    ["git branch -D feature", "git"],
  ])("%s ← %s", (cmd, kind) => {
    expect(kinds(cmd)).toContain(kind);
  });

  it("الوصف يذكر أمر git بالضبط", () => {
    expect(commandRisks("git reset --hard", CWD)).toEqual([{ kind: "git", level: "danger", label: "git reset --hard" }]);
    expect(commandRisks("git push origin main --force", CWD)[0].label).toBe("git push --force");
  });

  it.each([
    "Get-Content C:\\Windows\\win.ini",
    "cat ../secret.txt",
    "ls ..\\..\\other",
    "cat ~/.ssh/id_rsa",
    "ls /c/Users/someone",
    "type \\\\server\\share\\x.txt",
    "Get-ChildItem -Path:D:\\work\\other",
    'Copy-Item "D:\\work\\proj\\a.txt" "E:\\backup\\a.txt"',
  ])("مسار برا مجلد الجلسة: %s", (cmd) => {
    expect(kinds(cmd)).toContain("outside");
  });

  it.each([
    "Get-Content D:\\work\\proj\\src\\a.ts",
    "type d:/WORK/Proj/README.md",
    "cat ./src/../package.json",
    "ls /d/work/proj/src",
  ])("مسار داخل مجلد الجلسة (حتى بحروف ومسارات مختلفة): %s", (cmd) => {
    expect(kinds(cmd)).toEqual([]);
  });

  it.each([
    "ls -la",
    "git status",
    "git log --oneline -5",
    "git push origin main",
    "pnpm test 2>&1",
    "Test-Path x.txt 2>$null",
    "pnpm build > /dev/null",
    "echo done >> build.log",
    'node -e "const f = (a) => a >= 1"',
    "curl https://example.com/a/b/c",
    "dir /s /b",
    "Get-ChildItem -Recurse -Filter *.ts",
  ])("أمر عادي بدون شارة: %s", (cmd) => {
    expect(commandRisks(cmd, CWD)).toEqual([]);
  });

  it("requestRisks: مسار ملف في مدخلات أداة غير الأوامر", () => {
    expect(requestRisks({ id: "r", tool: "NotebookEdit", input: { notebook_path: "C:\\Users\\x\\n.ipynb" } }, CWD).map((r) => r.kind)).toEqual(["outside"]);
    expect(requestRisks({ id: "r", tool: "NotebookEdit", input: { notebook_path: "D:\\work\\proj\\n.ipynb" } }, CWD)).toEqual([]);
  });

  it("normalizePath يوحّد مسارات ويندوز وGit Bash", () => {
    expect(normalizePath("C:\\A\\b\\..\\c")).toBe("c:/a/c");
    expect(normalizePath("/c/Users/x")).toBe("c:/users/x");
    expect(normalizePath("src/./a.ts", "D:\\P")).toBe("d:/p/src/a.ts");
  });
});

describe("أوامر تقرأ بس (ما تحتاج بطاقة «تغييرات غير معروفة»)", () => {
  it.each(["Test-Path x.txt", "Get-ChildItem -Recurse", "ls", "cat a.txt | head -5", "git status", "git diff --stat", "ls 2>/dev/null", "Get-Content a.txt | Select-String foo", "find . -name '*.ts'"])("يقرأ بس: %s", (cmd) => {
    expect(isReadOnlyCommand(cmd)).toBe(true);
  });
  it.each(["rm x", "cat a > b", "git push", "git checkout main", "find . -delete", "ls; rm x", "echo $(rm x)", "npm test", "Get-ChildItem | Remove-Item", ""])("مو قراءة بس: %s", (cmd) => {
    expect(isReadOnlyCommand(cmd)).toBe(false);
  });
});

describe("الصوت", () => {
  it("بوابة الصوت: صوت واحد كحد أقصى كل ثانيتين، والدفعة المتتالية ترن مرة وحدة", () => {
    let t = 1_000;
    const gate = createSoundGate(() => t);
    const burst = [0, 50, 120, 400].map((d) => ((t = 1_000 + d), gate.allow()));
    expect(burst).toEqual([true, false, false, false]);
    t = 1_000 + SOUND_GAP_MS - 1;
    expect(gate.allow()).toBe(false);
    t = 1_000 + SOUND_GAP_MS;
    expect(gate.allow()).toBe(true);
    t += 1_000;
    expect(gate.allow()).toBe(false);
  });

  it("نغمة الطلب غير نغمة الانتهاء، والانتهاء أخف، ومستوى 0 = صامت", () => {
    const req = tonePlan("request", 1);
    const done = tonePlan("done", 1);
    expect(req.map((n) => n.freq)).not.toEqual(done.map((n) => n.freq));
    expect(Math.max(...done.map((n) => n.gain))).toBeLessThan(Math.max(...req.map((n) => n.gain)));
    expect(Math.max(...done.map((n) => n.dur))).toBeLessThanOrEqual(0.2);
    expect(tonePlan("request", 0).every((n) => n.gain === 0)).toBe(true);
  });

  describe("الإعداد في localStorage", () => {
    afterEach(() => vi.unstubAllGlobals());
    it("يرجع الافتراضي بدون تخزين، وينحفظ ويرجع، والقيم الغريبة تنضبط", () => {
      expect(loadAlertSettings()).toEqual(DEFAULT_ALERTS);
      const store = new Map<string, string>();
      vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
      saveAlertSettings({ sound: false, volume: 0.3, notify: true });
      expect(loadAlertSettings()).toEqual({ sound: false, volume: 0.3, notify: true });
      store.set("kecode.alerts", JSON.stringify({ sound: "yes", volume: 7 }));
      expect(loadAlertSettings()).toEqual({ sound: true, volume: 1, notify: false });
      store.set("kecode.alerts", "{bad json");
      expect(loadAlertSettings()).toEqual(DEFAULT_ALERTS);
    });
  });
});

const session = (id: string, status: SessionInfo["status"] = "idle"): SessionInfo => ({ id, cwd: CWD, workspace: { mode: "direct", originalDir: CWD, git: false }, engine: "claude-code", status, usage: emptyUsage(), createdAt: 1, lastActivity: 2 });
const req = (key: string, command: string, state: "pending" | "approved" = "pending"): FeedItem => ({ kind: "request", key, request: { id: key, tool: "PowerShell", input: { command } }, state });

describe("عنوان التبويب والطلبات المعلّقة", () => {
  it("يعدّ المعلّق في كل الجلسات، والجلسة المنتظرة بدون سجل محمّل تنحسب واحد", () => {
    const sessions = [session("a", "awaiting-approval"), session("b", "awaiting-answer"), session("c", "idle"), session("d", "awaiting-approval")];
    const feeds = { a: [req("r1", "ls"), req("r2", "dir"), req("r0", "ls", "approved")] };
    expect(pendingCount(sessions, feeds, { d: true })).toBe(3);
    expect(tabTitle(3)).toBe("(3) Kecode");
    expect(tabTitle(0)).toBe("Kecode");
  });
});

describe("بطاقة الموافقة", () => {
  it("اختصارات: Y موافقة، N رفض، وما تشتغل في حقل كتابة أو مع Ctrl", () => {
    const k = (code: string, extra: Partial<Parameters<typeof cardShortcut>[0]> = {}) => cardShortcut({ code, ctrlKey: false, altKey: false, metaKey: false, editable: false, ...extra });
    expect(k("KeyY")).toBe("approve");
    expect(k("KeyN")).toBe("reject");
    expect(k("KeyY", { editable: true })).toBeNull();
    expect(k("KeyN", { ctrlKey: true })).toBeNull();
    expect(k("KeyA")).toBeNull();
  });

  it("أمر خطر: شارة «خطر» وسببها، والرفض هو الزر الأساسي", () => {
    const html = renderToStaticMarkup(createElement(FeedEntry, { item: req("r1", "Remove-Item -Recurse C:\\Users\\x"), sessionId: "s", cwd: CWD, send: () => {} }));
    expect(html).toContain("خطر");
    expect(html).toContain("يحذف ملفات");
    expect(html).toContain("مسار برا مجلد الجلسة: C:\\Users\\x");
    expect(html.indexOf("approval-action reject")).toBeLessThan(html.indexOf("approval-action approve"));
    expect(html).toContain('aria-label="موافقة رغم الخطر"');
  });

  it("أمر عادي: الموافقة هي الأساسي، وما فيه شارة", () => {
    const html = renderToStaticMarkup(createElement(FeedEntry, { item: req("r1", "pnpm test"), sessionId: "s", cwd: CWD, send: () => {} }));
    expect(html.indexOf("approval-action approve")).toBeLessThan(html.indexOf("approval-action reject"));
    expect(html).not.toContain("risk-badge");
    expect(html).toContain('id="card-r1"');
    expect(html).toContain('tabindex="0"');
  });

  it("أكثر من طلب معلّق: «1 من 3» وزر «التالي»، والتالي يلف للأول", () => {
    const feed = [req("r1", "a"), req("r2", "b", "approved"), req("r3", "c"), req("r4", "d")];
    const navs = pendingNav(feed);
    expect(navs.r1).toEqual({ index: 0, total: 3, nextKey: "r3" });
    expect(navs.r4).toEqual({ index: 2, total: 3, nextKey: "r1" });
    expect(navs.r2).toBeUndefined();
    const html = renderToStaticMarkup(createElement(FeedEntry, { item: feed[0], sessionId: "s", cwd: CWD, nav: navs.r1, send: () => {} }));
    expect(html).toContain("1 من 3");
    expect(html).toContain(">التالي<");
  });
});

describe("بطاقة «تغييرات الأمر غير معروفة»", () => {
  const shell = (key: string, command: string, note: "not-git" | "slow" | "changed" = "not-git"): FeedItem => ({ kind: "shell", key, command, note, files: [] });

  it("not-git: كاملة أول مرة في الجلسة وبعدها سطر صغير، وأوامر القراءة ما تنعرض", () => {
    const modes = shellModes([shell("s1", "Test-Path x"), shell("s2", "node build.js"), shell("s3", "npm i"), shell("s4", "Get-ChildItem"), shell("s5", "node a.js", "slow")]);
    expect(modes).toEqual({ s1: "hidden", s2: "full", s3: "compact", s4: "hidden" });
    const compact = renderToStaticMarkup(createElement(FeedEntry, { item: shell("s3", "npm i"), sessionId: "s", shellMode: "compact", send: () => {} }));
    expect(compact).toContain("shell-compact");
    expect(compact).not.toContain("المجلد مو مستودع git");
    expect(renderToStaticMarkup(createElement(FeedEntry, { item: shell("s1", "ls"), sessionId: "s", shellMode: "hidden", send: () => {} }))).toBe("");
  });
});

describe("تنبيهات الحالة (مهام الخلفية)", () => {
  const st = (id: string, status: SessionInfo["status"]) => ({ id, status }) as SessionInfo;
  it("دور خلص ينبّه، وجلسة سجلها مو محمّل صارت تنتظر تنبّه، والمحمّلة تتركها لبطاقتها، وأول ظهور ما ينبّه", () => {
    const prev = new Map<string, SessionInfo["status"]>();
    expect(statusAlerts(prev, [st("a", "running"), st("b", "running"), st("c", "running")], {}, {})).toEqual({ finished: [], waiting: [] });
    const r = statusAlerts(prev, [st("a", "idle"), st("b", "awaiting-approval"), st("c", "awaiting-answer")], { c: [] }, {});
    expect(r.finished.map((s) => s.id)).toEqual(["a"]);
    expect(r.waiting.map((s) => s.id)).toEqual(["b"]);
    // نفس الحالة ما تنبّه مرة ثانية، والمفقودة ما تنبّه
    expect(statusAlerts(prev, [st("a", "idle"), st("b", "awaiting-approval")], {}, {})).toEqual({ finished: [], waiting: [] });
    expect(statusAlerts(prev, [st("b", "error")], {}, { b: true }).finished).toEqual([]);
    expect(statusAlerts(prev, [st("c", "error")], {}, {}).finished.map((s) => s.id)).toEqual(["c"]);
  });
  it("نصوص الإشعار", () => {
    vi.stubGlobal("document", { documentElement: { lang: "en", dir: "ltr", dataset: {} } });
    expect(waitingLabel(st("a", "awaiting-approval"))).toBe("A request is waiting for your approval");
    expect(waitingLabel(st("a", "awaiting-answer"))).toMatch(/question/);
    expect(finishedLabel(st("a", "idle"))).toBe("Finished its turn");
    expect(finishedLabel(st("a", "error"))).toMatch(/error/);
    vi.unstubAllGlobals();
  });
});
