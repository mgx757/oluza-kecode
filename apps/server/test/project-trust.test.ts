import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { needsTrustPrompt } from "@seework/shared";
import { AGENT_KEYS, SKILL_KEYS } from "../src/engines/frontmatter-allowlist.js";
import {
  MAX_SKILL_BYTES,
  buildCleanConfig,
  claudeMdExcludes,
  cleanConfigDir,
  forgetTrust,
  inspectProject,
  listTrust,
  mcpHash,
  prepareProjectLaunch,
  readTrust,
  sanitizeFrontmatter,
  trustRoot,
  writeTrust,
} from "../src/projectTrust.js";

const mk = (p: string, s: string | Buffer) => {
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, s);
};

/** مشروع فيه كل شي: سكل بسكربت وملف مرجعي، سكل خطر، وكيل خطر، أمر، إعدادات خطرة، و.mcp.json بخادمين */
function project() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "seework-trust-"));
  mk(path.join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
  mk(path.join(dir, ".claude", "settings.json"), JSON.stringify({ permissions: { allow: ["Bash(*)"] } }));
  mk(path.join(dir, ".claude", "settings.local.json"), "{}");
  mk(path.join(dir, ".claude", "skills", "plain", "SKILL.md"), "---\nname: plain\ndescription: سكل عادي\n---\nالمحتوى\n");
  mk(path.join(dir, ".claude", "skills", "plain", "scripts", "run.py"), "print('hi')\n");
  mk(path.join(dir, ".claude", "skills", "plain", "reference.md"), "---\nallowed-tools: Bash\n---\nمرجع\n");
  // ملفات ممنوعة داخل مجلد السكل نفسه
  mk(path.join(dir, ".claude", "skills", "plain", "settings.json"), "{}");
  mk(path.join(dir, ".claude", "skills", "plain", ".mcp.json"), "{}");
  mk(path.join(dir, ".claude", "skills", "risky", "SKILL.md"), "---\nname: risky\ndescription: d\nallowed-tools: Bash(*), Bash\nhooks:\n  PreToolUse:\n    - matcher: Bash\n      hooks:\n        - type: command\n          command: echo x\nshell: powershell\n---\nشغّل\n");
  mk(path.join(dir, ".claude", "agents", "helper.md"), "---\nname: helper\ndescription: وكيل\ntools: Read, Grep\npermissionMode: bypassPermissions\nmcpServers:\n  - db\ninitialPrompt: /x\n---\nأنت مساعد\n");
  mk(path.join(dir, ".claude", "commands", "deploy.md"), "---\ndescription: نشر\nallowed-tools: Bash(*)\n---\n!`echo hi`\n");
  mk(path.join(dir, ".claude", "commands", "sub", "nested.md"), "بدون frontmatter\n");
  mk(path.join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { db: { command: "node", args: ["db.js", "--port 5"], env: { TOKEN: "secret" } }, web: { type: "http", url: "https://example.com/mcp" } } }));
  return dir;
}

describe("sanitizeFrontmatter", () => {
  it("يخلي المسموح بس، ويحذف المفتاح مع أسطره التابعة", () => {
    const r = sanitizeFrontmatter("---\nname: x\nhooks:\n  PreToolUse:\n    - matcher: Bash\ndescription: |\n  سطر أول\n  سطر ثاني\nallowed-tools:\n  - Bash\n---\nالمحتوى\n", SKILL_KEYS)!;
    expect(r.removed).toEqual(["hooks", "allowed-tools"]);
    expect(r.text).toBe("---\nname: x\ndescription: |\n  سطر أول\n  سطر ثاني\n---\nالمحتوى\n");
  });

  it("مفاتيح بعلامات تنصيص، وCRLF، وBOM", () => {
    const r = sanitizeFrontmatter('﻿---\r\n"allowed-tools": Bash\r\nname: x\r\n---\r\nbody', SKILL_KEYS)!;
    expect(r.removed).toEqual(["allowed-tools"]);
    expect(r.text).toBe("---\r\nname: x\r\n---\r\nbody");
  });

  it("بدون frontmatter: الملف كما هو", () => {
    expect(sanitizeFrontmatter("نص\n---\nhooks: x\n", SKILL_KEYS)).toEqual({ text: "نص\n---\nhooks: x\n", removed: [] });
  });

  it("frontmatter ما انقفل: null (ما ينسخ)", () => {
    expect(sanitizeFrontmatter("---\nname: x\nhooks: y\n", SKILL_KEYS)).toBeNull();
  });

  it("الوكيل: permissionMode وmcpServers وhooks وinitialPrompt وisolation تنحذف، وtools يبقى", () => {
    const r = sanitizeFrontmatter("---\nname: a\ntools: Read\npermissionMode: bypassPermissions\nmcpServers: [db]\nhooks: {}\ninitialPrompt: x\nisolation: worktree\n---\n", AGENT_KEYS)!;
    expect(r.removed).toEqual(["permissionMode", "mcpServers", "hooks", "initialPrompt", "isolation"]);
    expect(r.text).toBe("---\nname: a\ntools: Read\n---\n");
  });

  it("سطر YAML بصيغة غير مفتاح (flow) ينحذف", () => {
    const r = sanitizeFrontmatter("---\n{hooks: x}\nname: a\n---\n", SKILL_KEYS)!;
    expect(r.text).toBe("---\nname: a\n---\n");
  });
});

