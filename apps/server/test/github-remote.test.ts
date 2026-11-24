import { rmSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { GithubRemoteRepo } from "@seework/shared";
import { userDataDir } from "../src/datadir.js";
import { setGhSpawnForTests, writeGithubSettings, type GhResult, type GhSpawn, type GhStatus } from "../src/github.js";
import { etags, resetRateLimitForTests } from "../src/githubApi.js";
import { GithubCatalog, REMOTE_REFRESH_MS, countsQuery, dedupeRepos, matchRepos, toRemote } from "../src/githubRemote.js";

const repo = (full: string, id = `R_${full.replace(/\W/g, "")}`, pushedAt = 0): GithubRemoteRepo => {
  const [owner, name] = full.split("/") as [string, string];
  return { id, key: `k-${id}`, nameWithOwner: full, owner, name, isPrivate: false, pushedAt, htmlUrl: `https://github.com/${full}` };
};

describe("المطابقة مع المشاريع المحلية", () => {
  it("origin بنفس owner/repo (بدون حساسية حروف) يطابق ويطلع من البعيد", () => {
    const repos = [repo("Acme/Api"), repo("acme/web")];
    const { byLocal, unmatched } = matchRepos(repos, [{ key: "L1", remoteUrl: "https://github.com/acme/api" }]);
    expect(byLocal.get("L1")?.nameWithOwner).toBe("Acme/Api");
    expect(unmatched.map((r) => r.nameWithOwner)).toEqual(["acme/web"]);
  });

  it("origin على مضيف غير github.com أو بدون remote ما يطابق", () => {
    const { byLocal, unmatched } = matchRepos([repo("acme/api")], [{ key: "L1", remoteUrl: "https://gitlab.com/acme/api" }, { key: "L2" }]);
    expect(byLocal.size).toBe(0);
    expect(unmatched).toHaveLength(1);
  });

  it("ربط الهوية يطابق حتى لو origin تغيّر", () => {
    const r = repo("acme/renamed", "R_1");
    const { byLocal, unmatched } = matchRepos([r], [{ key: "L1", remoteUrl: "https://github.com/acme/old-name" }], { R_1: "L1" });
    expect(byLocal.get("L1")).toBe(r);
    expect(unmatched).toEqual([]);
  });

  it("ربط الهوية يغلب origin لما يتعارضون", () => {
    const a = repo("acme/a", "R_A");
    const b = repo("acme/b", "R_B");
    // L1 مربوط هوية بـ B لكن origin حقه A
    const { byLocal, unmatched } = matchRepos([a, b], [{ key: "L1", remoteUrl: "https://github.com/acme/a" }], { R_B: "L1" });
    expect(byLocal.get("L1")).toBe(b);
    expect(unmatched).toEqual([a]);
  });

  it("ربط هوية لمشروع غير مسجّل يُتجاهل", () => {
    const { unmatched } = matchRepos([repo("acme/a", "R_A")], [], { R_A: "GONE" });
    expect(unmatched).toHaveLength(1);
  });

  it("مشروعين بنفس origin: المستودع يظهر مرة وحدة (أول مشروع)", () => {
    const { byLocal, unmatched } = matchRepos([repo("acme/a")], [
      { key: "L1", remoteUrl: "https://github.com/acme/a" },
      { key: "L2", remoteUrl: "https://github.com/acme/a" },
    ]);
    expect([...byLocal.keys()]).toEqual(["L1"]);
    expect(unmatched).toEqual([]);
  });
});

describe("تحويل الرد", () => {
  const keyFor = (id: string) => `key:${id}`;
  it("حقول محددة فقط", () => {
    const r = toRemote(
      { node_id: "R_kgDO1", full_name: "acme/api", name: "api", owner: { login: "acme" }, private: true, default_branch: "main", pushed_at: "2026-01-01T00:00:00Z", description: "d", html_url: "https://github.com/acme/api", ...({ token: "x" } as object) },
      keyFor,
    );
    expect(r).toEqual({ id: "R_kgDO1", key: "key:R_kgDO1", nameWithOwner: "acme/api", owner: "acme", name: "api", isPrivate: true, defaultBranch: "main", pushedAt: Date.parse("2026-01-01T00:00:00Z"), description: "d", htmlUrl: "https://github.com/acme/api" });
  });
  it("اسم أو معرّف غير صالح = null", () => {
    expect(toRemote({ node_id: "R_1x", full_name: "-x/y" }, keyFor)).toBeNull();
    expect(toRemote({ node_id: "bad id", full_name: "a/b" }, keyFor)).toBeNull();
  });
  it("الدمج بدون تكرار", () => {
    expect(dedupeRepos([[repo("a/b", "R_1")], [repo("a/b", "R_1"), repo("a/c", "R_2")]]).map((r) => r.id)).toEqual(["R_1", "R_2"]);
  });
});

// ---------------------------------------------------------------- القائمة من gh (صفحات + منظمات + حد التحديث)

let calls: string[][];
const http = (status: number, headers: Record<string, string>, body: unknown): GhResult => ({
  code: status < 400 ? 0 : 1,
  stdout: `HTTP/2.0 ${status} X\n${Object.entries(headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n")}\n\n${JSON.stringify(body)}`,
  stderr: "",
});
const raw = (full: string, id: string, pushed: string) => ({ node_id: id, full_name: full, private: false, pushed_at: pushed, html_url: `https://github.com/${full}` });
function fakeGh(handler: (endpoint: string) => GhResult) {
  const spawn: GhSpawn = (args) => {
    calls.push(args);
    return { done: Promise.resolve(handler(args[2]!)), kill: () => {} };
  };
  setGhSpawnForTests(spawn);
}
const ready: GhStatus = { state: "ready", login: "me", orgs: ["acme"] };

describe("GithubCatalog", () => {
  let now = 1_000_000;
  beforeEach(() => {
    calls = [];
    etags.clear();
    resetRateLimitForTests();
    now = 1_000_000;
    rmSync(path.join(userDataDir(), "github.json"), { force: true });
  });
  afterEach(() => setGhSpawnForTests());

  const make = (status: GhStatus = ready) => new GithubCatalog({ status: async () => status, changed: () => {}, keyFor: (id) => `k:${id}`, now: () => now });

  it("يجمع صفحات المستخدم والمنظمات بدون تكرار، الأحدث push أولاً", async () => {
    fakeGh((e) => {
      if (e.startsWith("user/repos") && !e.includes("page=2")) return http(200, { Link: `<https://api.github.com/user/repos?per_page=100&page=2>; rel="next"` }, [raw("me/a", "R_a", "2026-01-01T00:00:00Z")]);
      if (e.startsWith("user/repos")) return http(200, {}, [raw("acme/x", "R_x", "2026-03-01T00:00:00Z")]);
      if (e.startsWith("orgs/acme/repos")) return http(200, {}, [raw("acme/x", "R_x", "2026-03-01T00:00:00Z"), raw("acme/y", "R_y", "2026-02-01T00:00:00Z")]);
      if (e === "graphql") return http(200, {}, { data: { nodes: [{ id: "R_x", pullRequests: { totalCount: 3 }, issues: { totalCount: 7 } }, null] } });
      throw new Error(e);
    });
    const c = make();
    await c.refresh();
    expect(c.state().repos.map((r) => r.nameWithOwner)).toEqual(["acme/x", "acme/y", "me/a"]);
    expect(c.state().owners).toEqual(["me", "acme"]);
    expect(calls.map((a) => a[2]!.split("?")[0])).toEqual(["user/repos", "user/repos", "orgs/acme/repos", "graphql"]);
    // العدّادات من طلب GraphQL واحد
    expect(c.state().repos[0]).toMatchObject({ openPrs: 3, openIssues: 7 });
    expect(c.state().repos[1]!.openPrs).toBeUndefined();
  });

  it("استعلام العدّادات ما يقبل معرّفات فيها رموز", () => {
    expect(countsQuery(["R_a", 'x"){evil}', "R_b"])).toContain('ids:["R_a","R_b"]');
  });

  it("مرة كل 5 دقائق كحد أقصى", async () => {
    fakeGh(() => http(200, {}, []));
    const c = make();
    await c.refresh();
    await c.refresh();
    expect(calls).toHaveLength(2);
    now += REMOTE_REFRESH_MS;
    await c.refresh();
    expect(calls).toHaveLength(4);
  });

  it("المنظمة المستبعدة ما تنجلب، والمخفي ما يظهر", async () => {
    writeGithubSettings({ excludedOwners: ["acme"], hiddenRepos: ["R_b"] });
    fakeGh((e) => (e.startsWith("user/repos") ? http(200, {}, [raw("me/a", "R_a", "2026-01-01T00:00:00Z"), raw("me/b", "R_b", "2026-01-01T00:00:00Z"), raw("acme/z", "R_z", "2026-01-01T00:00:00Z")]) : http(500, {}, {})));
    const c = make();
    await c.refresh();
    expect(calls.some((a) => a[2]!.startsWith("orgs/"))).toBe(false);
    expect(c.state().repos.map((r) => r.nameWithOwner)).toEqual(["me/a"]);
    expect(c.state().hidden).toEqual([{ id: "R_b", nameWithOwner: "me/b" }]);
  });

  it("المطابَق مع مشروع محلي يطلع من القائمة البعيدة", async () => {
    fakeGh((e) => (e.startsWith("user/repos") ? http(200, {}, [raw("me/a", "R_a", "2026-01-01T00:00:00Z"), raw("me/b", "R_b", "2026-01-01T00:00:00Z")]) : http(200, {}, [])));
    const c = new GithubCatalog({ status: async () => ready, changed: () => {}, keyFor: (id) => id, locals: () => [{ key: "L", remoteUrl: "https://github.com/me/a" }] });
    await c.refresh();
    expect(c.state().repos.map((r) => r.nameWithOwner)).toEqual(["me/b"]);
  });

  it("حد الطلبات: رسالة واضحة وتبقى آخر قائمة", async () => {
    let limited = false;
    fakeGh((e) => (limited ? http(403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "9999999999" }, { message: "API rate limit exceeded" }) : e.startsWith("user/") ? http(200, {}, [raw("me/a", "R_a", "2026-01-01T00:00:00Z")]) : http(200, {}, [])));
    const c = make();
    await c.refresh();
    limited = true;
    now += REMOTE_REFRESH_MS;
    await c.refresh();
    expect(c.state().error).toContain("حد طلبات GitHub");
    expect(c.state().repos).toHaveLength(1);
  });

  it("gh غير مسجّل: قائمة فاضية بدون طلبات API", async () => {
    fakeGh(() => http(200, {}, []));
    const c = make({ state: "logged-out" });
    await c.refresh();
    expect(c.state()).toMatchObject({ repos: [], signedOut: true });
    expect(calls).toHaveLength(0);
  });

  it("ما يطلع للواجهة إلا حقول محددة (لا توكن ولا رؤوس)، وكل الطلبات عبر gh api بوسائط مصفوفة", async () => {
    const leak = "ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123";
    fakeGh((e) => (e.startsWith("user/repos") ? http(200, { Authorization: `token ${leak}` }, [{ ...raw("me/a", "R_a", "2026-01-01T00:00:00Z"), secret: leak, owner: { login: "me", token: leak } }]) : http(200, {}, [])));
    const c = make();
    await c.refresh();
    expect(JSON.stringify(c.state())).not.toContain(leak);
    expect(calls.every((a) => Array.isArray(a) && a[0] === "api" && !a.some((x) => /token|auth/i.test(x)))).toBe(true);
  });
});
