import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { ENGINES } from "@seework/shared";
import { arcSlot, ChatHero } from "../src/seework/ChatHero";

const stubLang = (lang: "ar" | "en") => vi.stubGlobal("document", { documentElement: { lang, dir: lang === "en" ? "ltr" : "rtl", dataset: {} } });
afterEach(() => vi.unstubAllGlobals());

it("القوس متوسّط مع أي عدد", () => {
  const slots = (n: number) => Array.from({ length: n }, (_, i) => arcSlot(i, n));
  expect(slots(1)).toEqual([0]);
  expect(slots(2)).toEqual([-0.5, 0.5]);
  expect(slots(3)).toEqual([-1, 0, 1]);
  expect(slots(9).reduce((a, b) => a + b, 0)).toBe(0);
});

it("الجاهزين بس، ووكيل المحادثة مختار ويبقى ظاهر حتى لو مو جاهز، والمقفول ما يبدّل", () => {
  stubLang("en");
  const engines = { git: null, statuses: [{ engine: "claude-code", state: "needs-login" }, { engine: "codex", state: "ready" }, { engine: "opencode", state: "ready" }, { engine: "kiro", state: "not-installed" }] } as never;
  const html = (engine: "codex" | "claude-code", disabled = false, info = engines) => renderToStaticMarkup(createElement(ChatHero, { engine, engines: info, disabled, onPick: vi.fn() }));
  const names = (h: string) => [...h.matchAll(/aria-pressed="[^"]+"[^>]*aria-label="([^"]+)"/g)].map((m) => m[1]);
  expect(names(html("codex"))).toEqual(["Codex · Ready", "OpenCode · Ready"]);
  expect(html("codex")).toMatch(/aria-pressed="true" aria-label="Codex · Ready"/);
  const signedOut = html("claude-code");
  expect(names(signedOut)).toHaveLength(3);
  expect(signedOut).toMatch(/aria-pressed="true" aria-label="Claude · [^"]+" data-off="true"/);
  expect(html("codex", true)).toMatch(/aria-label="OpenCode · Ready"[^>]*disabled=""/);
  // وكيل مضاف انحذف: يبقى ظاهر بمعرّفه
  expect(names(html("my-agent" as never))[0]).toMatch(/^my-agent ·/);
  // قبل ما يخلص الفحص: وكيل المحادثة بس
  expect(names(html("codex", false, null as never))).toEqual(["Codex · Checking…"]);
});