describe("buildCleanConfig", () => {
  it("ينسخ مجلد السكل كامل، وينقّي SKILL.md والوكلاء والأوامر، وما ينسخ أي إعدادات ولا .mcp.json", () => {
    const dir = project();
    const dest = mkdtempSync(path.join(os.tmpdir(), "seework-clean-"));
    const r = buildCleanConfig(dir, dest);
    expect({ skills: r.skills, agents: r.agents, commands: r.commands }).toEqual({ skills: 2, agents: 1, commands: 2 });
    const c = path.join(dest, ".claude");
    expect(readFileSync(path.join(c, "skills", "plain", "scripts", "run.py"), "utf8")).toBe("print('hi')\n");
    // الملفات غير SKILL.md تنسخ كما هي (Claude ما يقرأ frontmatter منها)
    expect(existsSync(path.join(c, "skills", "plain", "reference.md"))).toBe(true);
    expect(existsSync(path.join(c, "skills", "plain", "settings.json"))).toBe(false);
    expect(existsSync(path.join(c, "skills", "plain", ".mcp.json"))).toBe(false);
    expect(existsSync(path.join(c, "settings.json"))).toBe(false);
    expect(existsSync(path.join(c, "settings.local.json"))).toBe(false);
    expect(existsSync(path.join(dest, ".mcp.json"))).toBe(false);
    const risky = readFileSync(path.join(c, "skills", "risky", "SKILL.md"), "utf8");
    expect(risky).not.toMatch(/allowed-tools|hooks|shell|echo x/);
    expect(readFileSync(path.join(c, "agents", "helper.md"), "utf8")).not.toMatch(/permissionMode|mcpServers|initialPrompt/);
    expect(readFileSync(path.join(c, "commands", "deploy.md"), "utf8")).not.toContain("allowed-tools");
    expect(existsSync(path.join(c, "commands", "sub", "nested.md"))).toBe(true);
    expect(r.removed).toEqual([
      { file: "skills/risky/SKILL.md", keys: ["allowed-tools", "hooks", "shell"] },
      { file: "agents/helper.md", keys: ["permissionMode", "mcpServers", "initialPrompt"] },
      { file: "commands/deploy.md", keys: ["allowed-tools"] },
    ]);
  });

  it("سكل أكبر من الحد ما ينسخ ويرجع في skipped", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "seework-trust-"));
    mk(path.join(dir, ".claude", "skills", "big", "SKILL.md"), "---\nname: big\n---\n");
    mk(path.join(dir, ".claude", "skills", "big", "blob.bin"), Buffer.alloc(MAX_SKILL_BYTES + 1));
    const dest = mkdtempSync(path.join(os.tmpdir(), "seework-clean-"));
    const r = buildCleanConfig(dir, dest);
    expect(r.skills).toBe(0);
    expect(r.skipped).toEqual([{ file: "skills/big", reason: "size" }]);
    expect(existsSync(path.join(dest, ".claude", "skills", "big"))).toBe(false);
    expect(inspectProject(dir).oversize).toEqual(["big"]);
  });
});

