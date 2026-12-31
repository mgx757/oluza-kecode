import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SecretList } from "../src/SecretList";

describe("قائمة الأسرار المحتملة", () => {
  it("المكان والنوع وأول حروف، والباقي في commit سابق له نصيحته", () => {
    const html = renderToStaticMarkup(createElement(SecretList, {
      secrets: [
        { path: "src/a.ts", line: 4, kind: "key", label: "GitHub", hint: "ghp_k7…" },
        { path: "b.env", kind: "password", hint: "hV…", past: true },
        { path: "", kind: "private-key" },
      ],
    }));
    for (const t of ["src/a.ts:4", "ghp_k7…", "GitHub", "b.env", "hV…"]) expect(html).toContain(t);
    expect(html).toMatch(/commit سابق|earlier commit/);
    expect(html).toMatch(/commits الجلسة|squash/);
    const one = renderToStaticMarkup(createElement(SecretList, { secrets: [{ path: "", kind: "unscanned" }] }));
    expect(one).toMatch(/تعذّر على SeeWork فحص|couldn&#x27;t scan/);
    expect(one).not.toMatch(/commits الجلسة|squash/);
  });
});
