#!/usr/bin/env node
/**
 * لقطات شفافية النافذة (Mica/Acrylic) → screenshots/glass/. المتصفح ما يرسم مادة النظام، فنحاكيها: جسر سطح المكتب مزيّف
 * (state فعّال) ولون خلفية صلب بسيط (داكن أو فاتح) تحت النافذة الشفافة، وهذا يمثّل الخلفية اللي تحتها.
 * الإيقاف (off) ما فيه محاكاة: نفس لقطات master حرفياً.
 *   node scripts/shots-glass.mjs
 */
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cardEvents, cardSessions, CARDS_SESSION_ID, changesFor, events, SESSION_ID, seeworkEngines, seeworkSessions, sessions, tasksFor } from "./shots-fixture.mjs";

const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(webDir, "screenshots", "glass");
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
  console.log("shots-glass: ما لقيت Chrome ولا Edge.");
  process.exit(0);
}
process.env.KECODE_WEB_PORT ??= "5397";
const { createServer } = await import("vite");
const server = await createServer({ root: webDir, configFile: path.join(webDir, "vite.config.ts"), logLevel: "error" });
await server.listen();
const base = `http://127.0.0.1:${process.env.KECODE_WEB_PORT}`;
const BACKDROP = { dark: "#101010", light: "#f2f2f2", mid: "#808080" };
const shots = [];

async function open(theme, material, backdrop, sid) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "ar", serviceWorkers: "block", reducedMotion: "reduce" });
  await ctx.addInitScript(([t, m, s]) => {
    localStorage.setItem("kecode.theme", t);
    localStorage.setItem("kecode.lang", "ar");
    localStorage.setItem("kecode.activeSession", s);
    // جسر سطح المكتب المزيّف: نفس شكل apps/desktop/preload.cjs
    const state = { mode: m, supported: true, reason: null, material: m, effective: true, fallback: null };
    window.kecode = { frameless: true, windowControl: async () => true, setWindowStyle: async () => false, transparency: { get: async () => state, set: async () => state, onState: () => () => {} } };
  }, [theme, material, sid]);
  await ctx.addInitScript((bg) => {
    document.addEventListener("DOMContentLoaded", () => {
      // «خلفية النافذة» تحت المادة: لون صلب على html (بالمحاكاة بدل Mica)؛ الواجهة ما ترسم خلفية في وضع الشفافية
      const style = document.createElement("style");
      style.textContent = `html { background: ${bg} !important; }`;
      document.head.appendChild(style);
    });
  }, BACKDROP[backdrop]);
  const page = await ctx.newPage();
  await page.route("**/__kecode/token", (r) => r.fulfill({ json: { token: "shots" } }));
  await page.routeWebSocket(/:4317\b/, (ws) => {
    const all = [...sessions, ...seeworkSessions, ...cardSessions];
    for (const session of all) ws.send(JSON.stringify({ type: "session", session }));
    ws.send(JSON.stringify({ type: "sync", sessionIds: all.map((x) => x.id), epoch: "shots", username: "kecode" }));
    ws.send(JSON.stringify(seeworkEngines));
    ws.onMessage((raw) => {
      const m = JSON.parse(String(raw));
      if (m.type === "load-history") {
        const list = m.sessionId === CARDS_SESSION_ID ? cardEvents : m.sessionId === SESSION_ID ? events : [];
        ws.send(JSON.stringify({ type: "history", sessionId: m.sessionId, events: list, lastSeq: list.length }));
      }
      if (m.type === "get-tasks") ws.send(JSON.stringify(tasksFor(m.sessionId)));
      if (m.type === "get-changes") ws.send(JSON.stringify(changesFor(m.sessionId)));
    });
  });
  await page.goto(base + "/");
  await page.waitForSelector("#card-r1", { timeout: 20000 });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(800);
  return { ctx, page };
}

try {
  for (const theme of ["dark", "light"]) for (const material of ["mica", "acrylic"]) for (const backdrop of ["dark", "light"]) {
    const stem = `${material}-${theme}-on-${backdrop}`;
    const { ctx, page } = await open(theme, material, backdrop, SESSION_ID);
    const glassOn = await page.evaluate(() => document.documentElement.dataset.glass);
    if (glassOn !== material) throw new Error(`data-glass=${glassOn} (المتوقع ${material})`);
    for (const [name, label] of [["chat", null], ["overview", "نظرة عامة"], ["settings", "الإعدادات"], ["projects", "المشاريع"]]) {
      if (label) {
        await page.getByRole("button", { name: label, exact: true }).first().click();
        await page.waitForTimeout(300);
      }
      const out = path.join(outDir, `${name}-${stem}.png`);
      await page.screenshot({ path: out });
      shots.push(out);
    }
    await ctx.close();
  }
} finally {
  await browser.close();
  await server.close();
}
console.log(`shots-glass: ${shots.length} لقطة في ${outDir}`);
