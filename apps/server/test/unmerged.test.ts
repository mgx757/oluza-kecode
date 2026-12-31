import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WS_PROTOCOL, WS_TOKEN_PREFIX, remoteAllowed, toEnglish, type ClientCommand, type ServerEvent } from "@seework/shared";
import { openFolder, type OpenSpawn } from "../src/openFolder.js";
import { startServer, type ServerHandle } from "../src/server.js";
import { FakeAdapter } from "./fake-adapter.js";

let dataDir: string;
let repo: string;
const servers: ServerHandle[] = [];
const savedData = process.env.SEEWORK_DATA_DIR;
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });

beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "seework-um-data-"));
  process.env.SEEWORK_DATA_DIR = dataDir;
  repo = mkdtempSync(path.join(os.tmpdir(), "seework-um-repo-"));
  sh(repo, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "SeeWork Test"], ["user.email", "test@seework.local"], ["core.autocrlf", "false"], ["commit.gpgsign", "false"]]) sh(repo, "config", k, v);
  writeFileSync(path.join(repo, "a.txt"), "one\ntwo\n");
  writeFileSync(path.join(repo, "b.txt"), "one\ntwo\n");
  sh(repo, "add", "-A");
  sh(repo, "commit", "-q", "-m", "init");
});
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
  if (savedData === undefined) delete process.env.SEEWORK_DATA_DIR;
  else process.env.SEEWORK_DATA_DIR = savedData;
  for (const d of [repo, dataDir]) rmSync(d, { recursive: true, force: true, maxRetries: 40, retryDelay: 100 });
});

