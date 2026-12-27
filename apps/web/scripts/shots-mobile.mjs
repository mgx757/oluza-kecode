#!/usr/bin/env node
/**
 * لقطات واجهة SeeWork للجوال (390×844) بخادم وهمي: النظرة العامة، والمحادثة (فيها موافقات معلّقة)، وكل نوع بطاقة، والدرج.
 * عربي داكن، وعربي فاتح، وإنجليزي داكن → screenshots/mobile-after/
 *   pnpm --filter @seework/web exec node scripts/shots-mobile.mjs
 * يستخدم Chrome أو Edge المثبّت (playwright-core). منفصل عن pnpm test.
 */
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cardEvents, cardSessions, CARDS_SESSION_ID, changesFor, events, PLAN_SESSION_ID, SESSION_ID, seeworkEngines, seeworkSessions, sessions, tasksFor } from "./shots-fixture.mjs";

const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(webDir, "screenshots", "mobile-after");
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

const { chromium } = await import("playwright-core");
let browser;
for (const channel of ["chrome", "msedge"]) {
  try {
    browser = await chromium.launch({ channel });
    break;
  } catch {
    /* التالي */
  }
}
if (!browser) {
  console.log("shots-mobile: ما لقيت Chrome ولا Edge.");
  process.exit(0);
}
process.env.SEEWORK_WEB_PORT ??= "5399";
const { createServer } = await import("vite");
const server = await createServer({ root: webDir, configFile: path.join(webDir, "vite.config.ts"), logLevel: "error" });
await server.listen();
const base = `http://127.0.0.1:${process.env.SEEWORK_WEB_PORT}`;
const shots = [];
const READS_ID = "s-reads";
const readsSession = { ...sessions[0], id: READS_ID, status: "awaiting-approval", lastActivity: sessions[0].lastActivity + 1000 };
const readsEvents = [
  { type: "user-text", text: "اقرأ ملفات الإعدادات", sessionId: READS_ID, seq: 1 },
  ...["config.ts", "paths.ts", "env.ts"].map((f, i) => ({ type: "tool-request", request: { id: `rd${i}`, tool: "Read", input: { file_path: `C:\\projects\\seework-demo\\src\\${f}` } }, sessionId: READS_ID, seq: 2 + i })),
];

async function open(theme, lang, sid) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, locale: lang, serviceWorkers: "block", reducedMotion: "reduce" });
  await ctx.addInitScript(([t, l, s]) => {
    localStorage.setItem("seework.theme", t);
    localStorage.setItem("seework.lang", l);
    localStorage.setItem("seework.activeSession", s);
  }, [theme, lang, sid]);
  const page = await ctx.newPage();
  await page.route("**/__seework/token", (r) => r.fulfill({ json: { token: "shots" } }));
  await page.routeWebSocket(/:4317\b/, (ws) => {
    const all = [...sessions, ...seeworkSessions, ...cardSessions, readsSession];
    for (const session of all) ws.send(JSON.stringify({ type: "session", session }));
    ws.send(JSON.stringify({ type: "sync", sessionIds: all.map((x) => x.id), epoch: "shots", username: "seework" }));
    ws.send(JSON.stringify(seeworkEngines));
    ws.onMessage((raw) => {
      const m = JSON.parse(String(raw));
      if (m.type === "load-history") {
        const list = m.sessionId === CARDS_SESSION_ID ? cardEvents : m.sessionId === SESSION_ID ? events : m.sessionId === READS_ID ? readsEvents : [];
        ws.send(JSON.stringify({ type: "history", sessionId: m.sessionId, events: list, lastSeq: list.length }));
      }
      if (m.type === "get-tasks") ws.send(JSON.stringify(tasksFor(m.sessionId)));
      if (m.type === "get-changes") ws.send(JSON.stringify(changesFor(m.sessionId)));
    });
  });
  await page.goto(base + "/");
  return { ctx, page };
}
const snap = async (page, name, stem) => {
  const out = path.join(outDir, `${name}-${stem}.png`);
  await page.screenshot({ path: out });
  shots.push(out);
};
/** عناصر اللمس الظاهرة أصغر من 44px (عرض أو ارتفاع) */
const audit = async (page, where) => {
  const small = await page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll("button, a[href], summary, input:not([type=hidden]), textarea, select, [role=button], [role=tab], [role=radio], [role=menuitem]")) {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (!r.width || !r.height || cs.visibility === "hidden" || el.closest("[hidden]")) continue;
      if (el.matches("input[type=checkbox], input[type=radio]") && el.closest("label")) continue; // الهدف هو السطر (label)
      if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
      if (r.width < 43.5 || r.height < 43.5) out.push(`${el.tagName.toLowerCase()}${el.className && typeof el.className === "string" ? "." + el.className.split(" ").slice(0, 2).join(".") : ""} ${Math.round(r.width)}x${Math.round(r.height)} "${(el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 24)}"`);
    }
    return out;
  });
  if (small.length) console.log(`✗ ${where}: ${small.length} عنصر أصغر من 44px\n  ` + small.join("\n  "));
  else console.log(`✓ ${where}: كل عناصر اللمس 44px+`);
};
const ready = async (page) => {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(800); // التسليح 500ms
};

