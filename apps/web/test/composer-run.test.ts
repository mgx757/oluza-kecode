import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Composer } from "../src/Composer";

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");
const read = (file: string) => readFileSync(path.join(src, file), "utf8").replace(/\r\n/g, "\n");
const css = (file: string) => read(file).replace(/\/\*[\s\S]*?\*\//g, "");

const composer = (extra: Record<string, unknown>) =>
  renderToStaticMarkup(
    createElement(Composer, {
      busy: true,
      cwd: "C:\\p",
      engine: "claude-code",
      onSend: async () => {},
      onStop: () => {},
      onPickFolder: () => {},
      onPickEngine: () => {},
      loadCommands: async () => [],
      onSeeWorkCommand: () => {},
      engines: null,
      models: [{ value: "default", label: "Default" }],
      onPickModel: () => {},
      ...extra,
    }),
  );

describe("إطار مربع الكتابة وقت العمل", () => {
  beforeEach(() => vi.stubGlobal("document", { documentElement: { lang: "ar", dir: "rtl", dataset: {} } }));
  afterEach(() => vi.unstubAllGlobals());

  it("يشتغل مع الوكيل بس، ويوقف لما يخلص أو ينتظر موافقتك", () => {
    expect(composer({ working: true })).toMatch(/class="composer-run" data-on="true" aria-hidden="true"/);
    // ينتظر موافقتك: مشغول (زر الإيقاف ظاهر) بس ما يشتغل
    const waiting = composer({ working: false });
    expect(waiting).toContain("composer-submit stop");
    expect(waiting).toContain('class="composer-run" aria-hidden="true"');
    expect(waiting).not.toContain("data-on");
  });

  it("مربع بلا محادثة ما فيه إطار متحرك", () => {
    expect(composer({ busy: false })).not.toContain("composer-run");
  });

  it("الحركة موقوفة في الأصل، وتمشي مع data-on بس، وتنطفي لمن يطلب تقليل الحركة", () => {
    const sheet = css("seework/seework.css");
    expect(sheet).toMatch(/animation: composer-run [\d.]+s linear infinite paused;/);
    expect(sheet).toMatch(/\.composer-run\[data-on\] > span > span \{ animation-play-state: running; \}/);
    expect(sheet).toMatch(/prefers-reduced-motion: reduce\) \{\s*\.sw-root \.sw-chat \.composer-run > span > span \{ animation: none; \}/);
  });

  it("كل تصميم له ألوانه وزواياه، في الداكن والفاتح", () => {
    const seen = new Set<string>();
    for (const [file, root] of [["artk3", ':root[data-design="artk3"][data-skin="seework"]'], ["palettes", ':root:is([data-design="artk1"], [data-design="artk2"], [data-design="artk3"])[data-skin="seework"][data-palette="ocean"]']]) {
      for (const head of [root, `${root}[data-theme="light"]`]) {
        const sheet = css(`seework/${file}.css`);
        const at = sheet.indexOf(`${head} .sw-root .sw-chat .command-composer {`);
        expect(at, head).toBeGreaterThan(-1);
        const body = sheet.slice(at, sheet.indexOf("}", at));
        const colors = ["gap", "1", "2", "3"].map((k) => body.match(new RegExp(`--run-${k}: (#[0-9a-f]{6});`))?.[1]);
        expect(colors, head).not.toContain(undefined);
        seen.add(colors.join());
      }
    }
    expect(seen.size).toBe(4);
  });

  it("ألوان ARTK1 وSeeWork معرّفة في السمة: لون ناقص يلغي التدرّج كله", () => {
    const rule = css("seework/seework.css").match(/\.sw-root \.sw-chat \.command-composer \{ --run-w[^}]*\}/)![0];
    const used = [...rule.matchAll(/var\((--[\w-]+)\)/g)].map((m) => m[1]!);
    expect(used.length).toBeGreaterThan(2);
    for (const name of used) expect(css("skin-seework.css"), name).toMatch(new RegExp(`\\n\\s*${name}: `));
  });
});
