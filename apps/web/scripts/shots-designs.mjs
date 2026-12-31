#!/usr/bin/env node
/**
 * لقطات مرجعية لتصاميم الكمبيوتر الثلاثة (ARTK1 وARTK2 وARTK3) بالوضعين الفاتح والداكن، 1440×900، عربي.
 * الهدف: أي تعديل على شكل أي تصميم ينكشف هنا قبل ما يوصل، فإصلاح تصميم ما يخرّب الثاني بدون ما ندري.
 *
 * المشاهد لكل تصميم: البداية (بدون محادثة مفتوحة)، والمحادثة، وبطاقة الموافقة، والبحث السريع،
 * والصفحات (كل المحادثات، المشاريع، المهام، المكونات الإضافية، الإعدادات) من البحث السريع لأنه موجود في الثلاثة.
 *
 *   pnpm --filter @seework/web test:shots:designs                    → apps/web/screenshots/designs/
 *   pnpm --filter @seework/web test:shots:designs --update-baseline  → يحفظها مرجعاً في screenshots/baseline-designs/
 *   SHOTS_DESIGNS=artk2,artk3 …                                     → تصاميم محددة بس
 *   SHOTS_SIZE=768x1024 …                                          → مقاس ثاني، بمجلد ومرجع خاص (designs-768x1024/)
 *
 * لو فيه مرجع يقارن كل لقطة به بكسل ببكسل ويفشل لو تغيّرت أو نقصت. نفس الخادم الوهمي وبيانات shots.mjs
 * (WebSocket مزيّف داخل المتصفح، بدون خادم SeeWork ولا محرّك)، ونفس Chrome أو Edge المثبّت. منفصل عن pnpm test عمداً.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { changesFor, events, SESSION_ID, seeworkEngines, seeworkSessions, sessions, tasksFor } from "./shots-fixture.mjs";

const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// SHOTS_SIZE=768x1024 مثلاً: مقاس ثاني (الآيباد)، بمجلد ومرجع خاص فيه. الافتراضي 1440×900
const [W, H] = (process.env.SHOTS_SIZE ?? "1440x900").split("x").map(Number);
const sizeTag = process.env.SHOTS_SIZE ? `-${W}x${H}` : "";
const outDir = path.join(webDir, "screenshots", `designs${sizeTag}`);
const baselineDir = path.join(webDir, "screenshots", `baseline-designs${sizeTag}`);
const updateBaseline = process.argv.includes("--update-baseline");

/** نفس المعرّفات في src/seework/design.ts */
const ALL_DESIGNS = ["artk1", "artk2", "artk3"];
const DESIGNS = process.env.SHOTS_DESIGNS ? ALL_DESIGNS.filter((d) => process.env.SHOTS_DESIGNS.split(",").includes(d)) : ALL_DESIGNS;
const THEMES = ["light", "dark"];
/** [اسم اللقطة، عنوان الصفحة في البحث السريع] */
const PAGES = [["chats", "كل المحادثات"], ["projects", "المشاريع"], ["tasks", "المهام"], ["toolkit", "المكونات الإضافية"], ["settings", "الإعدادات"]];

let chromium;
try {
  ({ chromium } = await import("playwright-core"));
} catch {
  console.log("test:shots:designs: تخطّي — playwright-core غير مثبّت (pnpm install).");
  process.exit(0);
}

let browser;
for (const channel of ["chrome", "msedge"]) {
  try {
    browser = await chromium.launch({ channel });
    console.log(`test:shots:designs: المتصفح ${channel}`);
    break;
  } catch {
    /* نجرب اللي بعده */
  }
}
if (!browser) {
  console.log("test:shots:designs: تخطّي — ما لقيت Google Chrome ولا Microsoft Edge على الجهاز. ثبّت Chrome وأعد التشغيل.");
  process.exit(0);
}

