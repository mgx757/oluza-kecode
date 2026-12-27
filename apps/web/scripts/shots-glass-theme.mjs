#!/usr/bin/env node
/**
 * تأثير الزجاج (src/seework/glass.css) بخادم وهمي، بدون خادم SeeWork ولا بيانات المستخدم. متصفح مخفي (headless).
 *   node scripts/shots-glass-theme.mjs                 الزجاج شغّال → screenshots/glass-theme/ (مع فحص التباين والأسطح الصلبة والرجوع للصلب)
 *   node scripts/shots-glass-theme.mjs --off <dir>     الزجاج مطفي: كل الصفحات → <dir> (صف الإعداد الجديد نفسه مخفي)
 *   node scripts/shots-glass-theme.mjs --compare <a> <b>   مقارنة مجلدين بكسل ببكسل (أي فرق = فشل)
 *   node scripts/shots-glass-theme.mjs --perf          زمن الإطار أثناء التمرير، مطفي مقابل شغّال
 */
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cardEvents, cardSessions, CARDS_SESSION_ID, changesFor, events, PLAN_SESSION_ID, SESSION_ID, seeworkEngines, seeworkSessions, sessions, tasksFor } from "./shots-fixture.mjs";

const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const mode = args[0]?.startsWith("--") ? args[0].slice(2) : "on";
const { chromium } = await import("playwright-core");
let browser;
for (const channel of ["chrome", "msedge"]) {
  try {
    // رسم بالمعالج وبخيط واحد في وضع المقارنة: كرت الشاشة يغيّر بكسل أو اثنين في الحواف من تشغيل لآخر
    browser = await chromium.launch({ channel, args: mode === "off" ? ["--disable-gpu", "--disable-partial-raster", "--num-raster-threads=1", "--force-color-profile=srgb"] : [] });
    break;
  } catch {
    /* التالي */
  }
}
if (!browser) {
  console.log("shots-glass-theme: ما لقيت Chrome ولا Edge.");
  process.exit(0);
}

if (mode === "compare") {
  const [a, b] = args.slice(1).map((d) => path.resolve(d));
  const names = readdirSync(a).filter((f) => f.endsWith(".png"));
  const page = await (await browser.newContext()).newPage();
  let bad = 0;
  if (names.join() !== readdirSync(b).filter((f) => f.endsWith(".png")).join()) {
    bad++;
    console.log("✗ أسماء اللقطات مختلفة بين المجلدين");
  }
  for (const name of names) {
    const urls = [a, b].map((d) => `data:image/png;base64,${readFileSync(path.join(d, name)).toString("base64")}`);
    const n = await page.evaluate(async ([ua, ub]) => {
      const px = async (src) => {
        const img = new Image();
        img.src = src;
        await img.decode();
        const g = new OffscreenCanvas(img.width, img.height).getContext("2d");
        g.drawImage(img, 0, 0);
        return g.getImageData(0, 0, img.width, img.height);
      };
      const [x, y] = [await px(ua), await px(ub)];
      if (x.width !== y.width || x.height !== y.height) return -1;
      let d = 0;
      for (let i = 0; i < x.data.length; i += 4) if (x.data[i] !== y.data[i] || x.data[i + 1] !== y.data[i + 1] || x.data[i + 2] !== y.data[i + 2]) d++;
      return d;
    }, urls);
    if (n) bad++;
    console.log(`${n ? "✗" : "✓"} ${name}${n ? ` (${n} بكسل)` : ""}`);
  }
  await browser.close();
  console.log(`${names.length} لقطة، ${bad} مختلفة`);
  process.exit(bad ? 1 : 0);
}

process.env.SEEWORK_WEB_PORT ??= "5396";
const { createServer } = await import("vite");
const server = await createServer({ root: webDir, configFile: path.join(webDir, "vite.config.ts"), logLevel: "error" });
await server.listen();
const base = `http://127.0.0.1:${process.env.SEEWORK_WEB_PORT}`;
const NOW = Date.UTC(2026, 11, 13, 9, 5, 0);

