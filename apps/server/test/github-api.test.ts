import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GithubError, setGhSpawnForTests, type GhResult, type GhSpawn } from "../src/github.js";
import { GithubRateLimitError, etags, ghApi, ghApiPaged, nextPage, parseIncludeOutput, rateLimitMessage, resetRateLimitForTests } from "../src/githubApi.js";

let calls: string[][];
function fakeGh(handler: (args: string[]) => GhResult) {
  const spawn: GhSpawn = (args) => {
    calls.push(args);
    return { done: Promise.resolve(handler(args)), kill: () => {} };
  };
  setGhSpawnForTests(spawn);
}
/** مخرجات «gh api -i» */
const http = (status: number, headers: Record<string, string>, body: unknown, code = status < 400 ? 0 : 1): GhResult => ({
  code,
  stdout: `HTTP/2.0 ${status} X\r\n${Object.entries(headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\r\n")}\r\n\r\n${typeof body === "string" ? body : JSON.stringify(body)}`,
  stderr: "",
});
const endpointOf = (args: string[]) => args[2]!;
const link = (next: string) => `<https://api.github.com/${next}>; rel="next", <https://api.github.com/x?page=9>; rel="last"`;

beforeEach(() => {
  calls = [];
  etags.clear();
  resetRateLimitForTests();
});
afterEach(() => setGhSpawnForTests());

describe("قراءة الرد", () => {
  it("يفصل الحالة والرؤوس والجسم", () => {
    const r = parseIncludeOutput("HTTP/2.0 200 OK\nEtag: W/\"abc\"\nLink: <x>\n\n[1,2]");
    expect(r).toEqual({ status: 200, headers: { etag: 'W/"abc"', link: "<x>" }, body: "[1,2]" });
  });
  it("مخرجات بدون سطر حالة = null", () => {
    expect(parseIncludeOutput("gh: not found")).toBeNull();
  });
});

describe("رابط الصفحة التالية", () => {
  it("يستخرج next كمسار نسبي", () => {
    expect(nextPage(link("user/repos?per_page=100&page=2"))).toBe("user/repos?per_page=100&page=2");
  });
  it("بدون next أو بدون رأس = null", () => {
    expect(nextPage('<https://api.github.com/x?page=1>; rel="prev"')).toBeNull();
    expect(nextPage(undefined)).toBeNull();
  });
  it("يرفض أصلاً غير api.github.com", () => {
    expect(nextPage('<https://evil.example/x?page=2>; rel="next"')).toBeNull();
  });
});

describe("التصفح بالصفحات", () => {
  it("يجمع كل الصفحات حسب Link", async () => {
    fakeGh((args) => {
      const e = endpointOf(args);
      if (e === "user/repos?per_page=100") return http(200, { Link: link("user/repos?per_page=100&page=2") }, [1, 2]);
      if (e === "user/repos?per_page=100&page=2") return http(200, { Link: link("user/repos?per_page=100&page=3") }, [3]);
      if (e === "user/repos?per_page=100&page=3") return http(200, {}, [4]);
      throw new Error(e);
    });
    const r = await ghApiPaged<number>("user/repos?per_page=100");
    expect(r).toEqual({ items: [1, 2, 3, 4], truncated: false });
    expect(calls).toHaveLength(3);
    expect(calls.every((a) => a[0] === "api" && a[1] === "-i")).toBe(true);
  });

  it("يوقف عند حد الصفحات ويعلّم truncated", async () => {
    let n = 0;
    fakeGh(() => http(200, { Link: link(`r?page=${++n + 1}`) }, [n]));
    const r = await ghApiPaged<number>("r?page=1", { maxPages: 2 });
    expect(r).toEqual({ items: [1, 2], truncated: true });
    expect(calls).toHaveLength(2);
  });

  it("يرسل If-None-Match ويستخدم الجسم المخزّن عند 304 (لكل صفحة)", async () => {
    let round = 0;
    fakeGh((args) => {
      const e = endpointOf(args);
      if (round === 0) return e === "r" ? http(200, { ETag: '"p1"', Link: link("r?page=2") }, ["a"]) : http(200, { ETag: '"p2"' }, ["b"]);
      return http(304, {}, "", 1);
    });
    await ghApiPaged("r");
    round = 1;
    calls = [];
    const r = await ghApiPaged("r");
    expect(r.items).toEqual(["a", "b"]);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain('If-None-Match: "p1"');
    expect(calls[1]).toContain('If-None-Match: "p2"');
  });

  it("جسم غير مصفوفة = خطأ", async () => {
    fakeGh(() => http(200, {}, { message: "x" }));
    await expect(ghApiPaged("r")).rejects.toBeInstanceOf(GithubError);
  });
});

describe("الأخطاء وحد الطلبات", () => {
  it("403 مع remaining=0 → GithubRateLimitError بوقت التجدد", async () => {
    const reset = Math.floor(Date.now() / 1000) + 600;
    fakeGh(() => http(403, { "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": String(reset) }, { message: "API rate limit exceeded" }));
    const err = await ghApi("user/repos").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GithubRateLimitError);
    expect((err as GithubRateLimitError).resetAt).toBe(reset * 1000);
    expect((err as Error).message).toContain("حد طلبات GitHub");
  });
  it("بعد حد الطلبات ما نشغّل gh لين وقت التجدد", async () => {
    fakeGh(() => http(403, { "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": String(Math.floor(Date.now() / 1000) + 600) }, { message: "API rate limit exceeded" }));
    await expect(ghApi("a")).rejects.toBeInstanceOf(GithubRateLimitError);
    await expect(ghApi("b")).rejects.toBeInstanceOf(GithubRateLimitError);
    expect(calls).toHaveLength(1);
  });
  it("429 secondary limit مع retry-after", async () => {
    fakeGh(() => http(429, { "Retry-After": "60" }, { message: "secondary rate limit" }));
    await expect(ghApi("user/repos")).rejects.toBeInstanceOf(GithubRateLimitError);
  });
  it("رسالة التجدد بالدقائق", () => {
    expect(rateLimitMessage(10 * 60_000, 0)).toContain("10 دقيقة");
    expect(rateLimitMessage(null)).toContain("حد طلبات");
  });
  it("نص الخطأ يمرّ على scrub", async () => {
    fakeGh(() => http(422, {}, { message: "bad token ghp_ABCDEFGHIJKLMNOPQRSTUV" }));
    const err = (await ghApi("x").catch((e: unknown) => e)) as Error;
    expect(err.message).not.toContain("ghp_");
  });
  it("يرفض endpoint فيه رموز غريبة أو يبدأ بـ -", async () => {
    fakeGh(() => http(200, {}, []));
    await expect(ghApi("--hostname")).rejects.toBeInstanceOf(GithubError);
    await expect(ghApi("repos/a/b/../../user")).rejects.toBeInstanceOf(GithubError);
    await expect(ghApi("x y")).rejects.toBeInstanceOf(GithubError);
    expect(calls).toHaveLength(0);
  });
  it("المهلة", async () => {
    fakeGh(() => ({ code: null, stdout: "", stderr: "" }));
    await expect(ghApi("x")).rejects.toThrow("مهلة");
  });
});
