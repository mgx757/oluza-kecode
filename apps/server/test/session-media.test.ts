import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MEDIA_CHUNK_BYTES, STORED_MEDIA, mediaType, type MediaChunk, type ServerEvent } from "@seework/shared";
import { AcpAdapter } from "../src/engines/acp.js";
import { ClaudeAdapter } from "../src/engines/claude.js";
import { CodexAdapter } from "../src/engines/codex.js";
import { Session } from "../src/session.js";
import { MAX_STORED_PER_TURN, mediaRoots, readMediaChunk, resolveMedia, sniffMedia, storeMedia } from "../src/sessionMedia.js";
import { FakeAdapter } from "./fake-adapter.js";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

let base: string;
let project: string;
let outside: string;
const before = process.env.SEEWORK_DATA_DIR;
beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), "seework-media-"));
  project = path.join(base, "project");
  outside = path.join(base, "outside");
  for (const d of [project, outside, path.join(project, "out")]) mkdirSync(d);
  writeFileSync(path.join(project, "out", "a.png"), PNG);
  writeFileSync(path.join(outside, "secret.png"), PNG);
  process.env.SEEWORK_DATA_DIR = path.join(base, "data");
});
afterEach(() => {
  if (before === undefined) delete process.env.SEEWORK_DATA_DIR;
  else process.env.SEEWORK_DATA_DIR = before;
  rmSync(base, { recursive: true, force: true });
});

const ok = (c: MediaChunk) => {
  if ("error" in c) throw new Error(c.error);
  return c;
};
const session = () => ({ cwd: project, workspace: { mode: "direct", originalDir: project, git: false } as never, uploadsDir: path.join(base, "uploads") });

describe("أي ملف ينعرض", () => {
  it("صور وفيديو من مجلد الجلسة بس، بأي صيغة مسار", () => {
    const file = path.join(project, "out", "a.png");
    for (const p of ["out/a.png", "./out/a.png", file, pathToFileURL(file).href]) expect(resolveMedia([project], p), p).toMatch(/a\.png$/);
    if (process.platform === "win32") expect(resolveMedia([project], file.replace(/^([A-Za-z]):/, "/$1").replace(/\\/g, "/"))).toMatch(/a\.png$/);
    writeFileSync(path.join(project, "notes.unknownext"), "x");
    for (const p of ["notes.unknownext", "out", "", "out/none.png", ".env", "a.constructor"]) expect(resolveMedia([project], p), p).toBeNull();
    expect(mediaType("x.MP4")).toEqual({ kind: "video", mime: "video/mp4" });
    writeFileSync(path.join(project, "report.pdf"), "x");
    expect(resolveMedia([project], "report.pdf")).toBe(path.join(project, "report.pdf"));
  });

  it("ملف كود ينقرأ كنص، وملفات الأسرار لا", () => {
    mkdirSync(path.join(project, "src"), { recursive: true });
    writeFileSync(path.join(project, "src", "cart.ts"), "export const a = 1;");
    writeFileSync(path.join(project, ".env"), "KEY=1");
    const got = readMediaChunk({ cwd: project, workspace: { mode: "direct", originalDir: project, git: false }, uploadsDir: project } as never, "src/cart.ts", 0);
    expect(got).toMatchObject({ mime: "text/plain", size: 19 });
    for (const p of [".env", "src/cart.exe", "../x.ts"]) expect(resolveMedia([project], p), p).toBeNull();
  });

  it("ملف برا المجلد أو على الشبكة ما ينفتح، حتى عن طريق رابط داخل المجلد", () => {
    for (const p of ["../outside/secret.png", path.join(outside, "secret.png"), pathToFileURL(path.join(outside, "secret.png")).href, "\\\\server\\share\\a.png", "//server/share/a.png", "file://server/share/a.png", "\\\\.\\pipe\\a.png", "out/a.png\0"])
      expect(resolveMedia([project], p), p).toBeNull();
    // junction يشتغل على ويندوز بدون صلاحيات
    symlinkSync(outside, path.join(project, "link"), "junction");
    expect(resolveMedia([project], "link/secret.png")).toBeNull();
    if (process.platform === "win32") expect(resolveMedia([project], "notes.txt:a.png")).toBeNull();
  });

  it("النسخة انحذفت بعد الدمج: مسارها القديم يلقى الملف في المشروع", () => {
    const worktreePath = path.join(base, "copies", "s1");
    const roots = mediaRoots({ cwd: worktreePath, workspace: { mode: "worktree", originalDir: project, worktreePath } as never });
    expect(resolveMedia(roots, path.join(worktreePath, "out", "a.png"))).toMatch(/project.out.a\.png$/);
    expect(resolveMedia(roots, "out/a.png")).toMatch(/project.out.a\.png$/);
  });
});

