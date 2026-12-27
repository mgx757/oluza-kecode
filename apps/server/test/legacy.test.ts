import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { LEGACY_NAME, SESSION_BRANCH } from "@seework/shared";
import { describe, expect, it, vi } from "vitest";
import { KEYRING_SERVICE, LEGACY_KEYRING_SERVICE, systemKeyStore } from "../src/claudeAuth.js";
import { existingDataDir } from "../src/datadir.js";
import { addExcludes, readExcludes } from "../src/mergeGuard.js";

const tmp = () => mkdtempSync(path.join(os.tmpdir(), "seework-legacy-"));
const OLD = LEGACY_KEYRING_SERVICE;

/** مخزن كلمات مرور وهمي: كل خدمة لحالها، والمفقود يرمي مثل المكتبة الحقيقية */
function vault(init: Record<string, string>, failSet = false) {
  const m = new Map(Object.entries(init));
  class Entry {
    constructor(private s: string, private a: string) {}
    getPassword() { return m.get(`${this.s}/${this.a}`) ?? null; }
    setPassword(v: string) { if (failSet) throw new Error("locked"); m.set(`${this.s}/${this.a}`, v); }
    deletePassword() { if (!m.delete(`${this.s}/${this.a}`)) throw new Error("No matching entry found"); return true; }
  }
  return { m, load: () => ({ Entry }) };
}

describe("المفاتيح المحفوظة بالاسم السابق", () => {
  it("تنقرا وتنتقل مرة، والقديم ينحذف بعد ما ينحفظ الجديد", () => {
    const v = vault({ [`${OLD}/a`]: "value-1" });
    expect(systemKeyStore(v.load, "a").get()).toBe("value-1");
    expect(Object.fromEntries(v.m)).toEqual({ [`${KEYRING_SERVICE}/a`]: "value-1" });
  });

  it("لو الحفظ بالاسم الجديد فشل، القديم يبقى ونكمل به", () => {
    const v = vault({ [`${OLD}/a`]: "value-1" }, true);
    expect(systemKeyStore(v.load, "a").get()).toBe("value-1");
    expect(v.m.get(`${OLD}/a`)).toBe("value-1");
  });

  it("الحذف يحذف الاثنين، فما يرجع مفتاح محذوف", () => {
    const v = vault({ [`${OLD}/a`]: "x", [`${KEYRING_SERVICE}/a`]: "y" });
    const s = systemKeyStore(v.load, "a");
    s.delete();
    expect([v.m.size, s.get()]).toEqual([0, null]);
  });
});

describe("المجلدات والفروع بالاسم السابق", () => {
  it("مجلد البيانات القديم نكمل عليه، ولو فيه جديد فهو المعتمد", () => {
    const root = tmp();
    const now = path.join(root, "SeeWork", "data");
    expect(existingDataDir(now)).toBe(now);
    mkdirSync(path.join(root, OLD, "data"), { recursive: true });
    expect(existingDataDir(now)).toBe(path.join(root, OLD, "data"));
    mkdirSync(now, { recursive: true });
    expect(existingDataDir(now)).toBe(now);
  });

  it("فروع المحادثات القديمة مقبولة، وغيرها لا", () => {
    expect([`${LEGACY_NAME}/0a1b2c3d`, "seework/0a1b2c3d", "other/0a1b2c3d", `x${LEGACY_NAME}/0a1b2c3d`, `${LEGACY_NAME}/../main`].map((b) => SESSION_BRANCH.test(b))).toEqual([true, true, false, false, false]);
  });

  it("الملفات المستبعدة من دمج نسخة قديمة تبقى مستبعدة", async () => {
    const root = tmp();
    const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: root, encoding: "utf8" }).trim();
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "x");
    const wt = path.join(root, "wt");
    git("worktree", "add", "-q", wt, "-b", `${LEGACY_NAME}/0a1b2c3d`);
    const dir = execFileSync("git", ["rev-parse", "--absolute-git-dir"], { cwd: wt, encoding: "utf8" }).trim();
    writeFileSync(path.join(dir, `${LEGACY_NAME}-exclude`), JSON.stringify(["old.env"]));
    expect(await readExcludes(wt)).toEqual(["old.env"]);
    expect(await addExcludes(wt, ["new.env"])).toEqual(["old.env", "new.env"]);
    expect(JSON.parse(readFileSync(path.join(dir, "seework-exclude"), "utf8"))).toEqual(["old.env", "new.env"]);
  });
});

describe("تطبيق سطح المكتب", () => {
  const legacy = createRequire(import.meta.url)("../../desktop/legacy.cjs");
  const app = (root: string) => {
    let dir = path.join(root, "SeeWork");
    return { getPath: (n: string) => (n === "appData" ? root : dir), setPath: vi.fn((_n: string, p: string) => void (dir = p)), isPackaged: true, setLoginItemSettings: vi.fn() };
  };

  it("يكمل على المجلد القديم لو فيه بيانات وما فيه جديد", () => {
    const fresh = tmp();
    const a = app(fresh);
    legacy.useExistingData(a);
    expect(a.setPath).not.toHaveBeenCalled();
    mkdirSync(path.join(fresh, OLD, "data"), { recursive: true });
    legacy.useExistingData(a);
    expect(a.getPath("userData")).toBe(path.join(fresh, OLD));
    mkdirSync(path.join(fresh, "SeeWork", "data"), { recursive: true });
    const b = app(fresh);
    legacy.useExistingData(b);
    expect(b.setPath).not.toHaveBeenCalled();
  });

  it("مجلد محدد يدوياً ما يتحوّل للبيانات القديمة", () => {
    const root = tmp();
    mkdirSync(path.join(root, OLD, "data"), { recursive: true });
    const a = app(root);
    a.setPath("userData", path.join(tmp(), "SeeWork"));
    a.setPath.mockClear();
    legacy.useExistingData(a);
    expect(a.setPath).not.toHaveBeenCalled();
  });

  it("فشل نقل إعدادات الواجهة ما يوقف التشغيل، ويرجع يحاول المرة الجاية", async () => {
    const root = tmp();
    mkdirSync(path.join(root, OLD, "data"), { recursive: true });
    const a = app(root);
    legacy.useExistingData(a);
    const destroy = vi.fn();
    class BrowserWindow { webContents = {}; loadURL = () => Promise.reject(new Error("x")); destroy = destroy; }
    const log = { write: vi.fn() };
    const protocol = { handle: vi.fn(), unhandle: vi.fn(), isProtocolHandled: () => true };
    expect(await legacy.moveInterfaceSettings({ app: a, BrowserWindow, protocol, session: {}, scheme: "seework", log })).toBe(false);
    expect([destroy.mock.calls.length, protocol.unhandle.mock.calls.length, log.write.mock.calls.length, existsSync(path.join(root, OLD, "renamed.json"))]).toEqual([1, 2, 1, false]);
  });
});
