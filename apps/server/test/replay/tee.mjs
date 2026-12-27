// يشغّل محرّكاً حقيقياً (أو وهمياً) ويمرّر stdio كما هو، ويسجّل كل سطر في الاتجاهين.
// الاستخدام: node tee.mjs <ملف-التسجيل> <verbatim|plain> <أمر> [وسائط...]
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const [out, mode, file, ...args] = process.argv.slice(2);
const child = spawn(file, args, { stdio: ["pipe", "pipe", "inherit"], windowsHide: true, windowsVerbatimArguments: mode === "verbatim" });
const log = (dir, line) => {
  try {
    appendFileSync(out, JSON.stringify({ [dir]: JSON.parse(line) }) + "\n");
  } catch {
    // سطر مو JSON: يوصل كما هو وما ينسجّل
  }
};
createInterface({ input: process.stdin }).on("line", (l) => (log("client", l), child.stdin.write(l + "\n"))).on("close", () => child.stdin.end());
createInterface({ input: child.stdout }).on("line", (l) => (log("agent", l), process.stdout.write(l + "\n")));
child.on("exit", (code) => process.exit(code ?? 1));
child.on("error", () => process.exit(1));