async function open({ theme, lang = "ar", glass, phone = false, sid = SESSION_ID, longChat = 0, cdp }) {
  const ctx = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, ...(phone ? { deviceScaleFactor: 2, hasTouch: true, isMobile: true } : {}), locale: lang, timezoneId: "UTC", serviceWorkers: "block", reducedMotion: "reduce" });
  await ctx.addInitScript(([t, l, s, g]) => {
    localStorage.setItem("seework.theme", t);
    localStorage.setItem("seework.lang", l);
    localStorage.setItem("seework.activeSession", s);
    if (g) localStorage.setItem("seework.glass", "on");
  }, [theme, lang, sid, glass]);
  const page = await ctx.newPage();
  await page.clock.setFixedTime(NOW);
  if (cdp) await cdp(await ctx.newCDPSession(page));
  await page.route("**/__seework/token", (r) => r.fulfill({ json: { token: "shots" } }));
  const extra = Array.from({ length: longChat }, (_, i) => ({ type: i % 2 ? "assistant-text" : "user-text", text: `${i}: ${"نص طويل للتمرير مع `code` داخل السطر. ".repeat(6)}`, sessionId: SESSION_ID }));
  const main = [...extra, ...events].map((e, i) => ({ ...e, seq: i + 1 }));
  await page.routeWebSocket(/:4317\b/, (ws) => {
    const all = [...sessions, ...seeworkSessions, ...cardSessions];
    for (const session of all) ws.send(JSON.stringify({ type: "session", session }));
    ws.send(JSON.stringify({ type: "sync", sessionIds: all.map((x) => x.id), epoch: "shots", username: "seework" }));
    ws.send(JSON.stringify(seeworkEngines));
    ws.onMessage((raw) => {
      const m = JSON.parse(String(raw));
      if (m.type === "load-history") {
        const list = m.sessionId === CARDS_SESSION_ID ? cardEvents : m.sessionId === SESSION_ID ? main : [];
        ws.send(JSON.stringify({ type: "history", sessionId: m.sessionId, events: list, lastSeq: list.length }));
      }
      if (m.type === "get-tasks") ws.send(JSON.stringify(tasksFor(m.sessionId)));
      if (m.type === "get-changes") ws.send(JSON.stringify(changesFor(m.sessionId)));
      if (m.type === "terminal-open" && !ws.termOpened) {
        ws.termOpened = true;
        ws.send(JSON.stringify({ type: "terminal-opened", terminalId: "t-shots", sessionId: m.sessionId, shell: "pwsh" }));
        ws.send(JSON.stringify({ type: "terminal-output", terminalId: "t-shots", data: "PS C:\\projects\\seework-demo> pnpm test\r\n" }));
      }
    });
  });
  await page.goto(base + "/");
  await page.waitForSelector(sid === SESSION_ID ? "#card-r1" : sid === CARDS_SESSION_ID ? "#card-q1" : ".sw-chat", { timeout: 20000 });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(800); // التسليح 500ms
  const on = await page.evaluate(() => document.documentElement.dataset.glass ?? null);
  return { ctx, page, on };
}

const LABELS = {
  ar: { overview: "نظرة عامة", projects: "المشاريع", workspace: "مساحة العمل", tasks: "المهام", git: "المراجعة وGit", agents: "الوكلاء", settings: "الإعدادات", home: "الرئيسية", terminal: "الطرفية" },
  en: { overview: "Overview", projects: "Projects", workspace: "Workspace", tasks: "Tasks", git: "Review & Git", agents: "Agents", settings: "Settings", home: "Home", terminal: "Terminal" },
};
const go = async (page, label) => {
  await page.getByRole("button", { name: label, exact: true }).first().click();
  await page.mouse.move(700, 899);
  await page.waitForTimeout(350);
};

/**
 * فحص داخل الصفحة: (1) نص فوق سطح زجاجي أو فوق الخلفية تباينه أقل من AA، على أسوأ نقطة في الخلفية،
 * (2) بطاقة أو سطح لازم يكون صلباً وطلع شفافاً أو فيه blur، (3) blur داخل عناصر قائمة.
 * أسوأ خلفية: من لقطة الخلفية نفسها (pixels) بدون محتوى، يمرّرها السكربت.
 */
