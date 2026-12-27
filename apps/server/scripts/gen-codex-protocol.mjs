// يولّد أنواع بروتوكول codex app-server من الأداة الرسمية نفسها (codex app-server generate-ts)
// ويثبّت الإصدار اللي ولّدها. البروتوكول تجريبي ويتغير بين الإصدارات، فلا تعدّل الملفات المولّدة يدوياً:
// حدّث codex ثم شغّل `pnpm --filter @seework/server gen:codex-protocol` وراجع الفروق وحدّث MIN_CODEX_VERSION في codex.ts.
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/engines/codex-protocol");
// بدون shell: على ويندوز codex غالباً ملف .cmd، فنمرّره لـ cmd.exe بوسائط ثابتة
const run = (args) =>
  process.platform === "win32"
    ? execFileSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `codex ${args.join(" ")}`], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], windowsVerbatimArguments: true })
    : execFileSync("codex", args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

const version = run(["--version"]).match(/\d+\.\d+\.\d+/)?.[0];
if (!version) throw new Error("تعذّر معرفة إصدار codex");
// نمسح المحتوى (مو المجلد نفسه، ممكن يكون مفتوحاً في محرّر) حتى ما تبقى ملفات من إصدار قديم
mkdirSync(out, { recursive: true });
for (const n of readdirSync(out)) rmSync(path.join(out, n), { recursive: true, force: true });
run(["app-server", "generate-ts", "--out", `"${out}"`]);
// الملفات المولّدة تستورد بدون امتداد (.js)؛ نعاملها كـ commonjs حتى يقبلها TypeScript مع NodeNext. أنواع فقط، ما فيها كود يشتغل
writeFileSync(path.join(out, "package.json"), JSON.stringify({ type: "commonjs", codexVersion: version }, null, 2) + "\n");
console.log(`ولّدت أنواع البروتوكول من codex ${version} في ${out}`);
