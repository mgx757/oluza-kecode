import { describe, expect, it } from "vitest";
import { remoteAllowed } from "@seework/shared";
import { decideDeploy, deployView } from "../src/deployments.js";
import type { GhRunner } from "../src/pr.js";

const SHA = "a".repeat(40);
const node = (id: number, state: string, latest: object | null = {}, over: object = {}) => ({ databaseId: id, environment: "production", state, createdAt: "2027-01-01T00:00:00Z", commitOid: SHA, ref: { name: "main" }, creator: { login: "sara" }, latestStatus: latest, ...over });

function fake(o: { nodes?: object[]; pending?: object[]; head?: string; waitingFails?: boolean } = {}) {
  const calls: { args: readonly string[]; input?: string }[] = [];
  const gh: GhRunner = async (args, opts) => {
    calls.push({ args, ...(opts.input !== undefined ? { input: opts.input } : {}) });
    const ok = (v: unknown) => ({ code: 0, stdout: JSON.stringify(v), stderr: "" });
    const path = args.find((a) => a.startsWith("repos/")) ?? "";
    if (args[1] === "graphql") return ok({ data: { repository: { deployments: { nodes: o.nodes ?? [] } } } });
    if (path.includes("?status=waiting")) return o.waitingFails ? { code: 1, stdout: "", stderr: "HTTP 403" } : ok({ workflow_runs: o.pending ? [{ id: 7, name: "Deploy", display_title: "ship it", head_branch: "main", head_sha: o.head ?? SHA, html_url: "https://github.com/o/r/actions/runs/7", created_at: "2027-01-01T00:00:00Z" }] : [] });
    if (args.includes("POST")) return ok([]);
    return ok(o.pending);
  };
  return { gh, calls };
}
const pending = (mine = true) => [{ environment: { id: 3, name: "production" }, current_user_can_approve: mine }];

describe("النشر", () => {
  it("الحالات والروابط ورقم التشغيل، واللي رابطه غريب ينحذف رابطه", async () => {
    const { gh } = fake({ nodes: [
      node(1, "ACTIVE", { state: "SUCCESS", environmentUrl: "https://app.example", logUrl: "https://github.com/o/r/actions/runs/55/job/9" }),
      node(2, "INACTIVE", { state: "INACTIVE" }), node(3, "IN_PROGRESS", { state: "IN_PROGRESS" }), node(4, "FAILURE", { state: "FAILURE", environmentUrl: "javascript:alert(1)", logUrl: "https://evil.example/x" }), node(5, "PENDING", null), node(6, "WAITING", { state: "WAITING" }), node(7, "ACTIVE", {}, { commitOid: "--x" }),
    ] });
    const v = await deployView("C:/p", "o/r", gh);
    expect(v.deployments.map((d) => d.state)).toEqual(["live", "old", "running", "failed", "running", "waiting"]);
    expect(v.deployments[0]).toMatchObject({ url: "https://app.example", run: 55, by: "sara", ref: "main" });
    expect(v.deployments[3]).not.toHaveProperty("url");
    expect(v.deployments[3]).not.toHaveProperty("logUrl");
  });

  it("الموافقات مقفولة في المستودع: القائمة تبقى", async () => {
    const { gh } = fake({ nodes: [node(1, "ACTIVE")], waitingFails: true });
    expect(await deployView("C:/p", "o/r", gh)).toMatchObject({ approvals: [], deployments: [{ id: 1 }] });
  });

  it("القرار ينرسل على اللي انعرض بس", async () => {
    const good = { run: 7, environment: 3, sha: SHA, approve: true };
    const a = fake({ pending: pending() });
    expect((await deployView("C:/p", "o/r", a.gh)).approvals).toMatchObject([{ run: 7, environments: [{ id: 3, mine: true }] }]);
    await decideDeploy("C:/p", "o/r", a.gh, good);
    const post = a.calls.find((c) => c.args.includes("POST"))!;
    expect(post.args).toContain("repos/o/r/actions/runs/7/pending_deployments");
    expect(JSON.parse(post.input!)).toEqual({ environment_ids: [3], state: "approved", comment: "Approved in SeeWork" });
    await decideDeploy("C:/p", "o/r", a.gh, { ...good, approve: false, note: " not\n now " });
    expect(JSON.parse(a.calls.at(-1)!.input!)).toMatchObject({ state: "rejected", comment: "not now" });

    for (const [o, cmd, why] of [
      [{ pending: pending(), head: "b".repeat(40) }, good, "تغيّر كوده"],
      [{ pending: pending() }, { ...good, environment: 4 }, "ينتظر"],
      [{}, good, "ينتظر"],
      [{ pending: pending(false) }, good, "المخوّلين"],
      [{ pending: pending() }, { ...good, approve: "yes" }, "غير مفهوم"],
    ] as const) {
      const f = fake(o as never);
      await expect(decideDeploy("C:/p", "o/r", f.gh, cmd)).rejects.toThrow(why);
      expect(f.calls.some((c) => c.args.includes("POST"))).toBe(false);
    }
    expect(remoteAllowed({ type: "deploy-decide", sessionId: "s", run: 7, environment: 3, sha: SHA, approve: true })).toBe(false);
  });
});