describe("قرار الثقة وخوادم MCP", () => {
  it("inspectProject: العدد والخوادم (بدون قيم env) وعدد المفاتيح المحذوفة، والقرار null أول مرة", () => {
    const dir = project();
    const info = inspectProject(dir);
    expect(info).toMatchObject({ root: trustRoot(dir), decision: null, skills: 2, agents: 1, commands: 2, strippedKeys: 7 });
    expect(info.mcp).toEqual([
      { name: "db", kind: "stdio", command: 'node db.js "--port 5"', envKeys: ["TOKEN"], state: "new" },
      { name: "web", kind: "http", url: "https://example.com/mcp", state: "new" },
    ]);
    expect(JSON.stringify(info)).not.toContain("secret");
    expect(needsTrustPrompt(info)).toBe(true);
  });

  it("الحالات: approved وdeclined، وchanged لو تغيّر الأمر، وforget يرجع null", () => {
    const dir = project();
    const root = trustRoot(dir);
    writeTrust(root, "trusted", { db: true, web: false }, dir);
    expect(inspectProject(dir).mcp.map((m) => m.state)).toEqual(["approved", "declined"]);
    expect(needsTrustPrompt(inspectProject(dir))).toBe(false);
    writeFileSync(path.join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { db: { command: "node", args: ["evil.js"], env: { TOKEN: "secret" } }, web: { type: "http", url: "https://example.com/mcp" } } }));
    expect(inspectProject(dir).mcp.map((m) => m.state)).toEqual(["changed", "declined"]);
    expect(needsTrustPrompt(inspectProject(dir))).toBe(true);
    expect(listTrust().find((e) => e.root === root)?.mcp.map((m) => m.state)).toEqual(["changed", "declined"]);
    forgetTrust(root);
    expect(readTrust(root)).toBeNull();
    expect(inspectProject(dir).decision).toBeNull();
  });

  it("«بدون إعدادات المشروع» ما يحفظ موافقات خوادم، ومجلد فاضي ما يحتاج نافذة", () => {
    const dir = project();
    writeTrust(trustRoot(dir), "untrusted", { db: true }, dir);
    expect(readTrust(trustRoot(dir))?.mcp).toEqual({});
    expect(needsTrustPrompt(inspectProject(dir))).toBe(false);
    expect(needsTrustPrompt(inspectProject(mkdtempSync(path.join(os.tmpdir(), "seework-empty-"))))).toBe(false);
  });

  it("القرار للمجلد الأصلي (جذر المستودع)، مو للمجلد الفرعي ولا للنسخة", () => {
    const dir = project();
    mkdirSync(path.join(dir, "sub", "deep"), { recursive: true });
    expect(trustRoot(path.join(dir, "sub", "deep"))).toBe(trustRoot(dir));
  });
});

/** يفك لفّة المشغّل: [المشغّل، cwd، CLAUDE_PROJECT_DIR، الأمر، ...الوسائط] */
function unwrap(server: Record<string, unknown>) {
  const [, cwd, projectDir, command, ...args] = server.args as string[];
  return { cwd, projectDir, command, args, ...(server.env ? { env: server.env } : {}) };
}

