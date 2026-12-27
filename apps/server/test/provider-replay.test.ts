import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removeLater } from "./removeLater.js";
import { redactWire } from "./replay/redact.js";
import { converse, digest, playerLaunch, readLines, REPLAY_DIR, teeLaunch, type Recording, type Wire } from "./replay/run.js";

// رسائل محرّكات مسجّلة تنعاد على المحوّل الحقيقي: لو تغيّر المحوّل أو تحدّث التسجيل، يطلع الفرق هنا بدون تشغيل محرّك
const DIR = path.join(REPLAY_DIR, "recordings");
const FAKE_ACP = path.join(REPLAY_DIR, "..", "fake-acp", "fake-acp.mjs");

let cwd: string;
let tmp: string;
beforeEach(() => {
  cwd = mkdtempSync(path.join(os.tmpdir(), "seework-replay-"));
  tmp = mkdtempSync(path.join(os.tmpdir(), "seework-replay-log-"));
  writeFileSync(path.join(cwd, "a.txt"), "hello\nworld\n");
});
afterEach(() => removeLater(cwd, tmp));

/** يعيد تسجيلاً ويرجّع اللي طلع للمستخدم، والطلبات اللي أرسلها SeeWork وما هي في التسجيل */
async function replay(fixture: string, r: Recording) {
  const log = path.join(tmp, "player.jsonl");
  const events = await converse({ engine: r.engine, launch: playerLaunch(fixture, cwd, log), cwd, prompts: r.prompts, approve: r.approve });
  const got = readLines<{ got: string; known: boolean; params?: any; result?: any }>(log);
  return { shown: digest(events, cwd), got, unknown: got.filter((g) => !g.known).map((g) => g.got) };
}

describe("Provider Replay: تسجيلات المحرّكات", () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith(".json"));
  it.each(files)("%s يطلع منه نفس المحادثة", async (file) => {
    const fixture = path.join(DIR, file);
    const r = JSON.parse(readFileSync(fixture, "utf8")) as Recording;
    const { shown, unknown } = await replay(fixture, r);
    expect(shown).toEqual(r.expect);
    expect(unknown).toEqual([]);
  });

  it("التسجيل نفسه: محادثة مع وكيل وهمي تنسجّل وتنعاد بنفس النتيجة، والموافقة توصل للمحرّك", async () => {
    const wireFile = path.join(tmp, "wire.jsonl");
    const live = await converse({ engine: "cursor", launch: teeLaunch(wireFile, { file: process.execPath, args: [FAKE_ACP, path.join(tmp, "fake.jsonl")] }), cwd, prompts: ["hello", "edit"], approve: true });
    const wire = redactWire(readLines(wireFile) as Wire, cwd);
    expect(JSON.stringify(wire)).not.toContain(path.basename(cwd));
    const expected = digest(live, cwd);
    expect(expected).toContain("ask edit: a.txt");
    writeFileSync(path.join(cwd, "a.txt"), "hello\nworld\n");
    const fixture = path.join(tmp, "recording.json");
    const r: Recording = { engine: "cursor", source: "fake", prompts: ["hello", "edit"], approve: true, wire, expect: expected };
    writeFileSync(fixture, JSON.stringify(r));
    const { shown, got } = await replay(fixture, r);
    expect(shown).toEqual(expected);
    expect(got.some((g) => g.result?.outcome?.outcome === "selected")).toBe(true);
  });

  it("الإخفاء: البريد والمسارات ومعرّفات الحساب ما تنحفظ", () => {
    const wire: Wire = [{ agent: { result: { email: "me@real.com", accountId: "acc_1", note: `see ${path.join(cwd, "a.txt")} or ask me@real.com`, home: os.homedir() } } }];
    expect(redactWire(wire, cwd)).toEqual([{ agent: { result: { email: "user@example.com", accountId: "redacted", note: `see {{CWD}}${path.sep}a.txt or ask user@example.com`, home: "{{HOME}}" } } }]);
  });
});
