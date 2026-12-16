import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const perms = require("../../desktop/permissions.cjs") as {
  allowRequest: (permission: string, details: Record<string, unknown>) => boolean;
  allowCheck: (permission: string, origin: string, details: Record<string, unknown>) => boolean;
  installPermissionHandlers: (session: unknown) => void;
};
const prepareModule = require("../../desktop/prepare.cjs") as {
  desktopFilesIn: (dir: string) => string[];
  assertLocalRequires: (dir: string, files: string[]) => void;
};
const desktopDir = fileURLToPath(new URL("../../desktop/", import.meta.url));
const APP = "kecode://app/";
const request = (permission: string, extra: Record<string, unknown> = {}) => perms.allowRequest(permission, { requestingUrl: APP, isMainFrame: true, ...extra });
const check = (permission: string, extra: Record<string, unknown> = {}, origin = APP) => perms.allowCheck(permission, origin, { isMainFrame: true, ...extra });

describe("أذونات نافذة سطح المكتب", () => {
  it("الإشعارات والكتابة للحافظة والمايك (صوت بس) لأصلنا", () => {
    expect(request("notifications")).toBe(true);
    expect(request("clipboard-sanitized-write")).toBe(true);
    expect(request("media", { mediaTypes: ["audio"] })).toBe(true);
    expect(check("notifications")).toBe(true);
    expect(check("clipboard-sanitized-write")).toBe(true);
    expect(check("media", { mediaType: "audio" })).toBe(true);
  });

  it("الكاميرا وأي طلب فيه فيديو، وكل إذن ثاني: مرفوض", () => {
    for (const mediaTypes of [["video"], ["audio", "video"], [], undefined]) expect(request("media", { mediaTypes })).toBe(false);
    for (const mediaType of ["video", "unknown", undefined]) expect(check("media", { mediaType })).toBe(false);
    for (const permission of ["geolocation", "clipboard-read", "display-capture", "midi", "midiSysex", "pointerLock", "fullscreen", "openExternal", "hid", "serial", "usb", "fileSystem", "unknown"]) {
      expect(request(permission), permission).toBe(false);
      expect(check(permission), permission).toBe(false);
    }
  });

  it("أصل ثاني أو إطار فرعي: مرفوض حتى للمسموح", () => {
    for (const url of ["https://evil.example/", "kecode://other/", "http://127.0.0.1:5317/", "file:///C:/x.html", ""]) {
      expect(perms.allowRequest("notifications", { requestingUrl: url, isMainFrame: true }), url).toBe(false);
      expect(check("notifications", {}, url), url).toBe(false);
    }
    expect(request("notifications", { isMainFrame: false })).toBe(false);
    expect(check("notifications", { isMainFrame: false })).toBe(false);
  });

  it("المعالجين يتركّبون على الجلسة، والملف داخل نسخة التغليف", () => {
    const set: Record<string, (...args: unknown[]) => unknown> = {};
    perms.installPermissionHandlers({ setPermissionRequestHandler: (fn: never) => (set.request = fn), setPermissionCheckHandler: (fn: never) => (set.check = fn) });
    let answer: boolean | undefined;
    set.request(null, "geolocation", (ok: boolean) => (answer = ok), { requestingUrl: APP, isMainFrame: true });
    expect(answer).toBe(false);
    expect(set.check(null, "notifications", APP, { isMainFrame: true })).toBe(true);
    expect(prepareModule.desktopFilesIn(desktopDir)).toContain("permissions.cjs");
    const main = readFileSync(new URL("../../desktop/main.cjs", import.meta.url), "utf8");
    expect(main).toContain("installPermissionHandlers(session.defaultSession)");
  });
});

describe("بناء سطح المكتب", () => {
  it("واجهة الويب تنبني من داخل apps/web (مسارات Tailwind نسبية لمجلد التشغيل)", () => {
    const prepare = readFileSync(new URL("../../desktop/prepare.cjs", import.meta.url), "utf8");
    expect(prepare).toContain('["node_modules/vite/bin/vite.js", "build"], path.join(root, "apps", "web")');
  });

  it("كل .cjs في apps/desktop ينتقل (عدا prepare)، ونفس القائمة لـ electron-builder", () => {
    const files = prepareModule.desktopFilesIn(desktopDir);
    expect(files).toEqual(expect.arrayContaining(["main.cjs", "permissions.cjs", "preload.cjs", "release-url.cjs"]));
    expect(files).not.toContain("prepare.cjs");
    const prepare = readFileSync(path.join(desktopDir, "prepare.cjs"), "utf8");
    expect(prepare).toContain("for (const file of desktopFiles) fs.copyFileSync(path.join(__dirname, file), path.join(stage, file))");
    expect(prepare).toContain('files: [...desktopFiles, "icon.ico"');
    expect(prepare).not.toMatch(/\["main\.cjs"/);
  });

  it("require لملف ناقص يفشّل التجهيز، وملفات المشروع الحالية سليمة", () => {
    expect(() => prepareModule.assertLocalRequires(desktopDir, prepareModule.desktopFilesIn(desktopDir))).not.toThrow();
    const dir = mkdtempSync(path.join(os.tmpdir(), "kecode-prepare-"));
    try {
      writeFileSync(path.join(dir, "main.cjs"), 'require("electron"); require("./a.cjs"); require("./b");');
      writeFileSync(path.join(dir, "a.cjs"), "");
      expect(() => prepareModule.assertLocalRequires(dir, prepareModule.desktopFilesIn(dir))).toThrow("main.cjs requires ./b");
      writeFileSync(path.join(dir, "b.cjs"), "");
      expect(prepareModule.desktopFilesIn(dir)).toEqual(["a.cjs", "b.cjs", "main.cjs"]);
      expect(() => prepareModule.assertLocalRequires(dir, prepareModule.desktopFilesIn(dir))).not.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
