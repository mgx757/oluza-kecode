import { describe, expect, it } from "vitest";
import type { ServerEvent, SessionInfo } from "@seework/shared";
import { DEFAULT_SIZES, LIMITS, changedDirs, detectEol, languageFor, loadSizes, parseRootKey, resizeBottom, resizeInline, rootKey, rootReadOnly, toDisk, treeChildren } from "../src/editorModel";
import { FsStore } from "../src/fsStore";

describe("أحجام اللوحات", () => {
  it("المحفوظ التالف أو خارج الحدود يرجع للافتراضي أو يتقيّد", () => {
    expect(loadSizes(null)).toEqual(DEFAULT_SIZES);
    expect(loadSizes("{not json")).toEqual(DEFAULT_SIZES);
    expect(loadSizes(JSON.stringify({ explorer: 5, agents: 99999, bottom: "x", bottomOpen: true }))).toEqual({ explorer: LIMITS.explorer.min, agents: LIMITS.agents.max, bottom: DEFAULT_SIZES.bottom, bottomOpen: true, explorerOpen: true, agentsOpen: true });
  });

  it("السحب في RTL: لوحة البداية (يمين) تكبر لما يروح الفاصل يسار، ولوحة النهاية بالعكس", () => {
    const r = { min: 100, max: 500 };
    expect(resizeInline(200, -40, "start", true, r)).toBe(240);
    expect(resizeInline(200, -40, "end", true, r)).toBe(160);
    expect(resizeInline(200, 40, "start", false, r)).toBe(240);
    expect(resizeInline(200, 40, "end", false, r)).toBe(160);
    expect(resizeInline(200, -1000, "start", true, r)).toBe(500);
    expect(resizeBottom(200, -50)).toBe(250);
    expect(resizeBottom(200, 10_000)).toBe(LIMITS.bottom.min);
  });
});

describe("الجذر", () => {
  const s = (id: string, status: SessionInfo["status"], worktreePath?: string, extra: Partial<SessionInfo> = {}) =>
    ({ id, status, workspace: { mode: worktreePath ? "worktree" : "direct", originalDir: "/p", git: true, ...(worktreePath ? { worktreePath, state: "active" } : {}) }, ...extra }) as SessionInfo;

  it("المفتاح يرجع لنفس الجذر", () => {
    for (const r of [{ kind: "project", path: "C:\\x\\y" }, { kind: "session", sessionId: "abc" }] as const) expect(parseRootKey(rootKey(r))).toEqual(r);
    expect(parseRootKey("zz")).toBeNull();
    expect(parseRootKey("p:")).toBeNull();
  });

  it("للقراءة فقط لو أي جلسة على نفس النسخة شغّالة أو فيها دمج", () => {
    const root = { kind: "session", sessionId: "a" } as const;
    expect(rootReadOnly(root, [s("a", "idle", "/wt"), s("b", "idle", "/wt")])).toBe(false);
    expect(rootReadOnly(root, [s("a", "idle", "/wt"), s("b", "running", "/wt")])).toBe(true);
    expect(rootReadOnly(root, [s("a", "awaiting-approval", "/wt")])).toBe(true);
    expect(rootReadOnly(root, [s("a", "idle", "/wt", { workspaceOp: "merging" })])).toBe(true);
    expect(rootReadOnly(root, [s("a", "idle", "/wt"), s("c", "running", "/other")])).toBe(false);
    expect(rootReadOnly({ kind: "project", path: "/p" }, [s("x", "running")])).toBe(false);
  });
});

describe("شجرة المستكشف", () => {
  it("تضيف المحذوف (ملفات ومجلدات اختفت) مع العلامات، والمجلدات أولاً", () => {
    const marks = { "src/a.ts": "modified", "src/gone.ts": "deleted", "src/old/x.ts": "deleted", "src/new.ts": "untracked", "top.ts": "deleted" } as const;
    expect(treeChildren("src", [{ name: "a.ts", dir: false }, { name: "new.ts", dir: false }, { name: "lib", dir: true }], marks)).toEqual([
      { name: "lib", path: "src/lib", dir: true },
      { name: "old", path: "src/old", dir: true, deleted: true },
      { name: "a.ts", path: "src/a.ts", dir: false, mark: "modified" },
      { name: "gone.ts", path: "src/gone.ts", dir: false, mark: "deleted", deleted: true },
      { name: "new.ts", path: "src/new.ts", dir: false, mark: "untracked" },
    ]);
    expect(treeChildren("", [{ name: "src", dir: true }], marks).map((e) => e.name)).toEqual(["src", "top.ts"]);
  });

  it("المجلدات اللي فيها تغيير بأي عمق", () => {
    expect([...changedDirs({ "a/b/c.ts": "modified", "d.ts": "added" })].sort()).toEqual(["a", "a/b"]);
  });
});

