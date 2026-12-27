import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Logger, setLogger, type LogRecord } from "../src/log.js";
import { SessionStore } from "../src/store.js";

const dirs: string[] = [];
afterEach(() => {
  setLogger(null);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("سجل الجلسة: أحداث من نسخ أقدم", () => {
  it("نوع حدث انشال (command-result) يتجاهل بدون تحذير «سطر تالف»، والسطر التالف فعلاً يبقى تحذير", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "seework-store-"));
    const logDir = mkdtempSync(path.join(os.tmpdir(), "seework-store-log-"));
    dirs.push(dir, logDir);
    setLogger(new Logger({ dir: logDir, level: "debug", console: false }));
    const id = "61d49ad5-70b7-4670-9530-9002e89073bf";
    writeFileSync(
      path.join(dir, `${id}.jsonl`),
      [
        JSON.stringify({ ts: 1, type: "user-text", text: "hi" }),
        JSON.stringify({ ts: 2, type: "command-result", id: "x", tool: "PowerShell", command: "Get-Item" }),
        "{\"ts\":3,\"type\":\"assistant-te",
        JSON.stringify({ ts: 4, type: "assistant-text", text: "ok" }),
      ].join("\n") + "\n",
    );
    const events = new SessionStore(dir).readEvents(id);
    expect(events.map((e) => e.type)).toEqual(["user-text", "assistant-text"]);
    const records = readdirSync(logDir).flatMap((n) => readFileSync(path.join(logDir, n), "utf8").split("\n").filter(Boolean)).map((l) => JSON.parse(l) as LogRecord);
    const warns = records.filter((r) => r.level === "warn");
    expect(warns).toHaveLength(1);
    expect(warns[0].data).toMatchObject({ line: 3 });
  });
});
