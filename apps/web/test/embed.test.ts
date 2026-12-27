import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { describe, expect, it, vi } from "vitest";
import { ALLOWED_PARENT_ORIGINS, FRAME_ANCESTORS_CSP, frameAncestorsCsp, parseExtraParentOrigin } from "@seework/shared";
import { allowedParentOrigin, attentionMessage, parseCwdParam, postAttention } from "../src/embed";

/** تشغيل Vite الحقيقي وأول طلب ممكن يطولون كثير لما الجهاز مشغول بباقي الاختبارات؛ المهلة سخية والنتيجة ما تتأثر */
const LIVE_TIMEOUT_MS = 90_000;

async function liveFrameAncestors() {
  const server = await createServer({
    configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)),
    // بدون مراقبة ملفات ولا HMR: أخف وأسرع تحت ضغط تشغيل كل الاختبارات مع بعض (وما نحتاجها لقراءة ترويسة)
    server: { port: 0, strictPort: false, watch: null, hmr: false, ws: false },
    logLevel: "silent",
    // This tests the HTTP response, without starting a dependency optimizer or sharing its cache.
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    await server.listen();
    const address = server.httpServer?.address();
    if (!address || typeof address !== "object") throw new Error("Vite did not open a local HTTP port.");
    const res = await fetch(`http://127.0.0.1:${address.port}/`, { headers: { Connection: "close" } });
    await res.arrayBuffer();
    return res.headers.get("content-security-policy");
  } finally {
    await server.close();
  }
}

describe("ترويسة frame-ancestors", () => {
  it("مبنية من الثابت الواحد للأصول المسموحة", () => {
    expect(FRAME_ANCESTORS_CSP).toBe("frame-ancestors 'self' http://tauri.localhost https://tauri.localhost");
    for (const o of ALLOWED_PARENT_ORIGINS) expect(FRAME_ANCESTORS_CSP).toContain(o);
  });

  it("خادم Vite الفعلي يرسلها على الصفحة الرئيسية", async () => {
    expect(await liveFrameAncestors()).toBe(FRAME_ANCESTORS_CSP);
  }, LIVE_TIMEOUT_MS);
});

describe("أصل الأب الإضافي للتطوير", () => {
  it("يقبل http://127.0.0.1:<منفذ> وhttp://localhost:<منفذ> بالضبط", () => {
    expect(parseExtraParentOrigin("http://127.0.0.1:1420")).toBe("http://127.0.0.1:1420");
    expect(parseExtraParentOrigin("http://localhost:3000")).toBe("http://localhost:3000");
    expect(frameAncestorsCsp("http://127.0.0.1:1420")).toBe("frame-ancestors 'self' http://tauri.localhost https://tauri.localhost http://127.0.0.1:1420");
  });
  it("يتجاهل أي قيمة ثانية ولا يتغيّر شيء", () => {
    for (const v of ["", "*", "https://127.0.0.1:1420", "http://127.0.0.1", "http://127.0.0.1:1420/", "http://127.0.0.1:1420/x", "http://evil.example:1420", "http://127.0.0.1:99999", "http://127.0.0.1:0", "http://localhost.evil.com:80", "http://user@127.0.0.1:1420", "http://127.0.0.1:1420 https://evil.example"]) {
      expect(parseExtraParentOrigin(v)).toBeNull();
      expect(frameAncestorsCsp(v)).toBe(FRAME_ANCESTORS_CSP);
    }
    expect(frameAncestorsCsp(undefined)).toBe(FRAME_ANCESTORS_CSP);
  });
  it("الواجهة ترسل للأب الإضافي فقط لو مُعيّن", () => {
    const origin = "http://127.0.0.1:1420";
    const on = fakeWin({ embedded: true, ancestor: origin });
    expect(postAttention(1, false, on.win, origin)).toBe(true);
    expect(on.postMessage).toHaveBeenCalledWith({ type: "seework:attention", pending: 1, working: false }, origin);
    const off = fakeWin({ embedded: true, ancestor: origin });
    expect(postAttention(1, false, off.win, null)).toBe(false);
    expect(off.postMessage).not.toHaveBeenCalled();
  });
  it("خادم Vite يضيف الأصل للترويسة لما يكون المتغير مضبوطاً", async () => {
    vi.stubEnv("SEEWORK_EXTRA_PARENT_ORIGIN", "http://127.0.0.1:1420");
    try {
      expect(await liveFrameAncestors()).toBe(frameAncestorsCsp("http://127.0.0.1:1420"));
    } finally {
      vi.unstubAllEnvs();
    }
  }, LIVE_TIMEOUT_MS);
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
    expect(postMessage).toHaveBeenCalledWith({ type: "seework:attention", pending: 2, working: false }, "http://tauri.localhost");
    expect(Object.keys(attentionMessage(0, true)).sort()).toEqual(["pending", "type", "working"]);
  });
  it("يرجع للـ referrer لو ancestorOrigins غير متاحة", () => {
    const { win } = fakeWin({ embedded: true, referrer: "https://tauri.localhost/index.html" });
    expect(allowedParentOrigin(win)).toBe("https://tauri.localhost");
  });
});
