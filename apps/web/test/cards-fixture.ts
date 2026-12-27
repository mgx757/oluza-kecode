import { createElement } from "react";
import type { ServerEvent } from "@seework/shared";
import { FeedEntry } from "../src/Chat";
import { DelegationBlock, DelegationRequestCard } from "../src/Delegation";
import { PlanCard } from "../src/PlanCard";
import { emptyState, reducer, type FeedItem, type State } from "../src/useServer";

/** بطاقات السؤال والخطة والتفويض ببيانات فيها عربي وإنجليزي طويل وكود (seework-cards*.test.ts) */
export const S = "s";
export const run = (events: ServerEvent[], from: State = emptyState()) => events.reduce((s, event) => reducer(s, { type: "event", event }), from);
export const longEn = "Normalize every incoming path with path.resolve(root, target) and reject anything that escapes node_modules/.pnpm/some-very-long-package-name@1.2.3/node_modules.";

const questionItem = (state?: "answered") => {
  const events: ServerEvent[] = [
    { type: "question-request", sessionId: S, id: "q1", questions: [
      { header: "النطاق", question: `وين أطبّق التحقق؟ ${longEn}`, multiSelect: false, options: [{ label: "src/ فقط", description: "كود التطبيق بس" }, { label: "All packages", description: "" }] },
      { header: "Tests", question: "أي اختبارات؟", multiSelect: true, options: [{ label: "symlinks", description: "" }, { label: "..", description: "" }] },
    ] },
  ];
  if (state === "answered") events.push({ type: "approval-resolved", sessionId: S, id: "q1", approved: true, answers: { [`وين أطبّق التحقق؟ ${longEn}`]: "src/ فقط", "أي اختبارات؟": "symlinks" } } as ServerEvent);
  return run(events).feeds[S]![0] as Extract<FeedItem, { kind: "question" }>;
};
const delegationRequest = () =>
  run([{ type: "delegation-request", sessionId: S, id: "dq1", from: "claude-code", engine: "codex", mode: "execute", task: `نفّذ الخطوة ٢: ${longEn}\n\n\`\`\`sh\npnpm test\n\`\`\`` }]).feeds[S]![0] as Extract<FeedItem, { kind: "delegation-request" }>;
const delegationDone = () => {
  const feed = run([
    { type: "delegation-start", sessionId: S, id: "d1", engine: "codex", mode: "review", source: "ui", task: "راجع التغييرات", by: "claude-code" },
    { type: "delegation-result", sessionId: S, id: "d1", engine: "codex", mode: "review", ok: true, text: "التغيير سليم", files: ["a.ts"], commands: ["pnpm test"], durationMs: 61_000 },
  ]).feeds[S]!;
  return feed.find((it) => it.kind === "delegation") as Extract<FeedItem, { kind: "delegation" }>;
};
export const plan = { id: "p1", text: `١. تطبيع المسارات\n٢. ${longEn}\n\n\`\`\`ts\nexport const x = 1;\n\`\`\`` };

export const cards = {
  question: () => createElement(FeedEntry, { item: questionItem(), sessionId: S, send: () => true }),
  questionAnswered: () => createElement(FeedEntry, { item: questionItem("answered"), sessionId: S, send: () => true }),
  plan: () => createElement(PlanCard, { plan, sessionId: S, disabled: false, send: () => {}, onSplit: () => {}, delegateEngines: ["codex", "grok"] }),
  delegationRequest: () => createElement(DelegationRequestCard, { item: delegationRequest(), sessionId: S, send: () => true }),
  delegationBlock: () => createElement(DelegationBlock, { item: delegationDone(), items: [], sessionId: S, send: () => true, renderBlock: () => null }),
};