describe("الملفات", () => {
  it("اللغة من الامتداد", () => {
    expect(languageFor("src/App.tsx")).toBe("tsx");
    expect(languageFor("x/README.MD")).toBe("markdown");
    expect(languageFor("Makefile")).toBe(null);
    expect(languageFor(".gitignore")).toBe(null);
    expect(languageFor("a.py")).toBe("python");
  });

  it("نهايات الأسطر: CRLF ترجع عند الحفظ", () => {
    expect(detectEol("a\r\nb\r\nc\n")).toBe("\r\n");
    expect(detectEol("a\nb")).toBe("\n");
    expect(toDisk("a\nb\n", "\r\n")).toBe("a\r\nb\r\n");
    expect(toDisk("a\nb\n", "\n")).toBe("a\nb\n");
  });
});

describe("طلبات الملفات", () => {
  it("الرد بنفس reqId يحل الطلب، وغيره يتجاهل، والانقطاع يرفض المعلّق", async () => {
    const store = new FsStore();
    const sent: { reqId: string }[] = [];
    store.setSender((c) => (sent.push(c as unknown as { reqId: string }), true));
    const p = store.request({ type: "fs-list", root: { kind: "project", path: "/p" }, dir: "" });
    expect(store.handle({ type: "fs-list", reqId: "other", dir: "", entries: [] } as ServerEvent)).toBe(true);
    store.handle({ type: "fs-list", reqId: sent[0].reqId, dir: "", entries: [{ name: "a", dir: false }] } as ServerEvent);
    await expect(p).resolves.toMatchObject({ entries: [{ name: "a" }] });
    expect(store.handle({ type: "sync", sessionIds: [] } as ServerEvent)).toBe(false);

    const q = store.request({ type: "fs-status", root: { kind: "project", path: "/p" } });
    store.disconnected();
    await expect(q).rejects.toThrow();
    store.setSender(null);
    await expect(store.request({ type: "fs-status", root: { kind: "project", path: "/p" } })).rejects.toThrow(/متصل/);
  });
});

import { installCloseGuard, unsavedCount } from "../src/editorModel";

describe("تحذير إغلاق النافذة", () => {
  /** نافذة وهمية: نخزّن المستمع ونشغّله بحدث بسيط */
  const fakeWindow = () => {
    let fn: ((e: BeforeUnloadEvent) => void) | null = null;
    return {
      addEventListener: (_t: string, f: (e: BeforeUnloadEvent) => void) => void (fn = f),
      removeEventListener: () => void (fn = null),
      fire() {
        const e = { prevented: false, returnValue: undefined as unknown, preventDefault() { this.prevented = true; } };
        fn?.(e as unknown as BeforeUnloadEvent);
        return e;
      },
    };
  };
  it("تبويب غير محفوظ: يمنع الإغلاق بتأكيد، وبدونه لا", () => {
    const w = fakeWindow();
    let dirty = 0;
    installCloseGuard(() => dirty, w as unknown as Window);
    expect(w.fire().prevented).toBe(false);
    dirty = 1; // تعديل جاء بعد التركيب
    const e = w.fire();
    expect(e.prevented).toBe(true);
    expect(e.returnValue).toBe("");
    dirty = 0; // انحفظ
    expect(w.fire().prevented).toBe(false);
  });
  it("الإزالة توقف التحذير", () => {
    const w = fakeWindow();
    const off = installCloseGuard(() => 2, w as unknown as Window);
    off();
    expect(w.fire().prevented).toBe(false);
  });
  it("العدّ: التبويبات المعدّلة فقط", () => {
    expect(unsavedCount([{ dirty: true }, { dirty: false }, { dirty: true }])).toBe(2);
    expect(unsavedCount([])).toBe(0);
  });
});