// خادم Vite على منفذ جانبي غير منفذ shots.mjs (5398) وpnpm dev (5317)
process.env.SEEWORK_WEB_PORT ??= "5399";
const { createServer } = await import("vite");
const server = await createServer({ root: webDir, configFile: path.join(webDir, "vite.config.ts"), logLevel: "error" });
await server.listen();
const base = `http://127.0.0.1:${process.env.SEEWORK_WEB_PORT}`;

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
if (updateBaseline) {
  rmSync(baselineDir, { recursive: true, force: true });
  mkdirSync(baselineDir, { recursive: true });
}

/** يقارن صورتين داخل المتصفح (canvas) بدل مكتبة صور: يرجّع عدد البكسلات المختلفة، أو -1 لو المقاس مختلف */
async function diffPixels(page, a, b) {
  const toUrl = (file) => `data:image/png;base64,${readFileSync(file).toString("base64")}`;
  return page.evaluate(async ([ua, ub]) => {
    const load = (src) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
    const [ia, ib] = await Promise.all([load(ua), load(ub)]);
    if (ia.width !== ib.width || ia.height !== ib.height) return -1;
    const px = (img) => { const c = new OffscreenCanvas(img.width, img.height); const g = c.getContext("2d"); g.drawImage(img, 0, 0); return g.getImageData(0, 0, img.width, img.height).data; };
    const da = px(ia), db = px(ib);
    let n = 0;
    for (let i = 0; i < da.length; i += 4) if (Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2]) > 24) n++;
    return n;
  }, [toUrl(a), toUrl(b)]);
}

/** نفس الخادم الوهمي في shots.mjs */
function mockServer(ws) {
  const all = [...sessions, ...seeworkSessions];
  for (const session of all) ws.send(JSON.stringify({ type: "session", session }));
  ws.send(JSON.stringify({ type: "sync", sessionIds: all.map((s) => s.id), epoch: "shots", username: "seework" }));
  ws.send(JSON.stringify(seeworkEngines));
  ws.onMessage((raw) => {
    const m = JSON.parse(String(raw));
    if (m.type === "load-history") {
      const list = m.sessionId === SESSION_ID ? events : [];
      ws.send(JSON.stringify({ type: "history", sessionId: m.sessionId, events: list, lastSeq: list.length }));
    }
    if (m.type === "get-tasks") ws.send(JSON.stringify(tasksFor(m.sessionId)));
    if (m.type === "get-changes") ws.send(JSON.stringify(changesFor(m.sessionId)));
  });
}

/** الخطوط تخلص وأزرار القرار تتسلّح (armDelay 500ms) قبل اللقطة */
async function settle(page, ms = 800) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(ms);
}

/** صفحة من البحث السريع (Ctrl+K)، بفلتر «الصفحات» حتى ما تطلع محادثة بنفس الاسم */
async function openPage(page, title) {
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "بحث سريع" });
  await dialog.waitFor({ timeout: 5000 });
  await dialog.getByRole("button", { name: "الصفحات", exact: true }).click();
  const input = dialog.getByRole("textbox");
  await input.fill(title);
  await input.press("Enter");
  await dialog.waitFor({ state: "hidden", timeout: 5000 });
}

const shots = [];
let failures = 0;
const fail = (msg) => {
  failures++;
  console.log(`✗ ${msg}`);
};

