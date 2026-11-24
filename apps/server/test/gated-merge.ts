import { execFileSync } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ClientCommand, ServerEvent } from "@seework/shared";

/** عميل الاختبار: يرسل أمراً وينتظر حدثاً من نوع معيّن */
export interface Asker {
  ask<T extends ServerEvent["type"]>(cmd: ClientCommand, t: T): Promise<Extract<ServerEvent, { type: T }>>;
}

/** اعتماد الـ diff الحالي للجلسة (بدون فحوص إلزامية)؛ يرجع بصمته */
export async function approveDiff(c: Asker, sessionId: string): Promise<string> {
  const rv = await c.ask({ type: "review-get", sessionId }, "review");
  await c.ask({ type: "review-decide", sessionId, decision: "approved", note: "تمام", diffHash: rv.diffHash! }, "review");
  return rv.diffHash!;
}

/** الدمج الوحيد المسموح: اعتماد ثم خطة ثم merge-start (نفس المسار الخاضع للبوابة). target بدون = فرع البداية */
export async function gatedMerge(c: Asker, sessionId: string, target?: string) {
  const diffHash = await approveDiff(c, sessionId);
  const plan = (await c.ask({ type: "merge-plan", sessionId, ...(target ? { target } : {}) }, "merge-plan")).plan;
  const cmd: ClientCommand = { type: "merge-start", sessionId, target: plan.target ?? "", targetHead: plan.targetHead ?? "", diffHash };
  return { cmd, plan, diffHash, result: () => c.ask(cmd, "merge-result") };
}

/** hook يبطّئ الـ commit (commit-msg) حتى تظهر حالة «جاري الدمج» وقتاً كافياً للاختبار */
export function slowCommitHook(repo: string, seconds = 1) {
  const file = path.join(path.resolve(repo, execFileSync("git", ["rev-parse", "--git-common-dir"], { cwd: repo, encoding: "utf8", timeout: 20_000 }).trim()), "hooks", "commit-msg");
  writeFileSync(file, `#!/bin/sh\nsleep ${seconds}\n`);
  chmodSync(file, 0o755);
}
