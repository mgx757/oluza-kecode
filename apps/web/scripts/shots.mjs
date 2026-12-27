#!/usr/bin/env node
/**
 * لقطات شاشة للواجهة بخادم وهمي (WebSocket مزيّف داخل المتصفح، بدون خادم SeeWork ولا محرّك):
 * 390×844 و768×1024 و1440×900، عربي، فاتح وداكن، بواجهة SeeWork (الجوال: هيكل SeeWork للجوال):
 * المحادثة، بطاقة الموافقة، الـ diff، والدرج وقائمة من مربع الكتابة كورقة من تحت (الجوال)،
 * وبطاقات SeeWork (السؤال، والخطة، والتفويض) بلقطة لكل بطاقة (card-*.png).
 *
 *   pnpm --filter @seework/web test:shots                    → apps/web/screenshots/
 *   pnpm --filter @seework/web test:shots --update-baseline  → يحفظ لقطات 1440 كمرجع
 *
 * لو فيه مرجع (screenshots/baseline-1440) يقارن لقطات 1440 به بكسل ببكسل ويفشل لو تغيّرت.
 * يستخدم Chrome المثبّت على الجهاز (playwright-core بدون تنزيل متصفح)؛ لو ما فيه Chrome يتخطى برسالة.
 * منفصل عن pnpm test عمداً.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cardEvents, cardSessions, CARDS_SESSION_ID, changesFor, events, PLAN_SESSION_ID, SESSION_ID, seeworkEngines, seeworkSessions, sessions, tasksFor } from "./shots-fixture.mjs";

const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// SHOTS_DESIGN=artk1: نفس اللقطات بتصميم ARTK1 في screenshots/artk1 (بدون مقارنة بالمرجع)
const DESIGN = process.env.SHOTS_DESIGN === "artk1" ? "artk1" : "seework";
const outDir = DESIGN === "artk1" ? path.join(webDir, "screenshots", "artk1") : path.join(webDir, "screenshots");
const baselineDir = path.join(outDir, "baseline-1440");
const updateBaseline = process.argv.includes("--update-baseline");

let chromium;
try {
  ({ chromium } = await import("playwright-core"));
} catch {
  console.log("test:shots: تخطّي — playwright-core غير مثبّت (pnpm install).");
  process.exit(0);
}

let browser;
for (const channel of ["chrome", "msedge"]) {
  try {
    browser = await chromium.launch({ channel });
    console.log(`test:shots: المتصفح ${channel}`);
    break;
  } catch {
    /* نجرب اللي بعده */
  }
}
if (browser && DESIGN === "artk1") {
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...args) => {
    const ctx = await newContext(...args);
    await ctx.addInitScript(() => localStorage.setItem("seework.design", "artk1"));
    return ctx;
  };
}
if (!browser) {
  console.log("test:shots: تخطّي — ما لقيت Google Chrome ولا Microsoft Edge على الجهاز. ثبّت Chrome وأعد التشغيل.");
  process.exit(0);
}

// خادم Vite للتطوير على منفذ جانبي (ما يتعارض مع pnpm dev على 5317)
process.env.SEEWORK_WEB_PORT ??= "5398";
const { createServer } = await import("vite");
const server = await createServer({ root: webDir, configFile: path.join(webDir, "vite.config.ts"), logLevel: "error" });
await server.listen();
const base = `http://127.0.0.1:${process.env.SEEWORK_WEB_PORT}`;

const ALL_SIZES = [
  { w: 390, h: 844, name: "mobile" },
  { w: 768, h: 1024, name: "tablet" },
  { w: 1440, h: 900, name: "desktop" },
];
// SHOTS_SIZES=1440 مثلاً: مقاسات محددة بس (لصنع المرجع من نسخة قديمة)
const SIZES = process.env.SHOTS_SIZES ? ALL_SIZES.filter((s) => process.env.SHOTS_SIZES.split(",").includes(String(s.w))) : ALL_SIZES;
const THEMES = ["light", "dark"];

mkdirSync(outDir, { recursive: true });
for (const f of readdirSync(outDir)) if (f.endsWith(".png")) rmSync(path.join(outDir, f));
if (updateBaseline) {
  rmSync(baselineDir, { recursive: true, force: true });
  mkdirSync(baselineDir, { recursive: true });
}

/** يقارن صورتين داخل المتصفح (canvas) بدل مكتبة صور: يرجّع عدد البكسلات المختلفة */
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

/**
 * اللوحة ظاهرة فعلاً: موجودة، visibility وopacity، أغلبها داخل الـ viewport، ونقطة في وسطها تضرب عنصر منها (مو الخلفية المعتمة فوقها).
 * يرجّع سبب الفشل أو null
 */
