import { describe, expect, it } from "vitest";
import { remoteAllowed, type RunError } from "@seework/shared";
import os from "node:os";
import { getLogger, Logger, setLogger } from "../src/log.js";
import { RunErrors } from "../src/runErrors.js";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const make = () => {
  const seen: RunError[][] = [];
  return { seen, r: new RunErrors((e) => seen.push(e), 30) };
};

describe("أخطاء التشغيل", () => {
  it("Node: الخطأ ومكانه كتلة وحدة حتى لو وصل مقطّعاً وبألوان", async () => {
    const { r } = make();
    r.feed("p1", "ready on 3000\n\u001b[31mTypeE", "pnpm dev");
    r.feed("p1", "rror: x is not a function\u001b[0m\r\n    at go (src/a.ts:4:2)\n    at main (src/b.ts:1:1)\n");
    await wait(60);
    expect(r.errors).toMatchObject([{ command: "pnpm dev", title: "TypeError: x is not a function", count: 1 }]);
    expect(r.errors[0]!.log).toBe("TypeError: x is not a function\n    at go (src/a.ts:4:2)\n    at main (src/b.ts:1:1)");
  });

  it("بايثون: العنوان من آخر سطر. وGo وVite وTypeScript والمنفذ المشغول", async () => {
    const title = async (text: string) => {
      const { r } = make();
      r.feed("t", `${text}\n`);
      await wait(50);
      return r.errors[0]?.title;
    };
    expect(await title('Traceback (most recent call last):\n  File "a.py", line 1, in <module>\n    go()\nKeyError: \'id\'')).toBe("KeyError: 'id'");
    expect(await title("panic: runtime error: index out of range\n\ngoroutine 1 [running]:")).toContain("index out of range");
    expect(await title("12:00:01 [vite] Internal server error: Failed to resolve import")).toContain("Failed to resolve");
    expect(await title("src/a.ts(3,1): error TS2304: Cannot find name 'x'.")).toContain("TS2304");
    expect(await title("Error: listen EADDRINUSE: address already in use :::3000")).toContain("EADDRINUSE");
    for (const fine of ["Found 0 errors. Watching for file changes.", "error handling enabled", "GET /errors 200", "compiled ErrorBoundary.tsx", "no Error here"]) expect(await title(fine), fine).toBeUndefined();
  });

  it("خطأ بدون سطر جديد بعده يطلع بالهدوء أو بالإغلاق، والمقطّع ما ينقسم", async () => {
    const { r } = make();
    r.feed("t", "Error: failed");
    await wait(60);
    expect(r.errors).toMatchObject([{ title: "Error: failed" }]);
    r.feed("u", "RangeError: la");
    r.closed("u");
    expect(r.errors[0]!.title).toBe("RangeError: la");
  });

  it("متجاهَل ثم وقفت العملية بسببه: ما ترجع بطاقة ثانية. والسر المسجّل ينحجب", async () => {
    const { r } = make();
    r.feed("p", "Error: boom\n", "node a.js");
    await wait(50);
    r.drop(r.errors[0]!.id, true);
    r.ended("p", 1, "Error: boom", "node a.js");
    expect(r.errors).toEqual([]);
    setLogger(new Logger({ dir: os.tmpdir(), level: "error", console: false }));
    getLogger().addSecret("my-private-value-1");
    r.feed("q", "Error: bad my-private-value-1\n");
    await wait(50);
    expect(JSON.stringify(r.errors)).not.toContain("my-private-value-1");
    setLogger(null);
  });

  it("سطر كسرته الطرفية يرجع واحداً", async () => {
    const { r } = make();
    r.feed("t", "Error: x\n    at go (C:\\a\\cla\naude\\s.js:5:55)\n    at y (node:_http_common:125\n5:17)\ndone\n");
    await wait(50);
    expect(r.errors[0]!.log).toBe("Error: x\n    at go (C:\\a\\claude\\s.js:5:55)\n    at y (node:_http_common:125:17)\ndone");
  });

  it("المكرر يزيد عدده، والمتجاهَل ما يرجع، والمرسل للوكيل يرجع لو تكرر", async () => {
    const { r, seen } = make();
    const fail = async (n: number) => {
      r.feed("p", `RangeError: bad index ${n}\n`);
      await wait(50);
    };
    await fail(1);
    await fail(2);
    expect(r.errors).toMatchObject([{ count: 2 }]);
    r.drop(r.errors[0]!.id, false);
    await fail(3);
    expect(r.errors).toMatchObject([{ count: 1 }]);
    r.drop(r.errors[0]!.id, true);
    await fail(4);
    expect(r.errors).toEqual([]);
    expect(seen.at(-1)).toEqual([]);
  });

  it("وقف بفشل: آخر مخرجاته، وما يتكرر مع خطأ لقطناه قبله. والأسرار تنحجب", async () => {
    const { r } = make();
    r.ended("p1", 1, "starting\ncannot find module", "node a.js");
    expect(r.errors).toMatchObject([{ title: "exit 1", log: "starting\ncannot find module" }]);
    const key = `ghp_${"a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"}`;
    r.feed("p2", `Error: bad token ${key}`, "node b.js");
    r.ended("p2", 1, "tail", "node b.js");
    expect(r.errors[0]!.title).toContain("bad token");
    expect(r.errors.filter((e) => e.command === "node b.js")).toHaveLength(1);
    expect(JSON.stringify(r.errors)).not.toContain(key);
    expect(remoteAllowed({ type: "run-error-drop", sessionId: "s", id: "x" })).toBe(false);
  });
});