async function waitFor(cond: () => boolean, what: string, ms = 10_000) {
  for (let i = 0; i < ms / 20 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  if (!cond()) throw new Error(`ما تحقق: ${what}`);
}

async function boot() {
  const adapters: FakeAdapter[] = [];
  const h = await startServer({ port: 0, host: "127.0.0.1", checkEngines: async () => [], createAdapter: () => (adapters.push(new FakeAdapter()), adapters.at(-1)!) });
  servers.push(h);
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}`, [WS_PROTOCOL, WS_TOKEN_PREFIX + h.token]);
  const got: ServerEvent[] = [];
  ws.on("message", (m) => got.push(JSON.parse(m.toString())));
  await new Promise((r) => ws.once("open", r));
  await waitFor(() => got.some((e) => e.type === "sync"), "sync");
  const send = (cmd: ClientCommand) => ws.send(JSON.stringify(cmd));
  const of = <T extends ServerEvent["type"]>(t: T) => got.filter((e): e is Extract<ServerEvent, { type: T }> => e.type === t);
  return { h, ws, adapters, send, of, session: () => of("session").at(-1)!.session };
}

async function started() {
  const t = await boot();
  t.send({ type: "start-session", cwd: repo, isolation: "worktree" });
  await waitFor(() => t.of("session").length > 0, "الجلسة");
  const { id, workspace } = t.session();
  const turn = async () => {
    const before = t.of("turn-done").length;
    t.send({ type: "prompt", sessionId: id, text: "عدّل" });
    await waitFor(() => t.session().status === "running", "الدور بدأ");
    t.adapters[0].host.onTurnDone({ isError: false });
    await waitFor(() => t.of("turn-done").length > before, "الدور خلص");
  };
  return { ...t, id, copy: workspace.worktreePath!, turn };
}

describe("التعديلات اللي ما انضمت للمشروع", () => {
  it("دمج بعد نهاية الدور مباشرة: ينتظر العدّ، والنسخة ما تبقى مقفولة", async () => {
    const t = await started();
    writeFileSync(path.join(t.copy, "a.txt"), "changed\n");
    await t.turn();
    t.send({ type: "merge-workspace", sessionId: t.id, message: "تعديل" });
    await waitFor(() => t.of("workspace-result").length > 0, "نتيجة الدمج");
    expect(t.of("workspace-result").at(-1)).toMatchObject({ ok: true });
    // العدد صفر بعد الدمج، فالحذف ما يسأل
    t.send({ type: "delete-session", sessionId: t.id });
    await waitFor(() => t.of("session-deleted").length > 0, "حذف الجلسة", 15_000);
    expect(existsSync(t.copy)).toBe(false);
  }, 40_000);

  it("إقفال الخادم بعد نهاية الدور مباشرة: ما يبقى git شغّال داخل النسخة", async () => {
    const u = await started();
    writeFileSync(path.join(u.copy, "b.txt"), "changed\n");
    await u.turn();
    await u.h.stop();
    // بدون إعادة محاولة: لو بقى git شغّال داخلها يفشل الحذف على ويندوز
    rmSync(u.copy, { recursive: true });
  }, 40_000);

  it("تنحسب بعد الدور، وتختفي لما ترجع الملفات، وتنحسب لما تنفتح الجلسة", async () => {
    const t = await started();
    expect(t.session().unmerged).toBeUndefined();
    writeFileSync(path.join(t.copy, "a.txt"), "changed\n");
    writeFileSync(path.join(t.copy, "new.txt"), "new\n");
    await t.turn();
    await waitFor(() => t.session().unmerged === 2, "ملفان");
    // المستخدم رجّع ملف وحذف الثاني بنفسه: يبان لما يفتح الجلسة
    writeFileSync(path.join(t.copy, "a.txt"), "one\ntwo\n");
    rmSync(path.join(t.copy, "new.txt"));
    t.send({ type: "load-history", sessionId: t.id });
    await waitFor(() => t.session().unmerged === undefined, "ما بقى شي");
  });

  it("تنحفظ مع الجلسة، وتروح بعد الدمج", async () => {
    const t = await started();
    writeFileSync(path.join(t.copy, "a.txt"), "changed\n");
    await t.turn();
    await waitFor(() => t.session().unmerged === 1, "ملف واحد");
    t.ws.close();
    await servers.splice(0)[0].stop();
    const again = await boot();
    const saved = again.of("session").find((e) => e.session.id === t.id)!.session;
    expect(saved.unmerged).toBe(1);
    again.send({ type: "merge-workspace", sessionId: t.id, message: "دمج" });
    await waitFor(() => again.of("workspace-result").length > 0, "الدمج", 20_000);
    expect(again.of("workspace-result")[0].ok).toBe(true);
    await waitFor(() => again.of("session").some((e) => e.session.workspace.mergedAt !== undefined), "اندمجت النسخة");
    expect(again.session().unmerged).toBeUndefined();
  }, 40_000);
});

describe("الدمج انرفض بسبب نهايات الأسطر", () => {
  const merge = async (prepare: () => void) => {
    const t = await started();
    writeFileSync(path.join(t.copy, "new.txt"), "new\n");
    prepare();
    t.send({ type: "merge-workspace", sessionId: t.id, message: "دمج" });
    await waitFor(() => t.of("workspace-result").length > 0, "النتيجة", 20_000);
    return { ...t, result: t.of("workspace-result")[0] };
  };

  it("كل الملفات فرقها CRLF: يقول كذا، والأمر المقترح يحلها والدمج يمشي", async () => {
    const t = await merge(() => {
      writeFileSync(path.join(repo, "a.txt"), "one\r\ntwo\r\n");
      writeFileSync(path.join(repo, "b.txt"), "one\r\ntwo\r\n");
    });
    expect(t.result).toMatchObject({ ok: false, files: ["a.txt", "b.txt"], lineEndings: { count: 2, attributes: false } });
    expect(t.result.message).toContain("يرى git أن 2 من ملفات المجلد الأصلي معدّلة");
    expect(toEnglish(t.result.message)).toBe("The merge stopped. Files in the original folder that git sees as changed: 2.\n• a.txt\n• b.txt");
    // الأمر نفسه اللي ينعرض للمستخدم، بعلامات التنصيص اللي فيه
    const args = [...t.result.lineEndings!.command!.matchAll(/'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2]);
    expect(args.shift()).toBe("git");
    sh(repo, ...args);
    expect(readFileSync(path.join(repo, "a.txt"), "utf8")).toBe("one\ntwo\n");
    t.send({ type: "merge-workspace", sessionId: t.id, message: "دمج" });
    await waitFor(() => t.of("workspace-result").length > 1, "الدمج الثاني", 20_000);
    expect(t.of("workspace-result")[1].ok).toBe(true);
  }, 40_000);

  it("فيه تعديل فعلي: الأمر ما يشمله أبداً، وبدون فرق نهايات ما يطلع التوضيح", async () => {
    const mixed = await merge(() => {
      writeFileSync(path.join(repo, ".gitattributes"), "");
      writeFileSync(path.join(repo, "a.txt"), "one\r\ntwo\r\n");
      writeFileSync(path.join(repo, "b.txt"), "one\r\nMINE\r\n");
    });
    expect(mixed.result.lineEndings).toMatchObject({ count: 1, attributes: true });
    expect(mixed.result.lineEndings!.command).toContain("'a.txt'");
    expect(mixed.result.lineEndings!.command).not.toContain("b.txt");
    writeFileSync(path.join(repo, "a.txt"), "one\ntwo\n");
    mixed.send({ type: "merge-workspace", sessionId: mixed.id, message: "دمج" });
    await waitFor(() => mixed.of("workspace-result").length > 1, "النتيجة الثانية", 20_000);
    const second = mixed.of("workspace-result")[1];
    expect(second.ok).toBe(false);
    expect(second.lineEndings).toBeUndefined();
  }, 40_000);

  it("اسم فيه أقواس مثل [id].js: الأمر يرجّعه هو بس", async () => {
    for (const f of ["[ab].js", "a.js"]) writeFileSync(path.join(repo, f), "one\ntwo\n");
    sh(repo, "add", "-A");
    sh(repo, "commit", "-q", "-m", "routes");
    const t = await merge(() => {
      writeFileSync(path.join(repo, "[ab].js"), "one\r\ntwo\r\n");
      writeFileSync(path.join(repo, "a.js"), "one\nMINE\n");
    });
    const args = [...t.result.lineEndings!.command!.matchAll(/'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2]).slice(1);
    sh(repo, ...args);
    expect(readFileSync(path.join(repo, "[ab].js"), "utf8")).toBe("one\ntwo\n");
    expect(readFileSync(path.join(repo, "a.js"), "utf8")).toBe("one\nMINE\n");
  }, 40_000);

  it("تعديل حقيقي مجهّز والمجلد رجع مثل الأصل: ما ينقال إنه نهايات أسطر، لأن الأمر بيمسح المجهّز", async () => {
    const t = await merge(() => {
      writeFileSync(path.join(repo, "a.txt"), "one\nSTAGED\n");
      sh(repo, "add", "a.txt");
      writeFileSync(path.join(repo, "a.txt"), "one\r\ntwo\r\n");
    });
    expect(t.result.ok).toBe(false);
    expect(t.result.lineEndings).toBeUndefined();
  }, 40_000);

  it("ملف اسمه فيه علامة تنصيص: بدون أمر جاهز", async () => {
    writeFileSync(path.join(repo, "it's.txt"), "one\ntwo\n");
    sh(repo, "add", "-A");
    sh(repo, "commit", "-q", "-m", "quote");
    const t = await merge(() => writeFileSync(path.join(repo, "it's.txt"), "one\r\ntwo\r\n"));
    expect(t.result.lineEndings).toMatchObject({ count: 1 });
    expect(t.result.lineEndings!.command).toBeUndefined();
  }, 40_000);
});

describe("افتح المجلد", () => {
  const fake = (event: "spawn" | "error") => {
    const calls: [string, string[]][] = [];
    const spawn: OpenSpawn = (cmd, args) => {
      calls.push([cmd, args]);
      const child = Object.assign(new EventEmitter(), { unref() {} });
      queueMicrotask(() => child.emit(event, new Error("x")));
      return child;
    };
    return { calls, spawn };
  };

  it("برنامج النظام والمسار كمعامل واحد، والخطأ يوصل", async () => {
    const ok = fake("spawn");
    await openFolder(repo, ok.spawn, "win32");
    await openFolder(repo, ok.spawn, "darwin");
    await openFolder(repo, ok.spawn, "linux");
    expect(ok.calls).toEqual([["explorer.exe", [repo]], ["open", [repo]], ["xdg-open", [repo]]]);
    await expect(openFolder(repo, fake("error").spawn, "win32")).rejects.toThrow("تعذّر فتح المجلد");
    await expect(openFolder(path.join(repo, "nope"), ok.spawn, "win32")).rejects.toThrow("غير موجود");
  });

  it("من الكمبيوتر بس: الجوال ما يقدر يفتح نافذة على الجهاز", () => {
    expect(remoteAllowed({ type: "open-folder", sessionId: "a" })).toBe(false);
    expect(remoteAllowed({ type: "open-folder", sessionId: "a", project: true })).toBe(false);
    expect(remoteAllowed({ type: "set-preference", key: "warnLargeReads", value: true })).toBe(true);
  });
});
