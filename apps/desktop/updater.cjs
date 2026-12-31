// تحديث SeeWork من داخله: ينزّل SeeWork-Setup.exe من مستودع الإصدارات، ويتحقق منه، ويشغّله بعد ما يطلع التطبيق.
// الواجهة ترسل رقم الإصدار وبصمته بس، والرابط يتركّب هنا. ما ينزل ملف إلا لو رقمه وبصمته موقّعين بمفتاح SeeWork
// (السري في مستودع الإصدارات بس)، وما يتشغّل إلا لو طابق بصمته. ولو النسخة الحالية عليها شهادة ويندوز لازم الجديدة بنفس الموقّع.
const { execFile, spawn } = require("node:child_process");
const { createHash, createPublicKey, verify: verifySignature } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { downloadDelta } = require("./update-delta.cjs");

const RELEASES_REPO = "mgx757/seework-releases";
// نفس صيغ العلامات في scripts/release-notes.mjs
const VERSION = /^\d+\.\d+\.\d+(?:-(?:beta|rc)\.\d+)?$/;
const SHA256 = /^[0-9a-f]{64}$/;
/** الجزء العام من مفتاح التحديثات (Ed25519). تغييره يقطع التحديث عن كل النسخ المثبّتة */
const UPDATE_KEY = "MCowBQYDK2VwAyEA3JIkziZqN3oiF7EwLXcYiPCjveFgA354QWJ0MyhaPgE=";
/** اللي ينوقّع: الرقم مع البصمة، فتوقيع إصدار ما يصلح لغيره */
const updateMessage = (version, sha256) => Buffer.from(`seework-update\n${version}\n${sha256}`);
const MAX_BYTES = 1024 * 1024 * 1024;
/** ما وصل شي لهذي المدة: نوقف التنزيل */
const IDLE_MS = 60_000;

const installerUrl = (version) => `https://github.com/${RELEASES_REPO}/releases/download/v${version}/SeeWork-Setup.exe`;

