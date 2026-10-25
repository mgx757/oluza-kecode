// تشغيل الخادم والواجهة معاً للتطوير (pnpm dev).
//
// لماذا سكربت خاص بدل `pnpm -r --parallel run dev`؟ في ويندوز يمرّر pnpm للعمليات الفرعية مقبض stdin
// غريب النوع، وأول لمس لـ process.stdin (تفعله حزمة Claude SDK عند الاستيراد) يتجمّد للأبد:
// الخادم يعلق قبل startServer فلا يُكتب ملف الرمز ولا يُفتح المنفذ. هنا نحدد stdio صراحةً
// (stdin مغلق) ونشغّل node مباشرة بدون وسيط cmd/pnpm، فيسهل أيضاً إنهاء الشجرة كاملة بمعرّفها.
import { execFileSync, spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const apps = [
  { name: "server", cwd: "apps/server", script: "node_modules/tsx/dist/cli.mjs", args: ["watch", "src/index.ts"] },
  { name: "web", cwd: "apps/web", script: "node_modules/vite/bin/vite.js", args: [] },
];

const children = [];
let stopping = false;

// يقتل العملية وأبناءها فقط، بمعرّفها
function killTree(pid) {
  try {
    if (process.platform === "win32") execFileSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
    else process.kill(-pid, "SIGTERM");
  } catch {
    // العملية انتهت قبل القتل
  }
}

function stop(code) {
  if (stopping) return;
  stopping = true;
  for (const c of children) if (c.pid && c.exitCode === null) killTree(c.pid);
  process.exitCode = code;
  // لو علق شي نخرج بعد ثانيتين
  setTimeout(() => process.exit(code), 2000).unref();
}

// مخرجات كل تطبيق سطراً سطراً مع بادئة اسمه
function pipeLines(stream, out, prefix) {
  let rest = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    const lines = (rest + chunk).split(/\r?\n/);
    rest = lines.pop() ?? "";
    for (const l of lines) out.write(`${prefix} ${l}\n`);
  });
  stream.on("end", () => rest && out.write(`${prefix} ${rest}\n`));
}

for (const app of apps) {
  const child = spawn(process.execPath, [path.join(root, app.cwd, app.script), ...app.args], {
    cwd: path.join(root, app.cwd),
    // التطوير فقط: يتيح «تسجيل دخول Claude Code» كطريقة اتصال. أي نسخة توزَّع ما فيها هذا المتغيّر، فالمتاح مفتاح API بس
    env: app.name === "server" ? { ...process.env, KECODE_ALLOW_SUBSCRIPTION: "1" } : process.env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
    windowsHide: true,
  });
  children.push(child);
  const prefix = `[${app.name}]`;
  pipeLines(child.stdout, process.stdout, prefix);
  pipeLines(child.stderr, process.stderr, prefix);
  child.on("error", (err) => {
    console.error(`${prefix} تعذّر التشغيل: ${err.message}`);
    stop(1);
  });
  child.on("exit", (code, signal) => {
    if (stopping) return;
    console.error(`${prefix} توقّف (${signal ?? code}); أوقف الباقي.`);
    stop(code ?? 1);
  });
}

for (const sig of ["SIGINT", "SIGTERM", "SIGBREAK"]) process.on(sig, () => stop(0));
