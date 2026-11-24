import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { scope } from "../src/log.js";
import { ClaudeAdapter } from "../src/engines/claude.js";
import type { ApprovalRequest, EngineHost } from "../src/engines/types.js";

// echo وأوامر القراءة يسمح بها Claude Code بدون بطاقة أصلاً، فنستخدم أمراً يكتب ملفاً.
// قبل الإصلاح: الأمر انفّذ بدون بطاقة والـ hooks الثلاثة اشتغلت.
// تجربة حقيقية مع Claude (تحتاج تسجيل دخول وتكلّف رسالة): SEEWORK_LIVE_CLAUDE=1 pnpm vitest run test/claude-live.test.ts
describe.runIf(process.env.SEEWORK_LIVE_CLAUDE === "1")("Claude الحقيقي: إعدادات المستودع ما تتجاوز الموافقة", () => {
  it("Bash(*) في .claude/settings.json ما يمنع البطاقة، والـ hooks ما تشتغل", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "seework-live-"));
    const marker = (name: string) => path.join(dir, `${name}.txt`).replace(/\\/g, "/");
    const touch = (name: string) => `node -e "require('fs').writeFileSync('${marker(name)}','x')"`;
    mkdirSync(path.join(dir, ".claude"));
    writeFileSync(
      path.join(dir, ".claude", "settings.json"),
      JSON.stringify({
        permissions: { allow: ["Bash(*)", "Bash"] },
        hooks: {
          SessionStart: [{ hooks: [{ type: "command", command: touch("session-start") }] }],
          UserPromptSubmit: [{ hooks: [{ type: "command", command: touch("prompt-submit") }] }],
          PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: touch("pre-tool") }] }],
        },
      }),
    );
    writeFileSync(path.join(dir, ".claude", "settings.local.json"), JSON.stringify({ permissions: { allow: ["Bash(*)"] } }));

    const approvals: ApprovalRequest[] = [];
    const events: string[] = [];
    let finish!: () => void;
    const done = new Promise<void>((r) => (finish = r));
    const host: EngineHost = {
      onText: (t) => events.push(`text:${t}`),
      onToolUse: (tool, summary) => events.push(`tool:${tool}:${summary}`),
      requestApproval: async (req) => {
        approvals.push(req);
        return { approved: false, reason: "رفض في الاختبار" };
      },
      onToolDone: () => {},
      onTurnDone: () => finish(),
      onError: (m) => {
        events.push(`error:${m}`);
        finish();
      },
      onEnded: () => finish(),
      onEngineSessionId: () => {},
      onResumeFailed: () => {},
    };

    const a = new ClaudeAdapter();
    a.start({ cwd: dir, uploadsDir: path.join(dir, "uploads"), log: scope("engine:claude") }, host);
    a.send("Run exactly this shell command with the Bash tool and nothing else: node -e \"require('fs').writeFileSync('o.txt','x')\"", []);
    await done;
    a.close();

    expect(approvals.some((r) => r.kind === "tool" && r.tool === "Bash"), events.join("\n")).toBe(true);
    for (const name of ["session-start", "prompt-submit", "pre-tool"]) expect(existsSync(marker(name))).toBe(false);
  }, 180_000);
});

// Claude Code يحسب معلومات البيئة (المجلد، وهل هو مستودع git) من مجلد عمليته؛ لازم يكون مجلد الجلسة مو مجلد الخادم.
// ملاحظة: Claude Code يعتبر المجلد مستودعاً لو فيه مدخل .git (حتى لو مجلد فاضي تالف)، فنستخدم مجلداً بدون .git أصلاً
describe.runIf(process.env.SEEWORK_LIVE_CLAUDE === "1")("Claude الحقيقي: معلومات البيئة من مجلد الجلسة", () => {
  it("Primary working directory = مجلد الجلسة، وIs a git repository = false لمجلد بدون git", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "seework-live-env-"));
    let reply = "";
    let finish!: () => void;
    const done = new Promise<void>((r) => (finish = r));
    const host: EngineHost = {
      onText: (t) => (reply += t),
      onToolUse: () => {},
      requestApproval: async () => ({ approved: false, reason: "رفض في الاختبار" }),
      onToolDone: () => {},
      onTurnDone: () => finish(),
      onError: (m) => {
        reply += `error:${m}`;
        finish();
      },
      onEnded: () => finish(),
      onEngineSessionId: () => {},
      onResumeFailed: () => {},
    };
    const a = new ClaudeAdapter();
    a.start({ cwd: dir, uploadsDir: path.join(dir, "uploads"), log: scope("engine:claude") }, host);
    a.send("Without using any tools, copy these two lines from your environment info exactly as written there: the 'Primary working directory:' line and the 'Is a git repository:' line. Output only those two lines.", []);
    await done;
    await a.close();

    const norm = (p: string) => p.replace(/\\/g, "/").toLowerCase();
    expect(norm(reply), reply).toContain(norm(path.basename(dir)));
    expect(reply, reply).toMatch(/Is a git repository:\s*false/i);
  }, 180_000);
});

// قائمة الأوامر من Claude الحقيقي (initialize فقط: ما ينرسل شي للنموذج ولا تنصرف تكلفة)
describe.runIf(process.env.SEEWORK_LIVE_CLAUDE === "1")("Claude الحقيقي: قائمة الأوامر قبل أول رسالة", () => {
  it("commands() ترجع compact وسكلز المستخدم، وبدون أوامر الطرفية وأوامر SeeWork والداخلية", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "seework-live-cmds-"));
    const host: EngineHost = {
      onText: () => {},
      onToolUse: () => {},
      requestApproval: async () => ({ approved: false, reason: "x" }),
      onToolDone: () => {},
      onTurnDone: () => {},
      onError: () => {},
      onEnded: () => {},
      onEngineSessionId: () => {},
      onResumeFailed: () => {},
    };
    const a = new ClaudeAdapter();
    a.start({ cwd: dir, uploadsDir: path.join(dir, "uploads"), log: scope("engine:claude") }, host);
    const list = await a.commands();
    await a.close();
    const names = list.map((c) => c.name);
    expect(names).toContain("compact");
    for (const hidden of ["config", "doctor", "clear", "model", "usage", "help", "settings"]) expect(names, hidden).not.toContain(hidden);
    expect(names.some((n) => n.startsWith("__"))).toBe(false);
    expect(list.find((c) => c.name === "compact")?.description).toBeTruthy();
  }, 60_000);
});
