import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionInfo } from "@kecode/shared";
import { needsWhy, SwToday, todayBoard } from "../src/seework/TodayPage";

const stubLang = (lang: "ar" | "en") => vi.stubGlobal("document", { documentElement: { lang, dir: lang === "en" ? "ltr" : "rtl", dataset: {} } });
afterEach(() => vi.unstubAllGlobals());

const now = new Date(2026, 11, 23, 15, 0).getTime();
const today = new Date(2026, 11, 23, 0, 0).getTime();
const usage = (tokens = 0) => ({ inputTokens: tokens, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 });
const sess = (id: string, extra: Partial<SessionInfo> = {}) =>
  ({ id, engine: "codex", status: "idle", lastActivity: today, createdAt: 1, cwd: "D:/shop", usage: usage(10), workspace: { mode: "direct", originalDir: "D:/shop", git: true }, ...extra }) as SessionInfo;
const ids = (list: SessionInfo[]) => list.map((s) => s.id);
const merged = { workspace: { mode: "worktree", originalDir: "D:/shop", git: true, state: "merged" } as SessionInfo["workspace"] };

describe("لوحة اليوم", () => {
  it("التقسيم: كل محادثة في مكان واحد، والأحدث أول", () => {
    const board = todayBoard([
      sess("approve", { status: "awaiting-approval" }),
      sess("answer", { status: "awaiting-answer", lastActivity: today + 5 }),
      sess("run", { status: "running" }),
      sess("checks", { checks: { startedAt: 1 } as unknown as SessionInfo["checks"] }),
      sess("limit", { limitHit: "cost", lastActivity: today + 1 }),
      sess("failed", { turnFailed: true, lastActivity: today }),
      sess("done"),
      sess("merged", { ...merged, status: "error", lastActivity: today + 9 }),
    ], now);
    expect(ids(board.needs)).toEqual(["answer", "limit", "approve", "failed"]);
    expect(ids(board.running)).toEqual(["run", "checks"]);
    expect(ids(board.finished)).toEqual(["merged", "done"]);
  });

  it("من أمس: الموافقات والشغّالة تبقى، والباقي يطلع من اللوحة", () => {
    const old = { lastActivity: today - 1 };
    const board = todayBoard([sess("a", { ...old, status: "awaiting-approval" }), sess("r", { ...old, status: "running" }), sess("e", { ...old, status: "error" }), sess("d", old)], now);
    expect({ needs: ids(board.needs), running: ids(board.running), finished: ids(board.finished) }).toEqual({ needs: ["a"], running: ["r"], finished: [] });
  });

  it("محادثة ما اشتغل فيها شي ما تنحسب خلصت، والمحرّك اللي ما يبلّغ عن التوكنات ينحسب بوقته", () => {
    expect(ids(todayBoard([sess("empty", { usage: usage() }), sess("timed", { usage: usage(), workMs: 5 })], now).finished)).toEqual(["timed"]);
  });

  it("السبب يطلع بلغة الواجهة، والمدموجة ما تنتظر شي", () => {
    stubLang("en");
    expect(needsWhy(sess("a", { status: "awaiting-approval" }))).toBe("Needs your approval");
    expect(needsWhy(sess("a", { limitHit: "time" }))).toBe("Stopped: reached the time limit");
    expect(needsWhy(sess("a", { status: "error", ...merged }))).toBeNull();
  });

  it("الصفحة: الأرقام والأسماء وتكلفة كل مشروع اليوم", () => {
    stubLang("en");
    vi.useFakeTimers({ now });
    const win = (turns: number, costUsd?: number) => ({ tokens: turns * 100, cacheReadTokens: 0, turns, ...(costUsd !== undefined ? { costUsd } : {}) });
    const page = (u: Parameters<typeof SwToday>[0]["usage"]) => renderToStaticMarkup(createElement(SwToday, {
      sessions: [sess("a", { status: "awaiting-approval" }), sess("d")],
      titleOf: (s) => `chat ${s.id}`,
      projectName: () => "My shop",
      usage: u,
      connected: true,
      send: () => true,
      onOpen: () => {},
    }));
    const html = page({ today: win(3, 1.25), projects: [
      { dir: "D:/idle", sessions: 1, today: win(0), week: win(4, 9) },
      { dir: "", sessions: 1, today: win(1), week: win(1) },
      { dir: "D:/shop", sessions: 1, today: win(2, 1.25), week: win(2, 1.25) },
    ] });
    expect(html).toContain("chat a");
    expect(html).toContain("Needs your approval");
    expect(html).toContain("Nothing is running now.");
    expect(html).toContain("$1.25");
    expect(html).toContain("Turns: 2 · Tokens: 200");
    expect(html).not.toContain("$9.00");
    // الأعلى تكلفة أول
    expect(html.indexOf("Turns: 2")).toBeLessThan(html.indexOf("Quick chats"));
    expect(page(null)).toContain("…");
    vi.useRealTimers();
  });
});
