import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AutomationRule, CiRun } from "@seework/shared";
import { AutomationsPanel, lastText } from "../src/seework/AutomationsPanel";
import { RunRow } from "../src/seework/ProjectGit";

const r = (over: Partial<AutomationRule> = {}): AutomationRule => ({ id: "1", event: "ci", engine: "codex", approvalMode: "partial", lang: "ar", perDay: 5, createdAt: 1, ...over });

describe("قواعد الأحداث", () => {
  it("آخر نتيجة: السبب والمطلوب من المستخدم", () => {
    expect(lastText(r())).toBeNull();
    expect(lastText(r({ last: { at: 1, result: "started" } }))).toMatchObject({ bad: false });
    expect(lastText(r({ last: { at: 1, result: "behind" } }))!.text).toContain("git pull");
    expect(lastText(r({ last: { at: 1, result: "limit" } }))!.text).toContain("5");
  });

  it("القائمة تعرض الحدث ومصدره، والرابط الغريب ما ينعرض", () => {
    const html = (url: string) => renderToStaticMarkup(<AutomationsPanel projects={[{ key: "p", name: "P", sessionId: "s", info: { dir: "d", at: 1, rules: [r({ paused: true, last: { at: 1, result: "started", source: { text: "CI: x", url } } })] } }]} engines={["codex"]} creating={false} off={false} send={vi.fn()} onOpenSession={vi.fn()} onCloseForm={vi.fn()} />);
    expect(html("https://github.com/o/r/actions/runs/1")).toContain('href="https://github.com/o/r/actions/runs/1"');
    expect(html("javascript:alert(1)")).not.toContain("javascript:");
    expect(html("https://github.com/x")).toContain("موقوفة");
  });

  it("«أصلحه» للفاشل بس، وبعد البدء يفتح المهام", () => {
    const run = (state: CiRun["state"], fix?: { busy?: boolean; error?: string }) => renderToStaticMarkup(<RunRow run={{ id: 1, workflow: "CI", title: "t", branch: "main", url: "https://github.com/o/r/actions/runs/1", at: "2030-01-01T00:00:00Z", state }} fix={fix} disabled={false} onFix={vi.fn()} />);
    expect(run("passed")).not.toContain("أصلحه");
    expect(run("failed")).toContain("أصلحه");
    expect(run("failed", {})).toContain("بدأت مهمة إصلاحه");
    expect(run("failed", { error: "سبب" })).toContain("سبب");
  });
});