const audit = (page, extremes) => page.evaluate(({ extremes }) => {
  const parse = (c) => {
    const m = c.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0, 0];
    return { rgb: m.slice(0, 3), a: m.length > 3 ? m[3] : 1 };
  };
  const lin = (c) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  const ratio = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
  const over = (fg, a, bg) => fg.map((c, i) => c * a + bg[i] * (1 - a));
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width && r.height && cs.visibility !== "hidden" && Number(cs.opacity) > 0.01;
  };
  const glassFill = (el) => parse(getComputedStyle(el, "::before").backgroundColor);
  /** طبقات الخلفية من العنصر لفوق لين أول سطح صلب؛ solid = وصلنا صلب بدون ما نمر على الخلفية */
  const layers = (el) => {
    const out = [];
    for (let e = el; e && e !== document.documentElement; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (e.matches("[data-sw-canvas]")) return { out, solid: false };
      const bg = parse(cs.backgroundColor);
      if (bg.a > 0) out.push(bg);
      if (bg.a === 1) return { out, solid: true };
      if (e.matches("[data-sw-glass]")) {
        const g = glassFill(e);
        if (g.a > 0) out.push(g);
      }
    }
    return { out, solid: true };
  };
  const low = new Map();
  const walker = document.createTreeWalker(document.querySelector(".sw-root"), NodeFilter.SHOW_TEXT);
  let checked = 0;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!n.textContent.trim() || !el || !visible(el) || el.closest("option, script, style, .xterm, :disabled, [aria-disabled=true]")) continue;
    const { out, solid } = layers(el);
    if (solid) continue;
    checked++;
    const ink = parse(getComputedStyle(el).color);
    const worst = Math.min(...extremes.map((bg) => {
      const back = out.reduceRight((acc, l) => over(l.rgb, l.a, acc), bg);
      return ratio(over(ink.rgb, ink.a, back), back);
    }));
    const size = parseFloat(getComputedStyle(el).fontSize);
    if (worst < (size >= 24 ? 3 : 4.5)) low.set(`${el.tagName.toLowerCase()} ${getComputedStyle(el).color} «${n.textContent.trim().slice(0, 30)}»`, worst.toFixed(2));
  }
  const OPAQUE = "[id^=card-], .sw-chat pre, .diff-body, .command-composer, footer.composer, .composer-popover, .popover, .menu, [role=menu], .modal, .shadow-lg, [role=dialog] > div, .term-panel, [role=region].rounded, section[aria-label='تنتظر قرارك'], section[aria-label='Awaiting you']";
  const leaks = [];
  for (const el of document.querySelectorAll(OPAQUE)) {
    if (!visible(el)) continue;
    const cs = getComputedStyle(el);
    if (cs.backdropFilter !== "none" || el.matches("[data-sw-glass]") || el.querySelector("[data-sw-glass]") || !layers(el).solid) leaks.push(`${el.tagName.toLowerCase()}#${el.id}.${String(el.className).slice(0, 60)}`);
  }
  const blurred = [...document.querySelectorAll("*")].filter((el) => [null, "::before", "::after"].some((p) => getComputedStyle(el, p).backdropFilter !== "none"));
  const inLists = blurred.filter((el) => el.closest("li, article, .chat-scroll, [class*=divide-y] > *"));
  return { checked, low: [...low].map(([k, v]) => `${v} ${k}`), leaks, blurred: blurred.length, inLists: inLists.length };
}, { extremes });

/** ألوان الخلفية الفعلية (أفتح وأغمق نقطة): لقطة بعد إخفاء كل المحتوى */
async function canvasExtremes(page) {
  const tag = await page.addStyleTag({ content: ".app > :not(.sw-root), [data-sw-canvas] > * { visibility: hidden !important; } [data-sw-canvas] * { visibility: hidden !important; } [data-sw-canvas] *::before { visibility: hidden !important; }" });
  const shot = (await page.screenshot()).toString("base64");
  await tag.evaluate((el) => el.remove());
  return page.evaluate(async (src) => {
    const img = new Image();
    img.src = `data:image/png;base64,${src}`;
    await img.decode();
    const g = new OffscreenCanvas(img.width, img.height).getContext("2d");
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, img.width, img.height).data;
    const lum = (i) => 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    let lo = 0, hi = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (lum(i) < lum(lo)) lo = i;
      if (lum(i) > lum(hi)) hi = i;
    }
    return [lo, hi].map((i) => [d[i], d[i + 1], d[i + 2]]);
  }, shot);
}

let failures = 0;
const fail = (msg) => {
  failures++;
  console.log(`✗ ${msg}`);
};
const VARIANTS = [["dark", "ar"], ["dark", "en"], ["light", "ar"], ["light", "en"]];