try {
  for (const [theme, lang] of [["dark", "ar"], ["light", "ar"], ["dark", "en"]]) {
    const stem = `${theme}-${lang}`;
    const en = lang === "en";
    // المحادثة (الجلسة فيها موافقات معلّقة) والنظرة العامة والدرج
    {
      const { ctx, page } = await open(theme, lang, SESSION_ID);
      await page.waitForSelector("#card-r1", { timeout: 20000 });
      await ready(page);
      await snap(page, "chat", stem);
      await audit(page, `chat ${stem}`);
      await page.locator("#card-r1").evaluate((el) => el.scrollIntoView({ block: "center" }));
      await page.waitForTimeout(200);
      await snap(page, "card-approval", stem);
      await audit(page, `approval ${stem}`);
      await page.locator("#card-e2").evaluate((el) => el.scrollIntoView({ block: "start" }));
      await page.waitForTimeout(200);
      await snap(page, "card-diff", stem);
      await audit(page, `diff ${stem}`);
      await page.getByRole("button", { name: en ? "Home" : "الرئيسية", exact: true }).click();
      await page.waitForTimeout(400);
      await snap(page, "overview", stem);
      await audit(page, `overview ${stem}`);
      await page.evaluate(() => document.querySelector("main")?.scrollTo(0, 99999));
      await page.waitForTimeout(200);
      await snap(page, "overview-bottom", stem);
      await page.getByRole("button", { name: en ? "Menu" : "القائمة الجانبية", exact: true }).click();
      await page.waitForTimeout(300);
      await snap(page, "drawer", stem);
      await audit(page, `drawer ${stem}`);
      await ctx.close();
    }
    // بطاقات السؤال والتفويض
    {
      const { ctx, page } = await open(theme, lang, CARDS_SESSION_ID);
      await page.waitForSelector("#card-q1", { timeout: 20000 });
      await ready(page);
      await page.locator("#card-q1").evaluate((el) => el.scrollIntoView({ block: "start" }));
      await page.waitForTimeout(200);
      await snap(page, "card-question", stem);
      await audit(page, `question ${stem}`);
      await page.locator("#card-dq1").evaluate((el) => el.scrollIntoView({ block: "center" }));
      await page.waitForTimeout(200);
      await snap(page, "card-delegation-request", stem);
      await audit(page, `delegation-request ${stem}`);
      await page.getByRole("region", { name: en ? /Review by Codex/ : /مراجعة Codex/ }).evaluate((el) => el.scrollIntoView({ block: "start" }));
      await page.waitForTimeout(200);
      await snap(page, "card-delegation-block", stem);
      await ctx.close();
    }
    // «موافقة على القراءات»، ولوحة المفاتيح، والطرفية، وصفحة بتخطيطها الحالي
    {
      const { ctx, page } = await open(theme, lang, READS_ID);
      await page.waitForSelector("#card-rd0, .pending-approval-bar", { timeout: 20000 });
      await ready(page);
      await snap(page, "reads-bar", stem);
      await audit(page, `reads ${stem}`);
      if (theme === "dark" && lang === "ar") {
        await page.evaluate(() => {
          document.documentElement.style.setProperty("--kb", "300px");
          document.documentElement.classList.add("kb-open");
        });
        await page.waitForTimeout(300);
        await snap(page, "keyboard", stem);
        await page.evaluate(() => {
          document.documentElement.style.removeProperty("--kb");
          document.documentElement.classList.remove("kb-open");
        });
        await page.getByRole("button", { name: "الطرفية", exact: true }).click();
        await page.waitForTimeout(800);
        await snap(page, "terminal", stem);
        await page.getByRole("button", { name: "القائمة الجانبية", exact: true }).click();
        await page.getByRole("button", { name: "المشاريع", exact: true }).click();
        await page.waitForTimeout(400);
        await snap(page, "page-projects", stem);
      }
      await ctx.close();
    }
    // الخطة
    {
      const { ctx, page } = await open(theme, lang, PLAN_SESSION_ID);
      const plan = page.getByRole("region", { name: en ? "Proposed plan" : "الخطة المقترحة" });
      await plan.waitFor({ timeout: 20000 });
      await ready(page);
      await plan.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await page.waitForTimeout(200);
      await snap(page, "card-plan", stem);
      await audit(page, `plan ${stem}`);
      await ctx.close();
    }
  }
} finally {
  await browser.close();
  await server.close();
}
console.log(`shots-mobile: ${shots.length} لقطة في ${outDir}`);