describe("القراءة بأجزاء", () => {
  it("الأجزاء تتجمّع لنفس الملف، والمدخلات الغلط ترجع خطأ بدون استثناء", () => {
    const data = Buffer.alloc(MEDIA_CHUNK_BYTES * 2 + 77, 7);
    data[MEDIA_CHUNK_BYTES] = 9;
    writeFileSync(path.join(project, "clip.mp4"), data);
    const parts: Buffer[] = [];
    let rev = "";
    for (let offset = 0; offset < data.length; ) {
      const c = ok(readMediaChunk(session(), "clip.mp4", offset));
      expect(c).toMatchObject({ offset, size: data.length, mime: "video/mp4" });
      expect(c.rev).toBe((rev ||= c.rev));
      const part = Buffer.from(c.data, "base64");
      parts.push(part);
      offset += part.length;
    }
    expect(parts).toHaveLength(3);
    expect(Buffer.concat(parts).equals(data)).toBe(true);
    for (const [p, o] of [["clip.mp4", -1], ["clip.mp4", 1.5], ["clip.mp4", data.length + 1], ["clip.mp4", "0"], [null, 0], [{}, 0], ["x.png", 0]] as const) expect(readMediaChunk(session(), p, o)).toEqual({ error: "missing" });
  });

  it("المحفوظة من المحرّك تنقرأ من مجلد مرفقات الجلسة بس", () => {
    const s = session();
    const saved = storeMedia(s.uploadsDir, { data: PNG.toString("base64") })!;
    expect(ok(readMediaChunk(s, STORED_MEDIA + saved.file, 0)).data).toBe(PNG.toString("base64"));
    expect(readMediaChunk(s, `${STORED_MEDIA}../project/out/a.png`, 0)).toEqual({ error: "missing" });
    expect(readMediaChunk(s, saved.file, 0)).toEqual({ error: "missing" });
  });
});

describe("صور يرجّعها المحرّك", () => {
  it("النوع من المحتوى نفسه، وغير الصور ما تنحفظ، والمكررة مرة وحدة", () => {
    const dir = path.join(base, "up");
    expect(sniffMedia(PNG)).toBe("png");
    expect(sniffMedia(Buffer.from("<svg onload=alert(1)></svg>"))).toBeNull();
    expect(storeMedia(dir, { data: Buffer.from("not an image at all").toString("base64") })).toBeNull();
    const a = storeMedia(dir, { data: `data:image/jpeg;base64,${PNG.toString("base64")}` })!;
    expect(a.file).toMatch(/^media-[0-9a-f]{24}\.png$/);
    expect(storeMedia(dir, { path: path.join(outside, "secret.png") })).toEqual(a);
    expect(storeMedia(dir, { path: "\\\\server\\share\\a.png" })).toBeNull();
    expect(readdirSync(dir)).toEqual([a.file]);
  });

  it("الجلسة تكتبها حدثاً محفوظاً قبل نهاية الدور، ولها حد في الدور الواحد", async () => {
    const events: ServerEvent[] = [];
    const adapter = new FakeAdapter();
    const s = new Session(project, (e) => events.push(e), "claude-code", adapter, {});
    await s.submit("ارسم", []);
    adapter.host.onMedia!({ data: PNG.toString("base64") });
    adapter.host.onMedia!({ data: PNG.toString("base64") });
    adapter.host.onMedia!({ data: "xx" });
    adapter.host.onMedia!({ path: path.join(outside, "missing.png") });
    const media = () => events.filter((e) => e.type === "media") as { path: string; seq?: number }[];
    expect(media()).toHaveLength(1);
    expect(media()[0]!.seq).toBeGreaterThan(0);
    expect(ok(readMediaChunk(s, media()[0]!.path, 0)).mime).toBe("image/png");
    for (let i = 0; i < MAX_STORED_PER_TURN + 5; i++) adapter.host.onMedia!({ data: Buffer.concat([PNG, Buffer.from([i])]).toString("base64") });
    expect(media()).toHaveLength(MAX_STORED_PER_TURN);
    adapter.host.onTurnDone({ isError: false });
    await s.close();
  });
});