try {
  for (const design of DESIGNS) for (const theme of THEMES) {
    const ctx = await browser.newContext({ viewport: { width: W, height: H }, locale: "ar", serviceWorkers: "block", reducedMotion: "reduce" });
    await ctx.addInitScript(([d, t]) => {
      // أول تحميل بس: بعده تتغيّر الجلسة المفتوحة من الصفحة نفسها
      if (sessionStorage.getItem("shots.init")) return;
      sessionStorage.setItem("shots.init", "1");
      localStorage.setItem("seework.design", d);
      localStorage.setItem("seework.theme", t);
      localStorage.setItem("seework.lang", "ar");
      localStorage.removeItem("seework.activeSession");
    }, [design, theme]);
    const page = await ctx.newPage();
    page.on("pageerror", (err) => fail(`${design}-${theme}: خطأ في الصفحة: ${err.message}`));
    await page.route("**/__seework/token", (r) => r.fulfill({ json: { token: "shots" } }));
    await page.routeWebSocket(/:4317\b/, mockServer);
    const file = (scene) => path.join(outDir, `${design}-${theme}-${scene}.png`);
    const shoot = async (scene) => {
      await page.screenshot({ path: file(scene) });
      shots.push(file(scene));
    };
    const scene = async (name, run) => {
      try {
        await run();
        await shoot(name);
      } catch (err) {
        fail(`${design}-${theme}-${name}: ${String(err?.message ?? err).split("\n")[0]}`);
      }
    };

    await page.goto(base + "/");
    const applied = await page.evaluate(() => document.documentElement.dataset.design);
    if (applied !== design) fail(`${design}-${theme}: التصميم المطبّق ${applied}`);

    // البداية: بدون محادثة مفتوحة (بطاقات المحرّكات)
    await scene("home", async () => {
      await page.getByRole("button", { name: "إعادة الفحص" }).first().waitFor({ timeout: 20000 });
      await settle(page);
    });

    // المحادثة وبطاقة الموافقة
    await page.evaluate((sid) => localStorage.setItem("seework.activeSession", sid), SESSION_ID);
    await page.reload();
    await scene("chat", async () => {
      await page.waitForSelector("[data-artk1-approval]", { timeout: 20000 });
      await settle(page);
    });
    await scene("approval", async () => {
      await page.locator("#card-r1").evaluate((el) => el.scrollIntoView({ block: "center" }));
      await settle(page, 150);
    });

    await scene("search", async () => {
      await page.keyboard.press("Control+k");
      await page.getByRole("dialog", { name: "بحث سريع" }).waitFor({ timeout: 5000 });
      await settle(page, 200);
    });
    await page.keyboard.press("Escape");

    for (const [name, title] of PAGES) {
      await scene(`page-${name}`, async () => {
        await openPage(page, title);
        await settle(page, 300);
      });
    }
    await ctx.close();
  }

  // مقارنة بالمرجع (أو حفظه)
  const page = await browser.newPage();
  let same = 0;
  for (const shot of shots) {
    const ref = path.join(baselineDir, path.basename(shot));
    if (updateBaseline) copyFileSync(shot, ref);
    else if (existsSync(ref)) {
      const n = await diffPixels(page, ref, shot);
      if (n !== 0) fail(`تغيّرت عن المرجع: ${path.basename(shot)} (${n < 0 ? "مقاس مختلف" : `${n} بكسل`})`);
      else same++;
    } else console.log(`• جديدة (ما لها مرجع): ${path.basename(shot)}`);
  }
  if (!updateBaseline && existsSync(baselineDir)) console.log(`✓ ${same} من ${shots.length} مطابقة للمرجع بكسل ببكسل`);
  if (!updateBaseline && existsSync(baselineDir)) {
    const made = new Set(shots.map((s) => path.basename(s)));
    for (const ref of readdirSync(baselineDir)) {
      const ofRun = DESIGNS.some((d) => ref.startsWith(`${d}-`));
      if (ref.endsWith(".png") && ofRun && !made.has(ref)) fail(`في المرجع وما انصوّرت: ${ref}`);
    }
  }
} finally {
  await browser.close();
  await server.close();
}

console.log(`test:shots:designs: ${shots.length} لقطة في ${outDir}`);
if (updateBaseline) console.log(`test:shots:designs: انحفظ المرجع في ${baselineDir}`);
else if (!existsSync(baselineDir)) console.log("test:shots:designs: ما فيه مرجع؛ شغّل --update-baseline على نسخة قبل التعديل.");
if (failures) {
  console.log(`test:shots:designs: ${failures} فحص فشل.`);
  process.exit(1);
}