async function shoot(outDir, glass) {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  let count = 0;
  for (const [theme, lang] of VARIANTS) {
    const t = LABELS[lang];
    for (const phone of [false, true]) {
      const { ctx, page, on } = await open({ theme, lang, glass, phone });
      if (on !== (glass ? "on" : null)) fail(`data-glass=${on} (${theme}-${lang})`);
      const extremes = glass ? await canvasExtremes(page) : null;
      if (extremes) console.log(`خلفية ${theme} ${phone ? "جوال" : "كمبيوتر"}: أغمق rgb(${extremes[0]}) أفتح rgb(${extremes[1]})`);
      const snap = async (name) => {
        if (!glass) await page.addStyleTag({ content: "[data-setting=glass] { display: none !important; }" });
        const stem = `${phone ? "phone-" : ""}${name}-${theme}-${lang}`;
        await page.screenshot({ path: path.join(outDir, `${stem}.png`) });
        count++;
        if (!glass) return;
        const r = await audit(page, extremes);
        for (const l of r.low) fail(`${stem}: تباين ${l}`);
        for (const l of r.leaks) fail(`${stem}: سطح لازم يكون صلباً: ${l}`);
        if (r.inLists) fail(`${stem}: blur داخل قائمة (${r.inLists})`);
        console.log(`  ${stem}: ${r.checked} نص على زجاج أو خلفية، ${r.blurred} سطح فيه blur`);
      };
      await snap("chat");
      await page.locator("#card-r1").evaluate((el) => el.scrollIntoView({ block: "center" }));
      await page.waitForTimeout(200);
      await snap("chat-approval");
      if (glass) {
        // القوائم والنوافذ والطرفية فوق الزجاج: صلبة، ووسطها مو مغطى بسطح زجاجي
        const check = async (name, selector) => {
          await page.waitForTimeout(300);
          const el = page.locator(selector).first();
          const hit = await el.evaluate((n) => {
            const r = n.getBoundingClientRect();
            const at = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 60));
            return !!at && n.contains(at);
          });
          if (!hit) fail(`${name}-${theme}-${lang}: مغطاة`);
          for (const l of (await audit(page, extremes)).leaks) fail(`${name}-${theme}-${lang}: ${l}`);
        };
        await page.locator(".composer-selector:enabled").last().click();
        await check("composer-popover", ".composer-popover");
        await page.keyboard.press("Escape");
        if (phone) {
          await page.getByRole("button", { name: lang === "en" ? "Menu" : "القائمة الجانبية", exact: true }).click();
          await check("drawer", "aside[role=dialog]");
          await page.keyboard.press("Escape");
          await page.getByRole("button", { name: t.terminal, exact: true }).click();
          await check("terminal", ".term-panel");
          await page.getByRole("button", { name: t.terminal, exact: true }).click();
        } else {
          await page.getByRole("button", { name: t.terminal, exact: true }).first().click();
          await check("terminal", ".term-xterm");
          await page.getByRole("button", { name: t.terminal, exact: true }).first().click();
          await page.keyboard.press("Control+k");
          await check("quick-search", "[role=dialog] > div");
          await page.keyboard.press("Escape");
          const options = page.locator("[data-sw-glass=tree] [aria-haspopup=menu]").first();
          await options.hover();
          await options.click();
          await check("project-menu", "[role=menu]");
          await page.keyboard.press("Escape");
        }
      }
      if (phone) {
        await go(page, t.home);
        if (glass) {
          await page.locator("[data-sw-topbar] [aria-expanded]").last().click();
          await page.waitForTimeout(200);
          const box = await page.locator("[data-sw-topbar] .shadow-lg").boundingBox();
          if (!box || box.y < 40 || box.width < 340) fail(`notifications-${theme}-${lang}: مكانها غلط ${JSON.stringify(box)}`);
          for (const l of (await audit(page, extremes)).leaks) fail(`notifications-${theme}-${lang}: ${l}`);
          await page.keyboard.press("Escape");
        }
        await snap("overview");
      } else {
        for (const name of ["overview", "workspace", "settings", ...(glass ? [] : ["projects", "tasks", "git", "agents"])]) {
          await go(page, t[name]);
          await snap(name);
        }
        if (glass) for (const name of ["projects", "tasks", "git", "agents"]) {
          // بدون لقطة: الفحص بس (التباين والأسطح الصلبة)
          await go(page, t[name]);
          const r = await audit(page, extremes);
          for (const l of [...r.low, ...r.leaks]) fail(`${name}-${theme}-${lang}: ${l}`);
          if (r.inLists) fail(`${name}-${theme}-${lang}: blur داخل قائمة (${r.inLists})`);
        }
      }
      await ctx.close();
    }
    if (glass) {
      // بطاقات السؤال والتفويض والخطة: صلبة
      for (const sid of [CARDS_SESSION_ID, PLAN_SESSION_ID]) {
        const { ctx, page } = await open({ theme, lang, glass, sid });
        const r = await audit(page, await canvasExtremes(page));
        for (const l of [...r.low, ...r.leaks]) fail(`${sid}-${theme}-${lang}: ${l}`);
        await ctx.close();
      }
    }
  }
  console.log(`shots-glass-theme: ${count} لقطة في ${outDir}`);
}