function isNewer(version, current) {
  // [x, y, z, درجة، رقم]: beta ثم rc ثم النهائي، فـ 1.0.0 أحدث من 1.0.0-beta.10، وهو أحدث من beta.9
  const parts = (v) => {
    const m = /^(\d+)\.(\d+)\.(\d+)(?:-([a-z]+)\.?(\d+)?)?/.exec(v) ?? [];
    return [Number(m[1] ?? 0), Number(m[2] ?? 0), Number(m[3] ?? 0), !m[4] ? 2 : m[4] === "rc" ? 1 : 0, Number(m[5] ?? 0)];
  };
  const [a, b] = [parts(version), parts(current)];
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

/** توقيع Authenticode لملف: الحالة والموقّع. المسار يمر بمتغيّر بيئة، فما ينقرأ كأمر */
function readSignature(file) {
  const exe = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const env = { ...process.env, SEEWORK_VERIFY_FILE: file };
  // PowerShell 7 يورّث مسار وحداته، ونسخة ويندوز ما تقدر تحمّلها
  for (const key of Object.keys(env)) if (key.toLowerCase() === "psmodulepath") delete env[key];
  const script =
    "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; $s=Get-AuthenticodeSignature -LiteralPath $env:SEEWORK_VERIFY_FILE; " +
    "@{ status=[string]$s.Status; subject=[string]$s.SignerCertificate.Subject; timestamped=[bool]$s.TimeStamperCertificate } | ConvertTo-Json -Compress";
  return new Promise((resolve, reject) => {
    execFile(exe, ["-NoProfile", "-NonInteractive", "-Command", script], { env, windowsHide: true, timeout: 60_000 }, (err, stdout) => {
      if (err) return reject(err);
      try {
        resolve(JSON.parse(stdout));
      } catch (e) {
        reject(e);
      }
    });
  });
}

function hashFile(file) {
  return new Promise((resolve, reject) => {
    const h = createHash("sha256");
    fs.createReadStream(file).on("error", reject).on("data", (d) => h.update(d)).on("end", () => resolve(h.digest("hex")));
  });
}

/**
 * --updated: المثبّت يستخدم نفس مجلد التثبيت بدون أسئلة، ويعرض نافذة التقدّم بس، ثم يفتح SeeWork (apps/desktop/installer.nsh).
 * نسخة مثبّتة لكل المستخدمين تتحدّث بصمت مثل أول: نافذتها تحتاج صلاحية المدير
 */
function installArgs(exe, env = process.env) {
  const inside = (folder) => !!folder && path.win32.resolve(exe).toLowerCase().startsWith(path.win32.resolve(folder).toLowerCase() + "\\");
  const everyone = [env.ProgramFiles, env["ProgramFiles(x86)"], env.ProgramW6432].some(inside);
  return everyone ? ["--updated", "/S", "--force-run"] : ["--updated", "/currentuser"];
}

/** سبب معروف يوصل الواجهة برمزه: network | size | checksum | signature | publisher | unsupported | disk */
class UpdateError extends Error {
  constructor(code, detail) {
    super(detail ? `${code}: ${detail}` : code);
    this.code = code;
  }
}

/**
 * الحالة: { phase: "idle" | "downloading" | "verifying" | "ready" | "installing" | "error", version?, received?, total?, error? }
 * supported = نسخة مثبّتة على ويندوز (نسخة التطوير ما تنحدّث من هنا)
 */
function createUpdater({ supported, currentVersion, currentExe, dir, quit, onState = () => {}, fetch = globalThis.fetch, publicKey = UPDATE_KEY, signature = readSignature, run = spawn, idleMs = IDLE_MS, maxBytes = MAX_BYTES }) {
  let state = { phase: "idle" };
  let abort = null;
  let ready = null; // { file, version, sha256 }
  let launch = null;
  const set = (next) => {
    state = next;
    onState(state);
    return state;
  };
  const installerFile = (version) => `SeeWork-Setup-${version}.exe`;
  // مثبّت النسخة الحالية يبقى (حوالي 260 ميجا): التحديث الجاي ينزّل الفرق عنه بس. الاسم الثاني من نسخ قبل beta.28
  const bases = [installerFile(currentVersion), "SeeWork-Setup.exe"];
  // بقايا تنزيل سابق؛ لو المثبّت لسه شغّال يبقى للمرة الجاية
  const clean = () => {
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      /* ما فيه مجلد */
    }
    for (const name of names) {
      if (bases.includes(name)) continue;
      try {
        fs.rmSync(path.join(dir, name), { recursive: true, force: true });
      } catch {
        /* مقفول */
      }
    }
  };
  if (supported) clean();

  /** توقيع SeeWork على رقم الإصدار وبصمته، من الملف المنشور جنب المثبّت */
  async function approved(version, sha256, signal) {
    const res = await fetch(`${installerUrl(version)}.sig`, { redirect: "follow", signal });
    if (res.status === 404) throw new UpdateError("signature", "missing");
    if (!res.ok) throw new UpdateError("network", `HTTP ${res.status}`);
    const sig = (await res.text()).trim();
    const key = createPublicKey({ key: Buffer.from(publicKey, "base64"), format: "der", type: "spki" });
    if (!/^[A-Za-z0-9+/]{86}==$/.test(sig) || !verifySignature(null, updateMessage(version, sha256), key, Buffer.from(sig, "base64"))) throw new UpdateError("signature", "invalid");
  }

  async function verify(file, sha256) {
    if ((await hashFile(file)) !== sha256) throw new UpdateError("checksum");
    const read = (f) => signature(f).catch((err) => {
      throw new UpdateError("signature", err.message);
    });
    const mine = await read(currentExe);
    if (mine.status === "NotSigned") return;
    const next = await read(file);
    if (next.status !== "Valid" || !next.subject || !next.timestamped) throw new UpdateError("signature", next.status);
    if (mine.subject !== next.subject) throw new UpdateError("publisher");
  }

  async function save(res, file, version, signal, touch) {
    const total = Number(res.headers.get("content-length")) || 0;
    if (total > maxBytes) throw new UpdateError("size");
    const out = await fs.promises.open(file, "w");
    try {
      let received = 0;
      let shown = 0;
      for await (const chunk of res.body) {
        signal.throwIfAborted();
        touch();
        received += chunk.length;
        if (received > maxBytes) throw new UpdateError("size");
        await out.writeFile(chunk).catch((err) => {
          throw new UpdateError("disk", err.message);
        });
        if (Date.now() - shown > 250) {
          shown = Date.now();
          set({ phase: "downloading", version, received, total });
        }
      }
      if (total && received !== total) throw new UpdateError("network", "incomplete");
    } finally {
      await out.close();
    }
  }

  /** الفرق عن مثبّت النسخة الحالية. false = ما نفع لأي سبب، فينزل الملف كامل */
  async function saveDelta(file, version, sha256, signal, touch) {
    const base = bases.map((name) => path.join(dir, name)).find((f) => fs.existsSync(f));
    if (!base) return false;
    try {
      let shown = 0;
      const onProgress = (received, total) => {
        if (Date.now() - shown <= 250) return;
        shown = Date.now();
        set({ phase: "downloading", version, received, total });
      };
      await downloadDelta({ url: installerUrl(version), baseUrl: installerUrl(currentVersion), base, file, fetch, signal, maxBytes, touch, onProgress });
      if ((await hashFile(file)) !== sha256) throw new Error("checksum");
      return true;
    } catch (err) {
      signal.throwIfAborted();
      console.warn("لم يُنزَّل فرق التحديث، لذا سيُنزَّل كاملاً:", err?.message);
      return false;
    }
  }

  async function download(request) {
    const version = String(request?.version ?? "");
    const sha256 = String(request?.sha256 ?? "").toLowerCase();
    if (!supported || !VERSION.test(version) || !isNewer(version, currentVersion)) return set({ phase: "error", error: "unsupported" });
    if (!SHA256.test(sha256)) return set({ phase: "error", version, error: "checksum" });
    if (abort || launch) return state;
    if (ready?.version === version && ready.sha256 === sha256) return set({ phase: "ready", version });
    const control = (abort = new AbortController());
    let stalled = false;
    let timer;
    const touch = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        stalled = true;
        control.abort();
      }, idleMs);
    };
    const file = path.join(dir, installerFile(version));
    ready = null;
    set({ phase: "downloading", version, received: 0, total: 0 });
    try {
      clean();
      fs.mkdirSync(dir, { recursive: true });
      touch();
      await approved(version, sha256, control.signal);
      touch();
      if (!(await saveDelta(file, version, sha256, control.signal, touch))) {
        touch();
        set({ phase: "downloading", version, received: 0, total: 0 });
        const res = await fetch(installerUrl(version), { redirect: "follow", signal: control.signal });
        if (!res.ok || !res.body) throw new UpdateError("network", `HTTP ${res.status}`);
        await save(res, file, version, control.signal, touch);
      }
      clearTimeout(timer);
      set({ phase: "verifying", version });
      await verify(file, sha256);
      control.signal.throwIfAborted();
      ready = { file, version, sha256 };
      return set({ phase: "ready", version });
    } catch (err) {
      clean();
      if (control.signal.aborted && !stalled) return set({ phase: "idle" });
      console.error("تعذّر تنزيل التحديث", err);
      return set({ phase: "error", version, error: err instanceof UpdateError ? err.code : err?.code && /^E(NOSPC|ACCES|PERM|ROFS)/.test(err.code) ? "disk" : "network" });
    } finally {
      clearTimeout(timer);
      abort = null;
    }
  }

  /** يعيد التحقق من الملف (ممكن تغيّر من بعد التنزيل) ثم يطلع؛ المثبّت يبدأ في launchPending بعد ما يوقف الخادم */
  async function install() {
    if (!ready || launch) return state;
    const { file, version, sha256 } = ready;
    launch = file;
    set({ phase: "installing", version });
    try {
      await verify(file, sha256);
    } catch (err) {
      launch = ready = null;
      clean();
      return set({ phase: "error", version, error: err instanceof UpdateError ? err.code : "disk" });
    }
    quit();
    return state;
  }

  return {
    state: () => state,
    download,
    install,
    cancel: () => abort?.abort(),
    /** ينادى مع حدث quit */
    launchPending() {
      if (!launch) return false;
      const child = run(launch, installArgs(currentExe), { detached: true, stdio: "ignore" });
      child.on?.("error", (err) => console.error("تعذّر تشغيل المثبّت", err));
      child.unref?.();
      return true;
    },
  };
}

module.exports = { UPDATE_KEY, createUpdater, installArgs, installerUrl, isNewer, readSignature, updateMessage };
