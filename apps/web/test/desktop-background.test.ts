import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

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
function fake(opts: { packaged?: boolean; platform?: string; locale?: string } = {}) {
  const calls = { quit: 0, shown: 0, login: [] as unknown[], balloons: [] as unknown[], menus: [] as Item[][] };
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
    setLoginItemSettings: (s: unknown) => calls.login.push(s),
    quit: () => calls.quit++,
  };
  const ctl = bg.createBackground({
    app, Tray, Menu: { buildFromTemplate: (t: Item[]) => t }, settingsFile: file, iconPath: "icon.ico",
    showWindow: () => calls.shown++, platform: opts.platform ?? "win32", execPath: "C:\\SeeWork\\SeeWork.exe",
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
