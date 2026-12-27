/**
 * يسجّل محادثة قصيرة مع محرّك حقيقي على جهازك، ويحفظها لاختبارات Provider Replay (test/replay).
 * شغّله بعد ما يتحدّث المحرّك: لو تغيّر بروتوكوله يطلع الفرق في الاختبار بدون ما نستهلك من الاشتراك كل مرة.
 *
 * ينرسل طلب حقيقي للنموذج، فيستهلك من اشتراكك. المجلد مؤقت، والموافقات مرفوضة إلا مع --approve.
 * راجع الملف الناتج قبل ما تسوي له commit: الإخفاء تلقائي بس المستودع عام.
 *
 *   npx tsx scripts/record-engine.mts copilot 1.0.0 "Reply with the word ok" [--approve]
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Engine } from "@seework/shared";
import { acpAgent, acpLaunchSpec } from "../src/engines/acp-agents.js";
import { codexLaunchSpec } from "../src/engines/codex-rpc.js";
import { redactWire } from "../test/replay/redact.js";
import { converse, digest, readLines, REPLAY_DIR, teeLaunch, type Recording, type Wire } from "../test/replay/run.js";

const args = process.argv.slice(2);
const approve = args.includes("--approve");
const [engine, version, ...prompts] = args.filter((a) => a !== "--approve") as [Engine, string, ...string[]];
if (!engine || !version || !/^[\w.-]+$/.test(version) || !prompts.length) {
  console.error('Usage: record-engine.mts <engine> <version> "<prompt>" ["<prompt>"...] [--approve]');
  process.exit(2);
}
const spec = acpAgent(engine);
const real = engine === "codex" ? codexLaunchSpec() : spec ? acpLaunchSpec(spec) : null;
if (!real) {
  console.error(`${engine} is not installed, or it does not talk over stdio.`);
  process.exit(1);
}
const cwd = mkdtempSync(path.join(os.tmpdir(), "seework-record-"));
writeFileSync(path.join(cwd, "a.txt"), "hello\nworld\n");
// التسجيل الخام (قبل الإخفاء) يبقى في مجلد مؤقت على الجهاز بس
const raw = path.join(mkdtempSync(path.join(os.tmpdir(), "seework-record-raw-")), "wire.jsonl");
const events = await converse({ engine, launch: teeLaunch(raw, real), cwd, prompts, approve, ms: 55_000 });
const recording: Recording = { engine, source: `${engine} ${version} (تسجيل حقيقي، بعد إخفاء المسارات والبريد ومعرّفات الحساب)`, prompts, approve, expect: digest(events, cwd), wire: redactWire(readLines(raw) as Wire, cwd) };
const file = path.join(REPLAY_DIR, "recordings", `${engine}-${version}.json`);
writeFileSync(file, JSON.stringify(recording, null, 2) + "\n");
console.log(`Saved ${file}\n${recording.expect.join("\n")}`);
