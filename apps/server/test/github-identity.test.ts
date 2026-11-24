import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { GithubRemoteRepo } from "@seework/shared";
import { userDataDir } from "../src/datadir.js";
import { setGhSpawnForTests, type GhSpawn } from "../src/github.js";
import { keyForRepo, keyedStores, linkIdentity, readIdentityMap, remoteKey } from "../src/githubIdentity.js";
import { GithubCatalog } from "../src/githubRemote.js";

const NODE = "R_kgDOAbc123";
const LOCAL = "0123456789abcdef0123456789abcdef";
const store = (rel: string) => path.join(userDataDir(), ...rel.split("/"));
const put = (rel: string, key: string, data: unknown) => {
  mkdirSync(store(rel), { recursive: true });
  writeFileSync(path.join(store(rel), `${key}.json`), JSON.stringify(data));
};
const read = (rel: string, key: string) => JSON.parse(readFileSync(path.join(store(rel), `${key}.json`), "utf8")) as Record<string, unknown>;
const has = (rel: string, key: string) => existsSync(path.join(store(rel), `${key}.json`));

beforeEach(() => {
  rmSync(path.join(userDataDir(), "github-identity.json"), { force: true });
  for (const s of keyedStores()) rmSync(s, { recursive: true, force: true });
});

describe("مفتاح المشروع البعيد", () => {
  it("ثابت لنفس المعرّف وبشكل مفاتيح المشاريع", () => {
    expect(remoteKey(NODE)).toBe(remoteKey(NODE));
    expect(remoteKey(NODE)).toMatch(/^[0-9a-f]{32}$/);
    expect(remoteKey(NODE)).not.toBe(remoteKey("R_other"));
  });
  it("بدون ربط = المفتاح البعيد، وبعد الربط = المحلي", () => {
    expect(keyForRepo(NODE)).toBe(remoteKey(NODE));
    linkIdentity(NODE, LOCAL, "/tmp/p");
    expect(keyForRepo(NODE)).toBe(LOCAL);
  });
});

describe("الربط عند النسخ: العقل والمهام تنتقل", () => {
  it("ينقل مخازن المفتاح البعيد للمحلي ويحدّث المسار", () => {
    const rk = remoteKey(NODE);
    put("brain/projects", rk, { v: 1, docs: [{ id: "a", title: "قاعدة", content: "x", updatedAt: 1 }] });
    put("tasks", rk, { v: 2, dir: "", lists: [], tasks: [{ id: "t1" }] });
    const dir = path.resolve("/work/api");
    const res = linkIdentity(NODE, LOCAL, dir);
    expect(res.moved.sort()).toEqual(["brain/projects", "tasks"]);
    expect(res.conflicts).toEqual([]);
    expect(has("brain/projects", rk)).toBe(false);
    expect(read("brain/projects", LOCAL).docs).toHaveLength(1);
    expect(read("tasks", LOCAL)).toMatchObject({ dir, tasks: [{ id: "t1" }] });
    expect(readIdentityMap()).toEqual({ [NODE]: LOCAL });
  });

  it("ما يكتب فوق مخزن محلي موجود (تعارض)", () => {
    const rk = remoteKey(NODE);
    put("brain/projects", rk, { v: 1, docs: [{ id: "remote" }] });
    put("brain/projects", LOCAL, { v: 1, docs: [{ id: "local" }] });
    const res = linkIdentity(NODE, LOCAL, "/x");
    expect(res.conflicts).toEqual(["brain/projects"]);
    expect(read("brain/projects", LOCAL).docs).toEqual([{ id: "local" }]);
    expect(has("brain/projects", rk)).toBe(true);
    expect(readIdentityMap()[NODE]).toBe(LOCAL);
  });

  it("التكرار آمن", () => {
    linkIdentity(NODE, LOCAL, "/x");
    expect(linkIdentity(NODE, LOCAL, "/x")).toEqual({ moved: [], conflicts: [], unchanged: true });
  });

  it("مدخلات غير صالحة ما تكتب شي", () => {
    linkIdentity("bad id!", LOCAL, "/x");
    linkIdentity(NODE, "not-a-key", "/x");
    expect(readIdentityMap()).toEqual({});
  });

  it("ملف ربط فيه قيم غريبة: تُتجاهل", () => {
    writeFileSync(path.join(userDataDir(), "github-identity.json"), JSON.stringify({ v: 1, map: { [NODE]: LOCAL, "x y": LOCAL, R_ok: "../../etc" } }));
    expect(readIdentityMap()).toEqual({ [NODE]: LOCAL });
  });
});

describe("الربط عند المطابقة بـ origin (نسخ برا SeeWork)", () => {
  it("decorate يربط المطابَق اللي ما له ربط، ويعلّم البطاقة", async () => {
    const r: GithubRemoteRepo = { id: NODE, key: remoteKey(NODE), nameWithOwner: "acme/api", owner: "acme", name: "api", isPrivate: true, pushedAt: 5, htmlUrl: "https://github.com/acme/api" };
    const links: [string, string, string][] = [];
    const spawn: GhSpawn = () => ({ done: Promise.resolve({ code: 0, stdout: `HTTP/2.0 200 OK\n\n${JSON.stringify([{ node_id: r.id, full_name: r.nameWithOwner, private: true, pushed_at: "1970-01-01T00:00:00.005Z" }])}`, stderr: "" }), kill: () => {} });
    setGhSpawnForTests(spawn);
    try {
      const c = new GithubCatalog({ status: async () => ({ state: "ready", login: "me", orgs: [] }), changed: () => {}, keyFor: remoteKey, idMap: readIdentityMap, link: (...a) => void links.push(a) });
      await c.refresh();
      const entry = { key: LOCAL, dir: "/w/api", name: "api", addedAt: 0, source: "github" as const, remoteUrl: "https://github.com/acme/api", git: null, openTasks: 0, exists: true };
      const [out] = c.decorate([entry]);
      expect(out!.github).toMatchObject({ id: NODE, owner: "acme", isPrivate: true });
      expect(links).toEqual([[NODE, LOCAL, "/w/api"]]);
    } finally {
      setGhSpawnForTests();
    }
  });
});