/** الرجوع للصلب: كل تفضيل في النظام يشيل data-glass، ويرجع لما يتغيّر وهو مفتوح */
async function fallbacks() {
  const cases = [
    ["prefers-reduced-transparency", "reduce"],
    ["prefers-contrast", "more"],
    ["forced-colors", "active"],
  ];
  for (const [name, value] of cases) {
    let client;
    const { ctx, page, on } = await open({ theme: "dark", glass: true, cdp: async (c) => {
      client = c;
      await c.send("Emulation.setEmulatedMedia", { features: [{ name, value }] });
    } });
    if (on !== null) fail(`${name}: الزجاج ما رجع صلب`);
    const blurred = await page.evaluate(() => [...document.querySelectorAll("*")].filter((el) => getComputedStyle(el, "::before").backdropFilter !== "none").length);
    if (blurred) fail(`${name}: ${blurred} سطح فيه blur`);
    await client.send("Emulation.setEmulatedMedia", { features: [] });
    await page.waitForTimeout(150);
    const back = await page.evaluate(() => document.documentElement.dataset.glass ?? null);
    if (back !== "on") fail(`${name}: الزجاج ما رجع بعد إلغاء التفضيل`);
    if (on === null && !blurred && back === "on") console.log(`✓ ${name}: صلب، ويرجع الزجاج بعد إلغائه`);
    await ctx.close();
  }
}

/** زمن الإطار أثناء تمرير مستمر، والمعالج مبطّأ 4 مرات */
async function perf() {
  for (const [phone, where] of [[false, "chat"], [false, "overview"], [true, "chat"], [true, "overview"]]) for (const glass of [false, true]) {
    let client;
    const { ctx, page } = await open({ theme: "dark", glass, phone, longChat: 120, cdp: async (c) => (client = c) });
    if (where === "overview") {
      if (!phone) await page.setViewportSize({ width: 1440, height: 600 });
      await go(page, phone ? LABELS.ar.home : LABELS.ar.overview);
    }
    await client.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    const times = await page.evaluate((sel) => new Promise((done) => {
      const el = document.querySelector(sel);
      const max = el.scrollHeight - el.clientHeight;
      const out = [];
      let last, i = 0;
      const step = (ts) => {
        if (last !== undefined) out.push(ts - last);
        last = ts;
        const p = (i % 120) / 60;
        el.scrollTop = max * Math.min(1, 1600 / Math.max(max, 1)) * (p < 1 ? p : 2 - p);
        if (++i <= 240) requestAnimationFrame(step);
        else done({ out, max });
      };
      requestAnimationFrame(step);
    }), where === "chat" ? ".chat-scroll" : ".sw-root main");
    const s = times.out.sort((a, b) => a - b);
    const at = (q) => s[Math.floor(s.length * q)].toFixed(1);
    console.log(`${phone ? "جوال" : "كمبيوتر"} ${where} زجاج ${glass ? "شغّال" : "مطفي"}: وسيط ${at(0.5)}ms، p95 ${at(0.95)}ms، أعلى ${s.at(-1).toFixed(1)}ms، فوق 25ms: ${s.filter((x) => x > 25).length}/${s.length} (مسافة التمرير ${times.max}px)`);
    await ctx.close();
  }
}

try {
  if (mode === "off") await shoot(path.resolve(args[1]), false);
  else if (mode === "perf") await perf();
  else {
    await shoot(path.join(webDir, "screenshots", "glass-theme"), true);
    await fallbacks();
  }
} finally {
  await browser.close();
  await server.close();
}
if (failures) console.log(`shots-glass-theme: ${failures} فحص فشل`);
process.exit(failures ? 1 : 0);