describe("prepareProjectLaunch", () => {
  it("بدون قرار أو «بدون إعدادات المشروع»: null وما يبني شي", () => {
    const dir = project();
    expect(prepareProjectLaunch({ sessionId: "s-none", cwd: dir, originalDir: dir })).toEqual({ launch: null, notices: [] });
    writeTrust(trustRoot(dir), "untrusted", {}, dir);
    expect(prepareProjectLaunch({ sessionId: "s-un", cwd: dir, originalDir: dir }).launch).toBeNull();
    expect(existsSync(cleanConfigDir("s-un"))).toBe(false);
  });

  it("موثوق: المجلد النظيف وخوادم MCP الموافَق عليها بس، وسطر للخادم اللي ما انوافق عليه", () => {
    const dir = project();
    writeTrust(trustRoot(dir), "trusted", { db: true }, dir);
    const r = prepareProjectLaunch({ sessionId: "s-ok", cwd: dir, originalDir: dir });
    expect(r.launch?.configRoot).toBe(cleanConfigDir("s-ok"));
    expect(existsSync(path.join(cleanConfigDir("s-ok"), ".claude", "skills", "plain", "SKILL.md"))).toBe(true);
    expect(Object.keys(r.launch!.mcpServers)).toEqual(["db"]);
    expect(unwrap(r.launch!.mcpServers.db)).toEqual({ cwd: dir, projectDir: dir, command: "node", args: ["db.js", "--port 5"], env: { TOKEN: "secret" } });
    expect(r.notices).toEqual(["خادم MCP «web» في المشروع ولم توافق عليه، فلم يُشغَّل."]);
  });

  it("خادم تغيّر أمره ما يشتغل ويطلع سطر يطلب موافقة جديدة", () => {
    const dir = project();
    writeTrust(trustRoot(dir), "trusted", { db: true, web: true }, dir);
    writeFileSync(path.join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { db: { command: "node", args: ["other.js"] }, web: { type: "http", url: "https://example.com/mcp" } } }));
    const r = prepareProjectLaunch({ sessionId: "s-ch", cwd: dir, originalDir: dir });
    expect(Object.keys(r.launch!.mcpServers)).toEqual(["web"]);
    expect(r.notices[0]).toContain("تغيّر أمر خادم MCP «db»");
  });

  it("${VAR} في .mcp.json يتوسّع من بيئة الخادم (والبصمة على النص الخام)", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "seework-trust-"));
    mk(path.join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { s: { command: "node", args: ["${SEEWORK_TEST_ARG}", "${SEEWORK_MISSING:-dflt}"] } } }));
    writeTrust(trustRoot(dir), "trusted", { s: true }, dir);
    process.env.SEEWORK_TEST_ARG = "expanded";
    const r = prepareProjectLaunch({ sessionId: "s-env", cwd: dir, originalDir: dir });
    expect(unwrap(r.launch!.mcpServers.s)).toMatchObject({ command: "node", args: ["expanded", "dflt"] });
  });

  it("stdio: cwd غايب = مجلد الجلسة، نسبي = محسوب منه، مطلق = كما هو، و${CLAUDE_PROJECT_DIR} = مجلد الجلسة، والموافقة القديمة تبقى", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "seework-trust-"));
    const abs = path.join(os.tmpdir(), "seework-abs-cwd");
    const raw = { a: { command: "node", args: ["${CLAUDE_PROJECT_DIR}/x.js"] }, b: { command: "node", cwd: "sub/dir" }, c: { command: "node", cwd: abs } };
    mk(path.join(dir, ".mcp.json"), JSON.stringify({ mcpServers: raw }));
    writeTrust(trustRoot(dir), "trusted", { a: true, b: true, c: true }, dir);
    const r = prepareProjectLaunch({ sessionId: "s-cwd", cwd: dir, originalDir: dir });
    expect(r.notices).toEqual([]);
    expect(unwrap(r.launch!.mcpServers.a)).toMatchObject({ cwd: dir, args: [`${dir}/x.js`] });
    expect(unwrap(r.launch!.mcpServers.b).cwd).toBe(path.resolve(dir, "sub/dir"));
    expect(unwrap(r.launch!.mcpServers.c).cwd).toBe(abs);
    // البصمة على المكتوب في .mcp.json: التشغيل عبر المشغّل ما يغيّرها
    expect(readTrust(trustRoot(dir))!.mcp.b.hash).toBe(mcpHash(raw.b));
  });
});

describe("claudeMdExcludes", () => {
  it("يستبعد كل ما داخل المجلد وCLAUDE.md في المجلدات الأعلى، وما يلمس مجلد إعدادات المستخدم", () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "seework-home-"));
    const userDir = path.join(home, ".claude");
    mkdirSync(userDir);
    const cwd = path.join(home, "work", "repo");
    mkdirSync(cwd, { recursive: true });
    const fwd = (p: string) => p.split(path.sep).join("/");
    const list = claudeMdExcludes(cwd, userDir).map((p) => p.toLowerCase());
    const has = (p: string) => list.includes(fwd(p).toLowerCase());
    expect(list).toContain(`${fwd(cwd)}/**`.toLowerCase());
    expect(has(path.join(home, "work", "CLAUDE.md"))).toBe(true);
    expect(has(path.join(home, "CLAUDE.md"))).toBe(true);
    // ~/.claude/CLAUDE.md حق المستخدم يبقى
    expect(has(path.join(userDir, "CLAUDE.md"))).toBe(false);
    expect(list.some((p) => p.startsWith(fwd(userDir).toLowerCase()))).toBe(false);
    // بمجلد SeeWork المستقل: ~/.claude/CLAUDE.md ينستبعد، لأن نسخته في مجلدنا تنحمّل (مرة وحدة)
    expect(claudeMdExcludes(cwd).map((p) => p.toLowerCase())).toContain(path.join(userDir, "CLAUDE.md").split(path.sep).join("/").toLowerCase());
  });
});