describe("كل محرّك يبلّغ عن صوره", () => {
  function rig(adapter: object, fields: Record<string, unknown>) {
    const seen: string[] = [];
    const host = {
      onText: (t: string) => seen.push(`text:${t}`), onToolUse: () => {}, onEngineSessionId: () => {}, onToolDone: (id: string) => seen.push(`done:${id}`),
      onMedia: (m: { data?: string; path?: string }) => seen.push(`media:${m.data ?? m.path}`),
    };
    return { seen, a: Object.assign(adapter, { host, options: { cwd: process.cwd() }, ...fields }) as unknown as Record<string, (...args: unknown[]) => void> };
  }
  const image = (data: string) => ({ type: "image", data, mimeType: "image/png" });

  it("Codex: توليد الصور ونتائج MCP، بدون لقطات أدوات SeeWork", () => {
    const { seen, a } = rig(new CodexAdapter(), { threadId: "t" });
    const done = (item: object) => a.onNotification!("item/completed", { threadId: "t", turnId: "1", item });
    done({ type: "imageGeneration", id: "1", status: "completed", result: "AAA", savedPath: "/x/a.png" });
    done({ type: "imageGeneration", id: "2", status: "completed", result: "", savedPath: "/x/b.png" });
    done({ type: "imageGeneration", id: "3", status: "failed", result: "" });
    done({ type: "mcpToolCall", id: "4", server: "art", tool: "draw", result: { content: [{ type: "text", text: "ok" }, image("BBB")] } });
    done({ type: "mcpToolCall", id: "5", server: "seework", tool: "preview", result: { content: [image("NO")] } });
    done({ type: "mcpToolCall", id: "6", server: "art", tool: "draw", result: null });
    expect(seen).toEqual(["media:AAA", "media:/x/b.png", "media:BBB"]);
  });

  it("Claude: نتائج أدوات MCP بس، مو الصور اللي يقراها من الملفات", () => {
    const { seen, a } = rig(new ClaudeAdapter({} as never), {});
    const use = (id: string, name: string) => a.handle!({ type: "assistant", session_id: "s", message: { content: [{ type: "tool_use", id, name, input: {} }] } });
    const result = (id: string, data: string, is_error = false) => a.handle!({ type: "user", session_id: "s", message: { content: [{ type: "tool_result", tool_use_id: id, is_error, content: [{ type: "image", source: { type: "base64", media_type: "image/png", data } }] }] } });
    use("1", "mcp__art__draw");
    use("2", "Read");
    use("3", "mcp__seework__preview_screenshot");
    use("4", "mcp__art__draw");
    result("1", "AAA");
    result("2", "NO");
    result("3", "NO");
    result("4", "NO", true);
    expect(seen).toEqual(["media:AAA", "done:1", "done:2", "done:3", "done:4"]);
  });

  it("ACP: صورة وسط الرد أو من أداة، بترتيبها", () => {
    const { seen, a } = rig(new AcpAdapter("cursor" as never), { sessionId: "t", busy: true });
    const up = (update: object) => a.onUpdate!({ sessionId: "t", update });
    up({ sessionUpdate: "agent_message_chunk", messageId: "1", content: { type: "text", text: "هذي" } });
    up({ sessionUpdate: "agent_message_chunk", messageId: "1", content: image("AAA") });
    const tool = (toolCallId: string, kind: string, data: string, rawInput: object = {}) => up({ sessionUpdate: "tool_call", toolCallId, title: "x", kind, status: "completed", rawInput, content: [{ type: "content", content: image(data) }] });
    tool("1", "other", "BBB");
    tool("2", "read", "NO");
    tool("3", "other", "NO", { ServerName: "seework" });
    expect(seen).toEqual(["text:هذي", "media:AAA", "media:BBB", "done:1", "done:2", "done:3"]);
  });
});
