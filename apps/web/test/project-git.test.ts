import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ClientCommand, GitOverview, GitPull, SessionInfo } from "@seework/shared";
import { gitStore, joinLog } from "../src/seework/gitStore";
import { ProjectGit } from "../src/seework/ProjectGit";

const row = (n: number) => ({ sha: String(n).repeat(40).slice(0, 40), subject: `c${n}`, author: "Sara", at: 1 });
const view = (over: Partial<GitOverview> = {}): GitOverview => ({ branch: "main", files: [], fileCount: 0, commits: [], more: false, ...over });
const html = (id: string, chats: SessionInfo[] = []) => renderToStaticMarkup(createElement(ProjectGit, { sessionId: id, connected: true, chats, send: () => true, onOpenChat: () => {} }));
const pull = (over: Partial<GitPull>): GitPull => ({ number: 1, title: "Fix", url: "https://github.com/o/r/pull/1", author: "sam", head: "seework/12345678", base: "main", state: "open", updatedAt: "2026-12-01T00:00:00Z", ...over });

describe("تبويب Git", () => {
  it("الفرع والمقدار اللي ما انرفع والتغييرات والسجل", () => {
    expect(html("a")).toContain("جارٍ قراءة المستودع");
    gitStore.handle({ type: "git-overview", sessionId: "a", skip: 0, overview: view({ upstream: "origin/main", ahead: 2, behind: 1, fileCount: 302, files: [{ path: "src/a.ts", status: "modified" }], commits: [{ ...row(1), unpushed: true, refs: ["tag: v1"] }], more: true }) });
    const out = html("a");
    for (const t of ["لم يُرفع: 2", "origin/main</bdi>: 1", "(302)", "src/a.ts", "و301 ملف غيرها", ">c1<", ">v1<", "1111111", "أقدم", "غير مربوط بمستودع"]) expect(out).toContain(t);
  });

  it("سبب الفشل يطلع، والبيانات القديمة تبقى لو فشل الجلب بس", () => {
    gitStore.handle({ type: "git-overview", sessionId: "b", skip: 0, error: "المجلد ليس مستودع git." });
    expect(html("b")).toContain("ليس مستودع git");
    gitStore.handle({ type: "git-overview", sessionId: "b", skip: 0, overview: view({ commits: [row(1)] }), fetchError: "no network" });
    expect(html("b")).toMatch(/no network[\s\S]*c1/);
  });

  it("الطلبات: حالتها وفحوصها، ومحادثتها لو من SeeWork، والمندمج بدون فحوصه", () => {
    gitStore.handle({ type: "git-overview", sessionId: "c", skip: 0, overview: view({ repo: "o/r" }) });
    gitStore.handle({ type: "git-pulls", sessionId: "c", all: false, pulls: [pull({ checks: "failed", review: "waiting", conflicts: true })] });
    const chat = { id: "s1", status: "idle", workspace: { branch: "seework/12345678" } } as unknown as SessionInfo;
    const out = html("c", [chat]);
    for (const t of ["يوجد فحص فشل", "ينتظر مراجعة", "يوجد تعارض", "افتح المحادثة", 'href="https://github.com/o/r/pull/1"', "#1"]) expect(out).toContain(t);
    expect(html("c")).not.toContain("افتح المحادثة");
    gitStore.handle({ type: "git-pulls", sessionId: "c", all: false, pulls: [pull({ state: "merged", checks: "failed" })] });
    expect(html("c")).toContain("دُمج");
    expect(html("c")).not.toContain("يوجد فحص فشل");
  });

  it("السجل: «أقدم» يكمّل، والتحديث يحافظ على الصفحات المفتوحة، والتاريخ الجديد كلياً يبدأ من أوله", () => {
    const old = view({ commits: [row(2), row(1)], more: true });
    const older = joinLog(old, view({ commits: [row(1), row(0)] }), 1);
    expect([older.commits.map((c) => c.subject), older.more]).toEqual([["c2", "c1", "c0"], false]);
    expect(joinLog(older, view({ commits: [row(0)] }), 1)).toBe(older);
    // انضاف commit بين الطلبين، فالصفحة تراجعت سطر: بدون تكرار
    expect(joinLog(old, view({ commits: [row(2), row(1), row(0)] }), 1).commits.map((c) => c.subject)).toEqual(["c2", "c1", "c0"]);
    // انرفع اللي في الصفحة الثانية وانتقل الفرع
    const pushed = joinLog(view({ commits: [row(2), { ...row(1), unpushed: true as const, refs: ["main", "v1"] }] }), view({ commits: [{ ...row(3), refs: ["main"] }, row(2)] }), 0);
    expect(pushed.commits.at(-1)).toEqual({ ...row(1), refs: ["v1"] });
    const fresh = joinLog(older, view({ commits: [row(3), row(2)], more: true, ahead: 1 }), 0);
    expect([fresh.commits.map((c) => c.subject), fresh.more, fresh.ahead]).toEqual([["c3", "c2", "c1", "c0"], false, 1]);
    expect(joinLog(older, view({ commits: [row(9)] }), 0).commits).toHaveLength(1);
  });

  it("طلب ما انرسل (بدون اتصال) ما يعلّق «جاري»", () => {
    const sent: ClientCommand[] = [];
    gitStore.ask(() => false, { type: "git-overview", sessionId: "d" });
    expect(gitStore.get("d").overview).toBeUndefined();
    gitStore.ask((c) => void sent.push(c), { type: "git-overview", sessionId: "d" });
    expect(gitStore.get("d").overview).toEqual({ busy: true });
    gitStore.handle({ type: "git-overview", sessionId: "d", skip: 0, overview: view() });
    expect(gitStore.get("d").overview?.busy).toBeUndefined();
  });
});