async function panelProblem(page, selector) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return "غير موجودة";
    const cs = getComputedStyle(el);
    if (cs.visibility !== "visible" || cs.display === "none" || Number(cs.opacity) < 0.5) return `مخفية (visibility=${cs.visibility} display=${cs.display} opacity=${cs.opacity})`;
    const r = el.getBoundingClientRect();
    const vw = innerWidth, vh = innerHeight;
    const w = Math.min(r.right, vw) - Math.max(r.left, 0), h = Math.min(r.bottom, vh) - Math.max(r.top, 0);
    if (w <= 0 || h <= 0 || r.width * r.height === 0) return `برا الـ viewport (${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}×${Math.round(r.height)})`;
    const inside = (w * h) / (r.width * r.height);
    if (inside < 0.9) return `${Math.round(inside * 100)}% بس داخل الـ viewport`;
    const x = Math.max(r.left, 0) + w / 2, y = Math.max(r.top, 0) + h / 2;
    const hit = document.elementFromPoint(x, y);
    if (!hit || !el.contains(hit)) return `مغطاة عند وسطها بـ ${hit ? hit.tagName.toLowerCase() + (hit.className ? "." + String(hit.className).split(" ").join(".") : "") : "لا شي"}`;
    return null;
  }, selector);
}

const shots = [];
let failures = 0;
async function expectPanel(page, selector, what, shot) {
  const problem = await panelProblem(page, selector);
  if (problem) {
    failures++;
    console.log(`✗ ${what} مو ظاهرة: ${path.basename(shot)} — ${problem}`);
  } else console.log(`✓ ${what} ظاهرة: ${path.basename(shot)}`);
}
try {
  for (const theme of THEMES) for (const size of SIZES) {
    const mobile = size.w <= 760;
    const ctx = await browser.newContext({ viewport: { width: size.w, height: size.h }, deviceScaleFactor: mobile ? 2 : 1, hasTouch: size.w < 1024, isMobile: mobile, locale: "ar", serviceWorkers: "block", reducedMotion: "reduce" });
    await ctx.addInitScript(([theme, sid]) => {
      localStorage.setItem("seework.theme", theme);
      localStorage.setItem("seework.lang", "ar");
      localStorage.setItem("seework.activeSession", sid);
    }, [theme, SESSION_ID]);
    const page = await ctx.newPage();
    await page.route("**/__seework/token", (r) => r.fulfill({ json: { token: "shots" } }));
    await page.routeWebSocket(/:4317\b/, (ws) => {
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
        if (m.type === "terminal-open" && !ws.termOpened) {
          ws.termOpened = true;
          ws.send(JSON.stringify({ type: "terminal-opened", terminalId: "t-shots", sessionId: m.sessionId, shell: "pwsh" }));
          ws.send(JSON.stringify({ type: "terminal-output", terminalId: "t-shots", data: "PS C:\\projects\\seework-demo> pnpm test\r\n\x1b[32m✓\x1b[0m 471 passed\r\nPS C:\\projects\\seework-demo> " }));
        }
      });
    });
    await page.goto(base + "/");
    await page.waitForSelector(DESIGN === "artk1" ? "[data-artk1-approval]" : "#card-r1", { timeout: 20000 });
    // أزرار القرار تتعطل أول 500ms (armDelay): ننتظر لين تتسلّح، والخطوط تخلص
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(800);
    const stem = `seework-${theme}-${size.name}-${size.w}x${size.h}`;
    const file = (scene) => path.join(outDir, `${scene}-${stem}.png`);

    await page.screenshot({ path: file("chat") });
    shots.push(file("chat"));

    if (await page.locator("#card-r1").count()) await page.locator("#card-r1").evaluate((el) => el.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(150);
    await page.screenshot({ path: file("approval") });
    shots.push(file("approval"));

    // ARTK1: طلب واحد فوق مربع الكتابة، والباقي ينتظر (ما ينعرض)
    if (await page.locator("#card-e2").count()) await page.locator("#card-e2").evaluate((el) => el.scrollIntoView({ block: "start" }));
    await page.waitForTimeout(150);
    await page.screenshot({ path: file("diff") });
    shots.push(file("diff"));

    // قائمة من مربع الكتابة (وضع الموافقات؛ المحرّك ما يتغيّر والدور شغّال) كورقة من تحت (الجوال)
    const engineButton = page.locator(".composer-selector:enabled");
    if (mobile && !(await engineButton.count())) {
      failures++;
      console.log(`✗ ما لقيت زر قائمة في مربع الكتابة على الجوال: ${stem}`);
    }
    if (mobile && (await engineButton.count())) {
      await engineButton.last().click();
      await page.waitForTimeout(250);
      await page.screenshot({ path: file("sheet") });
      shots.push(file("sheet"));
      await expectPanel(page, ".composer-popover", "الورقة من تحت", file("sheet"));
      await page.keyboard.press("Escape");
      await page.waitForTimeout(150);
    }

    const menu = page.getByRole("button", { name: "القائمة الجانبية", exact: true });
    if (mobile && !(await menu.count())) {
      failures++;
      console.log(`✗ زر القائمة مو موجود على الجوال: ${stem}`);
    }
    if (mobile && (await menu.count())) {
      await menu.click();
      await page.waitForTimeout(300);
      await page.screenshot({ path: file("drawer") });
      shots.push(file("drawer"));
      await expectPanel(page, "aside[role=dialog]", "لوحة الدرج", file("drawer"));
    }

    // صفحات SeeWork: كل زر في شريط الأقسام، لقطة لكل صفحة (1440 بس)
    if (size.w === 1440) {
      // ARTK1: المحادثات ومساحة العمل والمراجعة مخفية مؤقتاً، والمحادثة ترجع من البحث السريع
      const toChat = async () => {
        if (DESIGN === "artk1") {
          await page.keyboard.press("Control+k");
          await page.waitForTimeout(150);
          await page.keyboard.press("Enter");
        } else await page.getByRole("button", { name: "المحادثات", exact: true }).first().click();
      };
      const pages = [["overview", "نظرة عامة"], ["projects", "المشاريع"], ["workspace", "مساحة العمل"], ["tasks", "المهام"], ["git", "المراجعة وGit"], ["agents", "الوكلاء"], ["settings", "الإعدادات"]]
        .filter(([name]) => DESIGN !== "artk1" || !["workspace", "git"].includes(name));
      for (const [name, label] of pages) {
        // ARTK1: الإعدادات والوكلاء في قائمة المستخدم أسفل القائمة الجانبية
        if (DESIGN === "artk1" && (name === "settings" || name === "agents")) {
          await page.locator("button[aria-haspopup=menu]", { hasText: "SeeWork" }).click();
          await page.getByRole("menuitem", { name: label, exact: true }).click();
        } else await page.getByRole("button", { name: label, exact: true }).first().click();
        await page.waitForTimeout(200);
        const out = path.join(outDir, `page-${name}-seework-${theme}.png`);
        await page.screenshot({ path: out });
        shots.push(out);
      }
      // درج الطرفية وقائمة خيارات المشروع في الشجرة
      await toChat();
      await page.getByRole("button", { name: "الطرفية", exact: true }).first().click();
      await page.waitForTimeout(600);
      if (DESIGN !== "artk1") {
        const projectRow = page.getByRole("button", { name: /^خيارات / }).first();
        await projectRow.hover();
        await projectRow.click();
        await page.waitForTimeout(200);
      }
      const drawer = path.join(outDir, `page-terminal-seework-${theme}.png`);
      await page.screenshot({ path: drawer });
      shots.push(drawer);
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "الطرفية", exact: true }).first().click();

      // سجل النشاط: من زر السجل في قائمة التنبيهات
      await page.getByRole("button", { name: "التنبيهات", exact: true }).first().click();
      await page.getByRole("button", { name: "سجل النشاط", exact: true }).first().click();
      await page.waitForTimeout(300);
      const activity = path.join(outDir, `page-activity-seework-${theme}.png`);
      await page.screenshot({ path: activity });
      shots.push(activity);
      await toChat();

      // ARTK1: البحث السريع (Ctrl+K)
      if (DESIGN === "artk1") {
        await page.keyboard.press("Control+k");
        await page.waitForTimeout(200);
        const search = path.join(outDir, `page-search-seework-${theme}.png`);
        await page.screenshot({ path: search });
        shots.push(search);
        await page.keyboard.press("Escape");
      }
    }

    if (size.w === 1440) {
      for (const scene of ["chat", "approval", "diff"]) {
        const ref = path.join(baselineDir, path.basename(file(scene)));
        if (updateBaseline) copyFileSync(file(scene), ref);
        else if (DESIGN === "seework" && existsSync(ref)) {
          const n = await diffPixels(page, ref, file(scene));
          if (n !== 0) {
            failures++;
            console.log(`✗ 1440 تغيّرت: ${path.basename(file(scene))} (${n < 0 ? "مقاس مختلف" : `${n} بكسل`})`);
          } else console.log(`✓ 1440 مطابقة للمرجع: ${path.basename(file(scene))}`);
        }
      }
    }
    await ctx.close();
  }

  // التهيئة الأولى لـ SeeWork: خادم بدون جلسات
  {
    for (const theme of THEMES) {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "ar", serviceWorkers: "block", reducedMotion: "reduce" });
      await ctx.addInitScript((t) => {
        localStorage.setItem("seework.theme", t);
        localStorage.setItem("seework.lang", "ar");
      }, theme);
      const page = await ctx.newPage();
      await page.route("**/__seework/token", (r) => r.fulfill({ json: { token: "shots" } }));
      await page.routeWebSocket(/:4317\b/, (ws) => {
        ws.send(JSON.stringify({ type: "sync", sessionIds: [], epoch: "shots", username: "seework" }));
        ws.send(JSON.stringify(seeworkEngines));
      });
      await page.goto(base + "/");
      await page.waitForSelector("text=مرحبًا بك في SeeWork", { timeout: 20000 });
      await page.evaluate(() => document.fonts.ready);
      const out = path.join(outDir, `page-onboarding-seework-${theme}.png`);
      await page.screenshot({ path: out });
      shots.push(out);
      await ctx.close();
    }
  }

  // بطاقات SeeWork: السؤال، وطلب التفويض، وكتلة التفويض، والخطة، والموافقة والـ diff (لقطة لكل بطاقة، عربي بالوضعين وإنجليزي داكن)
  {
    for (const [theme, lang] of [["dark", "ar"], ["light", "ar"], ["dark", "en"]]) {
      for (const sid of [CARDS_SESSION_ID, PLAN_SESSION_ID, SESSION_ID]) {
        const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: lang, serviceWorkers: "block", reducedMotion: "reduce" });
        await ctx.addInitScript(([t, l, s]) => {
          localStorage.setItem("seework.theme", t);
            localStorage.setItem("seework.lang", l);
          localStorage.setItem("seework.activeSession", s);
        }, [theme, lang, sid]);
        const page = await ctx.newPage();
        await page.route("**/__seework/token", (r) => r.fulfill({ json: { token: "shots" } }));
        await page.routeWebSocket(/:4317\b/, (ws) => {
          const all = [...sessions, ...cardSessions];
          for (const session of all) ws.send(JSON.stringify({ type: "session", session }));
          ws.send(JSON.stringify({ type: "sync", sessionIds: all.map((s) => s.id), epoch: "shots", username: "seework" }));
          ws.send(JSON.stringify(seeworkEngines));
          ws.onMessage((raw) => {
            const m = JSON.parse(String(raw));
            if (m.type === "load-history") {
              const list = m.sessionId === CARDS_SESSION_ID ? cardEvents : m.sessionId === SESSION_ID ? events : [];
              ws.send(JSON.stringify({ type: "history", sessionId: m.sessionId, events: list, lastSeq: list.length }));
            }
          });
        });
        await page.goto(base + "/");
        const en = lang === "en";
        const targets = sid === CARDS_SESSION_ID
          ? [["question", page.locator("#card-q1")], ["delegation-request", page.locator("#card-dq1")], ["delegation-block", page.getByRole("region", { name: en ? /Review by Codex/ : /مراجعة Codex/ })]]
          : sid === PLAN_SESSION_ID
            ? [["plan", page.getByRole("region", { name: en ? "Proposed plan" : "الخطة المقترحة" })]]
            : DESIGN === "artk1" ? [["approval", page.locator("[data-artk1-approval]").first()]] : [["approval", page.locator("#card-r1")], ["diff", page.locator("#card-e2")]];
        await targets[0][1].waitFor({ timeout: 20000 });
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(800);
        for (const [name, loc] of targets) {
          await loc.scrollIntoViewIfNeeded();
          const out = path.join(outDir, `card-${name}-seework-${theme}-${lang}.png`);
          await loc.screenshot({ path: out });
          shots.push(out);
        }
        await ctx.close();
      }
    }
  }

  // معاينة نظام التصميم (/__design، وضع التطوير) لثيم seework بالوضعين: صفحة كاملة للمراجعة
  {
    for (const theme of THEMES) {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "ar" });
      await ctx.addInitScript((t) => {
        localStorage.setItem("seework.theme", t);
      }, theme);
      const page = await ctx.newPage();
      await page.goto(base + "/__design");
      await page.waitForSelector("[data-marker='seework-design-preview']");
      await page.evaluate(() => document.fonts.ready);
      const out = path.join(outDir, `design-preview-seework-${theme}.png`);
      await page.screenshot({ path: out, fullPage: true });
      shots.push(out);
      await ctx.close();
    }
  }
} finally {
  await browser.close();
  await server.close();
}

console.log(`test:shots: ${shots.length} لقطة في ${outDir}`);
if (!updateBaseline && !existsSync(baselineDir)) console.log("test:shots: ما فيه مرجع لـ 1440؛ شغّل --update-baseline على نسخة قبل التعديل.");
if (failures) {
  console.log(`test:shots: ${failures} فحص فشل (لوحات مو ظاهرة أو لقطات 1440 تغيّرت عن المرجع).`);
  process.exit(1);
}
