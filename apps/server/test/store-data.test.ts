import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { storeNpmDir, useStoreNpm } from "../src/storeTools.js";
import { terminalEnv } from "../src/terminal.js";

const root = path.resolve(import.meta.dirname, "../../..");
const { useStoreData } = createRequire(import.meta.url)(path.join(root, "apps/desktop/store.cjs")) as { useStoreData: (app: unknown) => void };

let dir: string;
beforeEach(() => { dir = mkdtempSync(path.join(os.tmpdir(), "seework-store-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const fakeApp = (userData: string) => {
  const paths: Record<string, string> = { home: dir, appData: path.join(dir, "AppData", "Roaming"), userData };
  return { paths, getPath: (n: string) => paths[n]!, setPath: vi.fn((n: string, v: string) => { paths[n] = v; }) };
};

describe("بيانات نسخة المتجر", () => {
  it("تنحفظ برّا AppData عشان ما تنحذف مع التطبيق", () => {
    const app = fakeApp(path.join(dir, "AppData", "Roaming", "SeeWork"));
    useStoreData(app);
    expect(app.paths.userData).toBe(path.join(dir, ".seework"));
    expect(existsSync(app.paths.userData!)).toBe(true);
  });

  it("مجلد محدد من سطر الأوامر يبقى زي ما هو", () => {
    const app = fakeApp(path.join(dir, "isolated"));
    useStoreData(app);
    expect(app.setPath).not.toHaveBeenCalled();
  });
});

describe("أدوات npm في نسخة المتجر", () => {
  const env = { APPDATA: "C:\\Users\\a\\AppData\\Roaming", LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local", SEEWORK_DATA_DIR: "C:\\Users\\a\\.seework\\data" };

  it("المكان الافتراضي داخل AppData يتبدّل، واللي اختاره المستخدم يبقى", () => {
    expect(storeNpmDir("C:\\Users\\a\\AppData\\Roaming\\npm\r\n", env)).toBe("C:\\Users\\a\\.seework\\npm");
    expect(storeNpmDir("c:\\users\\A\\appdata\\local\\npm", env)).toBe("C:\\Users\\a\\.seework\\npm");
    for (const p of ["D:\\tools\\npm", "C:\\Users\\a\\AppData\\RoamingX\\npm", "C:\\Program Files\\nodejs", "", "undefined"]) expect(storeNpmDir(p, env), p).toBeNull();
  });

  it("خارج المتجر ما يسأل npm ولا يغيّر شي، وفي المتجر ينتظر لين يلقى npm", async () => {
    const read = vi.fn(async () => "C:\\Users\\a\\AppData\\Roaming\\npm");
    const plain: NodeJS.ProcessEnv = { ...env, PATH: "C:\\x" };
    await useStoreNpm(plain, read);
    expect(read).not.toHaveBeenCalled();

    const store: NodeJS.ProcessEnv = { APPDATA: path.join(dir, "Roaming"), SEEWORK_DATA_DIR: path.join(dir, ".seework", "data"), SEEWORK_STORE: "1", PATH: "C:\\x" };
    await useStoreNpm(store, async () => "");
    expect(store.npm_config_prefix).toBeUndefined();
    await useStoreNpm(store, async () => path.join(dir, "Roaming", "npm"));
    const npm = path.join(dir, ".seework", "npm");
    expect(store.npm_config_prefix).toBe(npm);
    expect(store.PATH).toBe(`${npm};C:\\x`);
    expect(existsSync(npm)).toBe(true);
    expect(terminalEnv(store, [])).toMatchObject({ npm_config_prefix: npm });
    expect(terminalEnv({ NPM_CONFIG_PREFIX: "D:\\tools", npm_config_cache: "x" }, [])).toMatchObject({ NPM_CONFIG_PREFIX: "D:\\tools" });
    expect(terminalEnv({ npm_config_cache: "x" }, [])).not.toHaveProperty("npm_config_cache");
  });
});
