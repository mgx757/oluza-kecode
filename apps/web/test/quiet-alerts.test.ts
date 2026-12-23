import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionInfo } from "@kecode/shared";
import { pendingNotices } from "../src/seework/Shell";
import { sessionStatus } from "../src/sessionUi";
import { quietAlerts, statusAlerts } from "../src/useAlerts";

vi.stubGlobal("document", { documentElement: { lang: "en", dir: "ltr", dataset: {} } });
afterEach(() => vi.useRealTimers());

const session = (id: string, extra: Partial<SessionInfo> = {}) =>
  ({ id, engine: "codex", cwd: "/p", status: "running", createdAt: 1, lastActivity: 1, ...extra }) as SessionInfo;

describe("الإصلاح التلقائي", () => {
  it("ينبّه مرة وحدة لما تخلص الحلقة، مو بعد كل محاولة", () => {
    const prev = new Map<string, SessionInfo["status"]>();
    const finished = (extra: Partial<SessionInfo>) => statusAlerts(prev, [session("a", extra)], {}, {}).finished.length;
    const fix = { round: 1, max: 3 };
    expect(finished({ fix })).toBe(0);
    // خلص دور المحاولة والفحص ينعاد
    expect(finished({ status: "idle", fix })).toBe(0);
    expect(finished({ status: "running", fix: { round: 2, max: 3 } })).toBe(0);
    expect(finished({ status: "idle", fix })).toBe(0);
    expect(finished({ status: "idle" })).toBe(1);
  });
});

describe("تنبيه الدور الساكت", () => {
  it("كل سكتة تنبّه مرة وحدة، وأول ظهور والجلسة المقطوعة ما ينبّهون", () => {
    const prev = new Map<string, number | null>();
    const ids = (list: SessionInfo[], lost: Record<string, true> = {}) => quietAlerts(prev, list, lost).map((s) => s.id);
    // الصفحة انفتحت والدور ساكت من قبل
    expect(ids([session("old", { quietSince: 5 }), session("a"), session("gone")])).toEqual([]);
    expect(ids([session("old", { quietSince: 5 }), session("a", { quietSince: 10 }), session("gone", { quietSince: 10 })], { gone: true })).toEqual(["a"]);
    expect(ids([session("a", { quietSince: 10 })])).toEqual([]);
    expect(ids([session("a")])).toEqual([]);
    expect(ids([session("a", { quietSince: 20 })])).toEqual(["a"]);
  });

  it("الجرس: سطر لكل دور ساكت، وسكتة جديدة تطلع كتنبيه جديد", () => {
    const notices = (s: SessionInfo) => pendingNotices([s], {}, {}, () => "Fix login");
    const first = notices(session("a", { quietSince: 10 }));
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ sessionId: "a", tone: "warning", title: "May be stuck: Codex" });
    expect(notices(session("a", { quietSince: 20 }))[0]!.id).not.toBe(first[0]!.id);
    expect(notices(session("a"))).toEqual([]);
    // طلب الموافقة أهم
    expect(notices(session("a", { status: "awaiting-approval" }))[0]!.title).toContain("Approval needed");
  });

  it("القائمة الجانبية تعلّم الجلسة", () => {
    expect(sessionStatus(session("a", { quietSince: 10 }), false)).toEqual({ label: "May be stuck", kind: "wait" });
    expect(sessionStatus(session("a"), false).kind).toBe("run");
  });
});
