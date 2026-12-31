import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StartupOptions, StartupSection, type BackgroundState } from "../src/StartupSection";

type Item = { id?: string; type?: string; label?: string; checked?: boolean; enabled?: boolean; click?: (item: { checked?: boolean }) => void };
type Settings = { keepRunning: boolean; openAtLogin: boolean; trayHintShown: boolean };
const require = createRequire(import.meta.url);
const bg = require("../../desktop/background.cjs") as {
  HIDDEN_ARG: string;
  readSettings: (file: string) => Settings;
  startedHidden: (argv: string[]) => boolean;
  createBackground: (deps: Record<string, unknown>) => {
    start(): void;
    markQuitting(): void;
    handleClose(event: { preventDefault(): void }, win: { hide(): void }): boolean;
    keepsRunning(): boolean;
    settings(): Settings;
    menuTemplate(): Item[];
    state(): BackgroundState;
    change(name: string, value: unknown): BackgroundState;
  };
};

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "seework-desktop-bg-"));
  file = path.join(dir, "desktop-settings.json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Electron وهمي: يسجّل الأيقونة والقائمة وتسجيل بدء التشغيل والخروج */
function fake(opts: { packaged?: boolean; platform?: string; locale?: string; store?: boolean; windowsOff?: boolean } = {}) {
  const calls = { changes: [] as BackgroundState[], quit: 0, shown: 0, login: [] as unknown[], balloons: [] as unknown[], menus: [] as Item[][] };
  let clickHandler: (() => void) | undefined;
  class Tray {
    constructor(public icon: string) {}
    setToolTip(tip: string) { (calls as Record<string, unknown>).tooltip = tip; }
    on(event: string, cb: () => void) { if (event === "click") clickHandler = cb; }
    setContextMenu(menu: Item[]) { calls.menus.push(menu); }
    displayBalloon(b: unknown) { calls.balloons.push(b); }
  }
  const app = {
    isPackaged: opts.packaged ?? true,
    getLocale: () => opts.locale ?? "ar",
    setLoginItemSettings: (s: { enabled?: boolean }) => { calls.login.push(s); if (s.enabled !== false) opts.windowsOff = false; },
    getLoginItemSettings: () => ({ launchItems: [{ enabled: !opts.windowsOff }] }),
    quit: () => calls.quit++,
  };
  const ctl = bg.createBackground({
    app, Tray, Menu: { buildFromTemplate: (t: Item[]) => t }, settingsFile: file, iconPath: "icon.ico",
    showWindow: () => calls.shown++, platform: opts.platform ?? "win32", execPath: "C:\\SeeWork\\SeeWork.exe",
    fromStore: opts.store, onChange: (s: BackgroundState) => calls.changes.push(s),
  });
  const item = (id: string) => calls.menus.at(-1)!.find((i) => i.id === id)!;
  return { ctl, calls, item, clickTray: () => clickHandler?.() };
}
const closeEvent = () => { const e = { prevented: false, preventDefault() { e.prevented = true; } }; return e; };

describe("SeeWork بالخلفية (سطح المكتب)", () => {
  it("الافتراضي: إقفال النافذة يخفيها والخادم يكمل، وتنبيه أول مرة بس", () => {
    const { ctl, calls } = fake();
    ctl.start();
    let hidden = 0;
    const win = { hide: () => hidden++ };
    const e = closeEvent();
    expect(ctl.handleClose(e, win)).toBe(true);
    expect(e.prevented).toBe(true);
    expect(hidden).toBe(1);
    expect(calls.balloons).toHaveLength(1);
    ctl.handleClose(closeEvent(), win);
    expect(calls.balloons).toHaveLength(1);
    expect(bg.readSettings(file).trayHintShown).toBe(true);
    expect(ctl.keepsRunning()).toBe(true);
  });

  it("الخروج (من القائمة أو before-quit) ما ينخفي، والإعداد مطفّي يقفل عادي", () => {
    const { ctl, calls, item } = fake();
    ctl.start();
    item("quit").click!({});
    expect(calls.quit).toBe(1);
    const e = closeEvent();
    expect(ctl.handleClose(e, { hide() {} })).toBe(false);
    expect(e.prevented).toBe(false);
    expect(ctl.keepsRunning()).toBe(false);

    const second = fake();
    second.ctl.start();
    second.item("keep-running").click!({ checked: false });
    expect(bg.readSettings(file).keepRunning).toBe(false);
    expect(second.ctl.handleClose(closeEvent(), { hide() {} })).toBe(false);
    expect(second.ctl.keepsRunning()).toBe(false);
  });

  it("يبدأ مع ويندوز: يسجّل exe النسخة المثبّتة مع --hidden، وإطفاؤه يشيل التسجيل", () => {
    const { ctl, calls, item } = fake();
    ctl.start();
    // عند البدء: يطابق التسجيل مع الإعداد (مطفّي افتراضياً)
    expect(calls.login.at(-1)).toEqual({ openAtLogin: false, path: "C:\\SeeWork\\SeeWork.exe", args: ["--hidden"] });
    item("start-at-login").click!({ checked: true });
    expect(calls.login.at(-1)).toEqual({ openAtLogin: true, path: "C:\\SeeWork\\SeeWork.exe", args: ["--hidden"] });
    expect(item("start-at-login").checked).toBe(true);
    expect(bg.readSettings(file).openAtLogin).toBe(true);
    item("start-at-login").click!({ checked: false });
    expect(calls.login.at(-1)).toMatchObject({ openAtLogin: false });
  });

  it("من الواجهة: نفس الخيارين، والقائمة والواجهة يتحدّثون مع بعض، واسم غريب ما يغيّر شي", () => {
    const { ctl, calls, item } = fake();
    ctl.start();
    expect(ctl.state()).toEqual({ keepRunning: true, openAtLogin: false, startAtLogin: "available", blocked: false });
    expect(ctl.change("openAtLogin", true)).toMatchObject({ openAtLogin: true });
    expect(item("start-at-login").checked).toBe(true);
    expect(calls.login.at(-1)).toMatchObject({ openAtLogin: true });
    item("keep-running").click!({ checked: false });
    expect(calls.changes.at(-1)).toMatchObject({ keepRunning: false, openAtLogin: true });
    const n = calls.changes.length;
    ctl.change("trayHintShown", true);
    expect([calls.changes.length, bg.readSettings(file).trayHintShown]).toEqual([n, false]);
  });

  it("وقّفه المستخدم من إدارة المهام: التشغيل الجاي ما يرجّعه، وتفعيله من SeeWork يرجّعه", () => {
    writeFileSync(file, JSON.stringify({ openAtLogin: true }));
    const { ctl, calls } = fake({ windowsOff: true });
    ctl.start();
    expect(calls.login).toEqual([{ openAtLogin: true, path: "C:\\SeeWork\\SeeWork.exe", args: ["--hidden"], enabled: false }]);
    expect(ctl.state()).toMatchObject({ openAtLogin: true, blocked: true });
    expect(ctl.change("openAtLogin", true)).toMatchObject({ blocked: false });
    expect(calls.login.at(-1)).not.toHaveProperty("enabled");
  });

  it("نسخة المتجر: من إعدادات ويندوز بس", () => {
    const { ctl, calls } = fake({ store: true });
    ctl.start();
    expect(ctl.state()).toMatchObject({ startAtLogin: "store", openAtLogin: false });
    expect(ctl.change("openAtLogin", true)).toMatchObject({ openAtLogin: false });
    expect(calls.login).toEqual([]);
  });

  it("قسم الإعدادات: كل حالة ونصها، وما يطلع برّا تطبيق ويندوز", () => {
    const html = (s: Partial<BackgroundState>) => renderToStaticMarkup(createElement(StartupOptions, { state: { keepRunning: true, openAtLogin: false, startAtLogin: "available", blocked: false, ...s }, onSet: () => {}, onOpenWindows: () => {} }));
    expect(html({})).toMatch(/يبدأ مع ويندوز[\s\S]*بدون نافذة[\s\S]*يبقى قيد التشغيل/);
    expect(html({})).not.toContain("افتح إعدادات ويندوز");
    expect(html({ openAtLogin: true, blocked: true })).toMatch(/ويندوز أوقفه[\s\S]*افتح إعدادات ويندوز/);
    expect(html({ startAtLogin: "store" })).toContain("افتح إعدادات ويندوز");
    expect(html({ startAtLogin: "unavailable" })).toMatch(/disabled=""[\s\S]*النسخة المثبّتة فقط/);
    expect(renderToStaticMarkup(createElement(StartupSection))).toBe("");
  });

  it("نسخة التطوير وغير ويندوز: الخيار معطّل وما يسجّل شي", () => {
    for (const opts of [{ packaged: false }, { platform: "darwin" }]) {
      const { ctl, calls, item } = fake(opts);
      ctl.start();
      expect(item("start-at-login").enabled).toBe(false);
      expect(calls.login).toEqual([]);
    }
  });

  it("الأيقونة تفتح النافذة، والنصوص حسب لغة النظام", () => {
    const ar = fake();
    ar.ctl.start();
    ar.clickTray();
    ar.item("open").click!({});
    expect(ar.calls.shown).toBe(2);
    expect(ar.item("quit").label).toBe("خروج من SeeWork");
    const en = fake({ locale: "en-US" });
    en.ctl.start();
    expect(en.item("quit").label).toBe("Quit SeeWork");
  });

  it("ملف الإعدادات تالف أو قيمه غلط: الافتراضي، و--hidden ينقرا من سطر الأوامر", () => {
    writeFileSync(file, "{تالف");
    expect(bg.readSettings(file)).toEqual({ keepRunning: true, openAtLogin: false, trayHintShown: false });
    writeFileSync(file, JSON.stringify({ keepRunning: "yes", openAtLogin: 1 }));
    expect(bg.readSettings(file)).toEqual({ keepRunning: true, openAtLogin: false, trayHintShown: false });
    expect(bg.startedHidden(["SeeWork.exe", bg.HIDDEN_ARG])).toBe(true);
    expect(bg.startedHidden(["SeeWork.exe"])).toBe(false);
    expect(JSON.parse(readFileSync(file, "utf8")).keepRunning).toBe("yes");
  });
});
