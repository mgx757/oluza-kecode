import { createServer } from "vite";
import { afterAll, describe, expect, it, vi } from "vitest";
import { ALLOWED_PARENT_ORIGINS, FRAME_ANCESTORS_CSP } from "@kecode/shared";
import { allowedParentOrigin, attentionMessage, parseCwdParam, postAttention } from "../src/embed";

describe("ترويسة frame-ancestors", () => {
  it("مبنية من الثابت الواحد للأصول المسموحة", () => {
    expect(FRAME_ANCESTORS_CSP).toBe("frame-ancestors 'self' http://tauri.localhost https://tauri.localhost");
    for (const o of ALLOWED_PARENT_ORIGINS) expect(FRAME_ANCESTORS_CSP).toContain(o);
  });

  let server: Awaited<ReturnType<typeof createServer>> | undefined;
  afterAll(() => server?.close());
  it("خادم Vite الفعلي يرسلها على الصفحة الرئيسية", async () => {
    server = await createServer({ configFile: new URL("../vite.config.ts", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"), server: { port: 0, strictPort: false } });
    await server.listen();
    const addr = server.httpServer?.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const res = await fetch(`http://127.0.0.1:${port}/`);
    expect(res.headers.get("content-security-policy")).toBe(FRAME_ANCESTORS_CSP);
  });
});

describe("parseCwdParam", () => {
  it("يقبل المسارات المطلقة فقط", () => {
    expect(parseCwdParam("?cwd=D%3A%5Cmyprojects")).toBe("D:\\myprojects");
    expect(parseCwdParam("?cwd=C%3A%2Fwork")).toBe("C:/work");
    expect(parseCwdParam("?cwd=%2Fhome%2Fa")).toBe("/home/a");
    expect(parseCwdParam("?cwd=%5C%5Cserver%5Cshare")).toBe("\\\\server\\share");
  });
  it("يتجاهل النسبي والفارغ والغريب", () => {
    for (const q of ["", "?cwd=", "?cwd=proj", "?cwd=..%2Fx", "?cwd=D%3A", "?cwd=file%3A%2F%2F%2Fx", "?cwd=D%3A%5Ca%00b"]) expect(parseCwdParam(q)).toBeNull();
  });
});

const fakeWin = (opts: { embedded: boolean; ancestor?: string; referrer?: string }) => {
  const postMessage = vi.fn();
  const win = { location: { ancestorOrigins: opts.ancestor ? [opts.ancestor] : [] }, document: { referrer: opts.referrer ?? "" }, parent: { postMessage } } as unknown as Window;
  if (!opts.embedded) (win as unknown as { parent: unknown }).parent = win;
  return { win, postMessage };
};

describe("رسائل الانتباه للأب", () => {
  it("لا ترسل لو غير مضمّنين", () => {
    const { win, postMessage } = fakeWin({ embedded: false, ancestor: "https://tauri.localhost" });
    expect(postAttention(1, true, win)).toBe(false);
    expect(postMessage).not.toHaveBeenCalled();
  });
  it("لا ترسل لأب خارج القائمة", () => {
    const { win, postMessage } = fakeWin({ embedded: true, ancestor: "https://evil.example" });
    expect(postAttention(1, true, win)).toBe(false);
    expect(postMessage).not.toHaveBeenCalled();
  });
  it("ترسل بالأصل المحدد بالضبط وبالشكل المتفق عليه فقط", () => {
    const { win, postMessage } = fakeWin({ embedded: true, ancestor: "http://tauri.localhost" });
    expect(postAttention(2, false, win)).toBe(true);
    expect(postMessage).toHaveBeenCalledWith({ type: "kecode:attention", pending: 2, working: false }, "http://tauri.localhost");
    expect(Object.keys(attentionMessage(0, true)).sort()).toEqual(["pending", "type", "working"]);
  });
  it("يرجع للـ referrer لو ancestorOrigins غير متاحة", () => {
    const { win } = fakeWin({ embedded: true, referrer: "https://tauri.localhost/index.html" });
    expect(allowedParentOrigin(win)).toBe("https://tauri.localhost");
  });
});
