// فحص هندسة الشريط العلوي بلا اختبارات: يحمّل المشاريع ومساحة العمل والمحادثات بثلاثة عروض
// ويتأكد من عدم تداخل الشعار والمجموعة الوسطى ومجموعة النهاية ومن ثبات موضع قرص التنقل.
// الاستخدام: node scripts/topbar-geometry.mjs [http://127.0.0.1:5317]
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const base = process.argv[2] ?? "http://127.0.0.1:5317";
const edge = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe"];
const port = 9333;
const bin = edge.find((p) => existsSync(p)) ?? edge[0];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const proc = spawn(bin, ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), "kc-geo-"))}`, "--no-first-run", "about:blank"], { stdio: "ignore" });
let ws;
try {
  let list;
  for (let i = 0; i < 50; i++) {
    try { list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); if (list.find((t) => t.type === "page")) break; } catch {}
    await sleep(200);
  }
  ws = new WebSocket(list.find((t) => t.type === "page").webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const pending = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); pending.get(d.id)?.(d); };
  const cmd = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  const evalJs = async (expr) => (await cmd("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;

  const probe = `(async()=>{
    for(let i=0;i<60 && !document.querySelector('.vx-topbar .vx-brand');i++) await new Promise(r=>setTimeout(r,100));
    await new Promise(r=>setTimeout(r,500));
    const q=s=>document.querySelector(s)?.getBoundingClientRect();
    const o=r=>r&&{l:r.left,r:r.right};
    return {brand:o(q('.vx-brand')),center:o(q('.vx-center')),nav:o(q('.vx-top-nav')),end:o(q('.vx-top-actions')),stacked:document.querySelector('.vx-topbar')?.hasAttribute('data-stacked')};
  })()`;
  const routes = { projects: "#/projects", workspace: "#/workspace/parallel", chats: "#/chats" };
  let fails = 0;
  const hit = (a, b) => a.l < b.r - 0.5 && b.l < a.r - 0.5;
  for (const w of [1440, 1366, 1280]) {
    const res = {};
    for (const [name, hash] of Object.entries(routes)) {
      await cmd("Emulation.setDeviceMetricsOverride", { width: w, height: 800, deviceScaleFactor: 1, mobile: false });
      await cmd("Page.navigate", { url: `${base}/${hash}` });
      await sleep(800);
      await evalJs(`location.hash=${JSON.stringify(hash)}`);
      res[name] = await evalJs(probe);
    }
    for (const [name, g] of Object.entries(res)) {
      const ok = g && g.brand && g.center && g.end && !hit(g.brand, g.center) && !hit(g.center, g.end) && !hit(g.brand, g.end);
      console.log(`${w} ${name} overlap: ${ok ? "pass" : "FAIL"}`);
      if (!ok) fails++;
    }
    const xs = Object.values(res).map((g) => g?.nav?.l?.toFixed(1));
    const same = xs.every((x) => x !== undefined && x === xs[0]);
    console.log(`${w} cluster-x same: ${same ? "pass" : "FAIL"}`);
    if (!same) fails++;
  }
  process.exitCode = fails ? 1 : 0;
} finally {
  try { ws?.close(); } catch {}
  proc.kill();
}
