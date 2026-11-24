import { describe, expect, it } from "vitest";
import type { ProjectEntry, SessionInfo } from "@seework/shared";
import { agoLabel, filterEntries, gitSummary, liveCounts, pendingOf } from "../src/projectsModel";
import type { FeedItem } from "../src/useServer";

const entry = (name: string, source: ProjectEntry["source"], dir = `C:/p/${name}`): ProjectEntry => ({ key: name, dir, name, addedAt: 0, source, git: null, openTasks: 0, exists: true });
const sess = (id: string, dir: string, status: SessionInfo["status"], engine: SessionInfo["engine"] = "claude-code"): SessionInfo =>
  ({ id, cwd: dir + "/.wt", engine, status, workspace: { mode: "worktree", originalDir: dir, git: true } }) as unknown as SessionInfo;
const pend = (key: string, kind: "edit" | "request" | "question" = "edit", state = "pending") => ({ kind, key, state }) as unknown as FeedItem;

describe("الفلتر والبحث", () => {
  const all = [entry("Alpha", "github"), entry("beta", "local"), entry("Gamma", "git")];
  it("فلتر المصدر", () => {
    expect(filterEntries(all, "github", "").map((p) => p.name)).toEqual(["Alpha"]);
    expect(filterEntries(all, "local", "").map((p) => p.name)).toEqual(["beta"]);
    expect(filterEntries(all, "all", "")).toHaveLength(3);
  });
  it("البحث بالاسم بدون حساسية حالة، ويجمع مع الفلتر", () => {
    expect(filterEntries(all, "all", " ALP ").map((p) => p.name)).toEqual(["Alpha"]);
    expect(filterEntries(all, "local", "alp")).toEqual([]);
  });
});

describe("العدّادات الحيّة", () => {
  it("الطلبات المعلّقة (موافقات/صلاحيات/أسئلة) فقط من سجل الجلسة", () => {
    const s = sess("a", "C:/p/x", "idle");
    expect(pendingOf(s, [pend("1"), pend("2", "request"), pend("3", "question"), pend("4", "edit", "approved")])).toBe(3);
    expect(pendingOf(s, [])).toBe(0);
  });
  it("حالة تنتظر بدون سجل محمّل = طلب واحد", () => {
    expect(pendingOf(sess("a", "C:/p/x", "awaiting-approval"), undefined)).toBe(1);
  });
  it("تجميع حسب المشروع (حتى لو اختلف شكل المسار) وحسب المحرّك، وتجاهل الجلسات المنقطعة", () => {
    const sessions = [sess("a", "C:\\p\\x", "running"), sess("b", "C:/p/x/", "awaiting-answer", "codex"), sess("c", "C:/p/x", "running", "codex"), sess("d", "C:/p/other", "running"), sess("e", "C:/p/x", "idle")];
    const c = liveCounts({ dir: "C:/p/x" }, sessions, { a: [pend("1")], b: [] }, { c: true });
    expect(c.pending).toBe(2);
    expect(c.agents).toEqual({ "claude-code": 1, codex: 1 });
    expect(c.sessionCount).toBe(4);
  });
  it("تتحدّث بتغيّر الجلسات (حي)", () => {
    const before = liveCounts({ dir: "C:/p/x" }, [sess("a", "C:/p/x", "running")], {});
    const after = liveCounts({ dir: "C:/p/x" }, [sess("a", "C:/p/x", "awaiting-approval")], { a: [pend("1")] });
    expect([before.pending, after.pending]).toEqual([0, 1]);
  });
});

describe("حالة git للبطاقة", () => {
  const g = (git: ProjectEntry["git"]) => gitSummary({ ...entry("x", "local"), git });
  it("غير معروف / ليس مستودعاً / خطأ", () => {
    expect(g(null).state).toBe("unknown");
    expect(g({ isRepo: false, checkedAt: 1 }).state).toBe("notRepo");
    expect(g({ isRepo: true, error: "timeout", checkedAt: 1 }).state).toBe("error");
  });
  it("نظيف / متغيّر + متقدم ومتأخر", () => {
    expect(g({ isRepo: true, changed: 0, checkedAt: 1 })).toMatchObject({ state: "ok", clean: true, sync: "" });
    expect(g({ isRepo: true, changed: 4, hasUpstream: true, ahead: 2, behind: 1, checkedAt: 1 })).toMatchObject({ clean: false, changed: 4, sync: "↑2 ↓1" });
    expect(g({ isRepo: true, changed: 0, hasUpstream: true, ahead: 0, behind: 0, checkedAt: 1 }).sync).toBe("متزامن");
  });
});

describe("الوقت النسبي", () => {
  const now = 1_000_000_000_000;
  it("وحدات عربية", () => {
    expect(agoLabel(now - 5_000, now)).toBe("قبل لحظات");
    expect(agoLabel(now - 5 * 60_000, now)).toBe("قبل 5 دقيقة");
    expect(agoLabel(now - 2 * 3_600_000, now)).toBe("قبل ساعتين");
    expect(agoLabel(now - 3 * 86_400_000, now)).toBe("قبل 3 يوم");
  });
});
