import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { isSensitivePath, sensitiveTargets } from "@seework/shared";
import { Feed } from "../src/Chat";
import { ArmDelay } from "../src/armDelay";
import { bulkApprovalIds } from "../src/PendingApprovalBar";
import { inboxApprovable } from "../src/seework/Overview";
import { SeeworkUi } from "../src/seework/ui";
import type { FeedItem } from "../src/useServer";

const CWD = "D:\\work\\proj";
type Request = Extract<FeedItem, { kind: "request" }>;
const req = (key: string, tool: string, input: Record<string, unknown>): Request => ({ kind: "request", key, state: "pending", request: { id: key, tool, input } });
const cmd = (command: string) => sensitiveTargets({ tool: "Bash", input: { command } });
const card = (sw: boolean, items: FeedItem[]) => renderToStaticMarkup(createElement(SeeworkUi.Provider, { value: sw }, createElement(ArmDelay.Provider, { value: 0 }, createElement(Feed, { feed: items, sessionId: "s", cwd: CWD, engine: "claude-code", worktree: false, running: false, send() {} }))));

describe("قائمة الملفات الحساسة", () => {
  it.each([
    ".env", ".env.local", ".env.production", "prod.env", ".envrc", "certs\\server.pem", "tls/private.KEY", "a.p12", "b.pfx", "store.jks",
    "id_rsa", "id_ed25519", "id_ecdsa", "id_rsa.bak", "id_ed25519_sk", "C:\\Users\\x\\.ssh\\my_key", "~/.ssh",
    ".npmrc", ".netrc", "_netrc", ".pypirc", ".git-credentials", ".pgpass", ".htpasswd", "credentials.json", ".credentials.json", "application_default_credentials.json",
    "client_secret_123.json", "service-account.json", "secrets.yaml", "auth.json", "~/.aws/credentials", "~/.docker/config.json", "~/.kube/config", "dev-token",
    ".env.", ".env::$DATA",
  ])("حساس: %s", (p) => expect(isSensitivePath(p)).toBe(true));

  it.each([
    "src/env.ts", "environment.md", "id_rsa.pub", "~/.ssh/id_ed25519.pub", "~/.ssh/known_hosts", "process.env", "import.meta.env",
    "src/credentials.ts", "tokenizer.ts", "keys.ts", "package.json", "config.json", "README.md", ".gitignore",
  ])("مو حساس: %s", (p) => expect(isSensitivePath(p)).toBe(false));

  it("أوامر الطرفية: الاسم والتنصيص وcommas وأنماط * اللي ممكن تطابق ملف سر", () => {
    for (const command of ["cat .env", "cat ./config/.env.local", 'cat .e"n"v', "Get-Content a.txt,.npmrc", "git show HEAD:.env", "cat .en*", "cat *.pem", "head -n1 ~/.ssh/id_*", "grep -r x --include=*.{js,env} .", "cat *", "type C:\\p\\server.key"]) {
      expect(cmd(command), command).not.toEqual([]);
    }
    for (const command of ["cat src/app.ts", "ls *.ts", "git status", "grep -rn process.env src", "echo $env:PATH", "cat id_rsa.pub"]) expect(cmd(command), command).toEqual([]);
    expect(sensitiveTargets({ tool: "Grep", input: { pattern: "KEY", glob: "*.env" } })).toEqual(["*.env"]);
    expect(sensitiveTargets({ tool: "Grep", input: { pattern: ".env", path: "src" } })).toEqual([]);
  });
});

describe("الملف الحساس ما يدخل أي موافقة جماعية", () => {
  const feed = [req("a", "Read", { file_path: `${CWD}\\a.ts` }), req("b", "Read", { file_path: `${CWD}\\b.ts` }), req("s", "Read", { file_path: `${CWD}\\.env` }), req("c", "Bash", { command: "cat .npmrc" })];

  it("شريط «موافقة على القراءات» والنظرة العامة", () => {
    expect(bulkApprovalIds(feed, CWD)).toEqual(["a", "b"]);
    expect(inboxApprovable(feed[2], CWD)).toBe(false);
    expect(inboxApprovable(feed[3], CWD)).toBe(false);
  });

  it.each([true, false])("بطاقة القراءات: شارة على الصف و«الكل» يقول 2 من 4 · seework=%s", (sw) => {
    const html = card(sw, feed);
    expect(html.match(/data-sensitive/g)).toHaveLength(2);
    expect(html).toMatch(/موافقة على (2|٢) من (4|٤)/);
  });

  it.each([true, false])("بطاقة أمر وبطاقة تعديل عليها الشارة · seework=%s", (sw) => {
    expect(card(sw, [req("w", "Bash", { command: "rm .env" })])).toContain("data-sensitive");
    const edit: FeedItem = { kind: "edit", key: "e", state: "pending", edit: { id: "e", tool: "Write", filePath: `${CWD}\\.env`, before: "", after: "A=1" } };
    expect(card(sw, [edit])).toContain("data-sensitive");
    expect(card(sw, [req("n", "Bash", { command: "npm test" })])).not.toContain("data-sensitive");
  });
});
