import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SEEWORK_COMMANDS, type EngineCommand } from "@seework/shared";
import { CommandMenu } from "../src/CommandMenu";
import { Composer } from "../src/Composer";
import { HelpDialog } from "../src/CommandDialogs";
import { buildMenu, seeworkCommand, menuKeyAction, menuQuery, parseSlash, routeSlash, searchMenu, stepActive, takesArgs, terminalOnlyMessage } from "../src/commands";

const engine: EngineCommand[] = [
  { name: "compact", description: "Clear conversation history but keep a summary in context", argumentHint: "<optional custom summarization instructions>" },
  { name: "project-map", description: "خريطة وإعدادات المشروع", skill: { provider: "claude-code", source: "project" } },
  { name: "code-review", description: "Review the diff", argumentHint: "[low|medium|high]", aliases: ["review"] },
];

describe("قائمة الأوامر", () => {
  it("أوامر SeeWork أولاً (clear وmodel وusage وmemory وchecks وpr وexport وsettings وhelp)، ثم أوامر المحرّك وسكلزه", () => {
    const menu = buildMenu(engine);
    expect(menu.filter((c) => c.group === "seework").map((c) => c.name)).toEqual(["clear", "model", "usage", "memory", "checks", "pr", "export", "settings", "help"]);
    expect(menu.filter((c) => c.group === "engine").map((c) => c.name)).toEqual(["compact", "code-review"]);
    expect(menu.filter((c) => c.group === "skill").map((c) => c.name)).toEqual(["project-map"]);
    expect(menu.findIndex((c) => c.group === "engine")).toBe(SEEWORK_COMMANDS.length);
    expect(menu.find((c) => c.name === "compact")?.argumentHint).toBe("<optional custom summarization instructions>");
  });

  it("بدون أوامر محرّك (ما انجابت بعد): أوامر SeeWork بس", () => {
    expect(buildMenu([]).every((c) => c.group === "seework")).toBe(true);
  });

  it("keeps sections together and selects the strongest name or alias match", () => {
    const menu = buildMenu(engine);
    const names = (query: string) => searchMenu(menu, query).items.map((c) => c.name);
    expect(names("")).toHaveLength(menu.length);
    expect(names("co")).toEqual(["usage", "compact", "code-review"]);
    expect(searchMenu(menu, "co").best).toBe(1);
    expect(names("map")).toEqual(["project-map"]);
    expect(names("rev")[0]).toBe("code-review");
    expect(names("اعدادات")).toEqual(["settings", "project-map"]);
    expect(names("خَريطة")).toEqual(["project-map"]);
    expect(names("Claude project")).toEqual(["project-map"]);
    expect(names("zzzz")).toEqual([]);
    expect(names("  CLEAR ")).toEqual(["clear", "compact"]);
  });

  it("deduplicates canonical names and aliases while keeping provider dispatch precedence", () => {
    const skills: EngineCommand = { name: "COMPACT", description: "shadowed", skill: { provider: "claude-code", source: "user" } };
    const list = buildMenu([skills, ...engine, engine[1], { name: "new", description: "shadowed" }, { name: "next", description: "next", aliases: ["NEW", "review", "NEXT", "later", "LATER"] }]);
    expect(list.filter((c) => c.name.toLowerCase() === "compact")).toEqual([expect.objectContaining({ name: "compact", group: "engine" })]);
    expect(list.filter((c) => c.group === "skill")).toHaveLength(1);
    expect(list.find((c) => c.name === "next")?.aliases).toEqual(["later"]);
    expect(routeSlash("/new", [skills, ...engine])).toMatchObject({ kind: "seework", name: "clear" });
  });
});

describe("كتابة / في بداية المربع", () => {
  it("تفتح القائمة وتتفلتر لين تجي مسافة", () => {
    expect(menuQuery("/")).toBe("");
    expect(menuQuery("/co")).toBe("co");
    expect(menuQuery("/compact ")).toBeNull();
    expect(menuQuery("/compact تلخيص")).toBeNull();
    expect(menuQuery("اكتب /co")).toBeNull();
    expect(menuQuery("")).toBeNull();
  });

  it("مسار مثل /usr/bin ما يفتحها", () => {
    expect(menuQuery("/usr/bin")).toBeNull();
    expect(parseSlash("/usr/bin is missing")).toBeNull();
  });

  it("parseSlash: الاسم والمعطيات", () => {
    expect(parseSlash("/compact")).toEqual({ name: "compact", args: "" });
    expect(parseSlash("  /project-map  اشرح الهيكل ")).toEqual({ name: "project-map", args: "اشرح الهيكل" });
    expect(parseSlash("/plugin:skill a\nb")).toEqual({ name: "plugin:skill", args: "a\nb" });
    expect(parseSlash("مرحبا /compact")).toBeNull();
  });
});

describe("وين يروح النص", () => {
  it("أمر SeeWork (ومرادفاته) ينفّذه SeeWork مهما كانت قائمة المحرّك", () => {
    for (const [text, name] of [["/clear", "clear"], ["/new", "clear"], ["/reset", "clear"], ["/usage", "usage"], ["/cost", "usage"], ["/settings", "settings"], ["/help", "help"], ["/model opus", "model"]] as const) {
      expect(routeSlash(text, engine)).toMatchObject({ kind: "seework", name });
      expect(routeSlash(text, undefined)).toMatchObject({ kind: "seework", name });
    }
    expect(routeSlash("/CLEAR", engine)).toMatchObject({ kind: "seework", name: "clear" });
    expect(seeworkCommand("stats")).toBe("usage");
    expect(seeworkCommand("compact")).toBeUndefined();
  });

  it("أمر أو سكل في قائمة المحرّك (بالاسم أو المرادف): يروح للمحرّك كنص", () => {
    expect(routeSlash("/compact", engine)).toEqual({ kind: "engine" });
    expect(routeSlash("/project-map اشرح", engine)).toEqual({ kind: "engine" });
    expect(routeSlash("/review 12", engine)).toEqual({ kind: "engine" });
  });

  it("/config و/doctor (مو في القائمة): ما ينرسلون", () => {
    expect(routeSlash("/config", engine)).toEqual({ kind: "blocked", name: "config" });
    expect(routeSlash("/doctor", engine)).toEqual({ kind: "blocked", name: "doctor" });
    expect(terminalOnlyMessage("Claude Code")).toBe("هذا الأمر يحتاج إلى طرفية Claude Code نفسها.");
  });

  it("القائمة ما انجابت: need-list بدل ما نحكم", () => {
    expect(routeSlash("/compact", undefined)).toEqual({ kind: "need-list" });
  });

  it("نص عادي (أو مسار) يروح كما هو", () => {
    expect(routeSlash("اشرح لي الكود", engine)).toEqual({ kind: "text" });
    expect(routeSlash("/usr/bin/node مو شغّال", engine)).toEqual({ kind: "text" });
  });

  it("الأمر اللي له argument-hint يكتبه الاختيار في المربع، وغيره يُرسل مباشرة", () => {
    const menu = buildMenu(engine);
    expect(takesArgs(menu.find((c) => c.name === "compact")!)).toBe(true);
    expect(takesArgs(menu.find((c) => c.name === "project-map")!)).toBe(false);
    // أوامر SeeWork تتنفّذ فوراً
    expect(menu.filter((c) => c.group === "seework").some(takesArgs)).toBe(false);
  });
});

describe("لوحة المفاتيح", () => {
  it("الأسهم تتنقل، وEnter وTab يختاران، وEsc يقفل", () => {
    expect(menuKeyAction({ key: "ArrowDown" }, 3)).toBe("next");
    expect(menuKeyAction({ key: "ArrowUp" }, 3)).toBe("prev");
    expect(menuKeyAction({ key: "Enter" }, 3)).toBe("choose");
    expect(menuKeyAction({ key: "Tab" }, 3)).toBe("choose");
    expect(menuKeyAction({ key: "Escape" }, 3)).toBe("close");
    expect(menuKeyAction({ key: "Home" }, 3)).toBe("first");
    expect(menuKeyAction({ key: "End" }, 3)).toBe("last");
    expect(menuKeyAction({ key: "PageUp" }, 3)).toBe("page-prev");
    expect(menuKeyAction({ key: "PageDown" }, 3)).toBe("page-next");
  });

  it("Shift+Enter سطر جديد، وIME ما يختار، وحرف عادي يكمل للمربع", () => {
    expect(menuKeyAction({ key: "Enter", shiftKey: true }, 3)).toBeNull();
    expect(menuKeyAction({ key: "Enter", composing: true }, 3)).toBeNull();
    expect(menuKeyAction({ key: "Escape", composing: true }, 3)).toBeNull();
    expect(menuKeyAction({ key: "Tab", shiftKey: true }, 3)).toBeNull();
    expect(menuKeyAction({ key: "Home", modified: true }, 3)).toBeNull();
    expect(menuKeyAction({ key: "a" }, 3)).toBeNull();
  });

  it("قائمة فاضية: Esc بس، وEnter يكمل للإرسال (يطلع رسالة الأمر الغريب)", () => {
    expect(menuKeyAction({ key: "Escape" }, 0)).toBe("close");
    expect(menuKeyAction({ key: "Enter" }, 0)).toBeNull();
    expect(menuKeyAction({ key: "ArrowDown" }, 0)).toBeNull();
  });

  it("stepActive يلفّ من الآخر للأول والعكس", () => {
    expect(stepActive(0, 3, "next")).toBe(1);
    expect(stepActive(2, 3, "next")).toBe(0);
    expect(stepActive(0, 3, "prev")).toBe(2);
    expect(stepActive(0, 0, "next")).toBe(0);
    expect(stepActive(2, 12, "page-next")).toBe(7);
    expect(stepActive(2, 12, "page-prev")).toBe(0);
    expect(stepActive(2, 12, "last")).toBe(11);
  });
});

describe("عرض القائمة", () => {
  const items = buildMenu(engine);
  const render = (active = 0, extra: Partial<Parameters<typeof CommandMenu>[0]> = {}) =>
    renderToStaticMarkup(createElement(CommandMenu, { id: "m", items, active, engine: "claude-code", error: null, engineLabel: "Claude Code", loading: false, onPick: () => {}, onHover: () => {}, ...extra }));

  it("renders three named sections, LTR commands, and the skill provider and source", () => {
    const html = render();
    expect(html).toContain('role="listbox"');
    expect(html).toContain("أوامر SeeWork");
    expect(html).toContain("أوامر Claude Code");
    expect(html).toContain("المهارات");
    expect(html.match(/role="group"/g)).toHaveLength(3);
    expect(html).toContain('<span class="cmd-source"><bdi>Claude</bdi> · <bdi>المشروع</bdi></span>');
    expect(html).toMatch(/<bdi dir="ltr" class="cmd-name mono">\/compact<\/bdi>/);
    expect(html).toContain("&lt;optional custom summarization instructions&gt;");
    expect(html).toContain("خريطة وإعدادات المشروع");
    // العنوان مرة وحدة لكل مجموعة
    expect(html.match(/أوامر Claude Code/g)).toHaveLength(1);
    expect(html.match(/أوامر SeeWork/g)).toHaveLength(1);
  });

  it("العنصر الحالي aria-selected وله معرّف يشير له المربع", () => {
    const html = render(2);
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
    expect(html).toMatch(/id="m-opt-2"[^>]*aria-selected="true"/);
  });

  it("renders skill descriptions as text and uses a fixed label for unrecognized sources", () => {
    const html = render(0, { items: buildMenu([{
      name: "external-skill",
      description: "<img src=x onerror=alert(1)>",
      skill: { provider: "codex", source: "unknown" },
    }]) });
    expect(html).toContain("&lt;img");
    expect(html).not.toContain("<img");
    expect(html).toContain("<bdi>Codex</bdi> · <bdi>مصدر غير محدد</bdi>");
  });

  it("جاري الجلب وفشله وعدم وجود نتائج", () => {
    expect(render(0, { loading: true })).toContain("جارٍ جلب أوامر Claude Code");
    expect(render(0, { error: "تعذّر الجلب" })).toContain("تعذّر تحميل قائمة الأوامر");
    expect(render(0, { items: [] })).toContain("لا يوجد أمر مطابق");
  });
});

describe("زر الأوامر في مربع الكتابة", () => {
  const composer = (extra: Record<string, unknown> = {}) =>
    renderToStaticMarkup(
      createElement(Composer, {
        busy: false,
        cwd: "C:/p",
        engine: "claude-code",
        onSend: async () => {},
        onStop: () => {},
        onPickFolder: () => {},
        onPickEngine: () => {},
        engines: null,
        models: [],
        onPickModel: () => {},
        loadCommands: async () => [],
        onSeeWorkCommand: () => {},
        ...extra,
      }),
    );

  it("الإرفاق قبالة أدوات الإرسال، وقائمة الأوامر (تفتح بكتابة /) مقفلة افتراضياً", () => {
    const html = composer();
    expect(html).toMatch(/<textarea[^>]*aria-expanded="false"/);
    expect(html).not.toContain('role="listbox"');
    expect(html.indexOf('aria-label="إرفاق ملفات"')).toBeGreaterThan(-1);
    expect(html.indexOf('aria-label="إرفاق ملفات"')).toBeLessThan(html.indexOf('aria-label="إرسال"'));
  });

  it("الجلسة المقفلة: المربع والإرفاق معطّلة", () => {
    const html = composer({ disabled: true });
    expect(html).toMatch(/<textarea[^>]*disabled=""/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-label="إرفاق ملفات"/);
  });

  it("المربع combobox مرتبط بالقائمة", () => {
    expect(composer()).toMatch(/<textarea[^>]*role="combobox"[^>]*aria-haspopup="listbox"/);
  });

  it("يعرض سياق الجلسة والمسودة الفعلية في أجزاء المربع", () => {
    const html = composer({ branch: "seework/actual-branch", commands: engine, draft: { text: "/compact keep this", files: [{ id: "1", file: new File(["x"], "notes.txt") }], sending: false } });
    expect(html).toMatch(/<header class="composer-context">.*seework\/actual-branch.*<\/header>/);
    expect(html).toContain("notes.txt");
    expect(html).toMatch(/class="composer-command-badge">.*?\/compact/);
    expect(html).toMatch(/<textarea[^>]*>keep this<\/textarea>/);
    // زر الإملاء ما يبان قبل ما يثبت إنه متاح (test/voice-button.test.ts)
    expect(html).not.toContain('aria-label="الإملاء الصوتي"');
  });

  it("يتبع اتجاه المستند ويعرض تسميات إنجليزية في مستند إنجليزي", () => {
    vi.stubGlobal("document", { documentElement: { lang: "en", dir: "ltr" } });
    try {
      const html = composer();
      expect(html).toContain('aria-label="Chat composer"');
      expect(html).toContain('aria-label="Add attachments"');
      expect(html).toContain('aria-label="Send"');
      expect(html).not.toMatch(/<textarea[^>]*dir="rtl"/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("Plan Mode keeps cached external commands out of the menu", () => {
    const html = composer({ planMode: true, commands: engine, draft: { text: "/", files: [], sending: false } });
    expect(html).toContain("/clear");
    expect(html).not.toContain("/project-map");
    expect(html).not.toContain("/compact");
  });
});

describe("/help", () => {
  it("كل الأوامر مع وصفها ومرادفاتها، مقسومة حسب المصدر", () => {
    const html = renderToStaticMarkup(createElement(HelpDialog, { items: buildMenu(engine), engineLabel: "Claude Code", loading: false, onClose: () => {} }));
    for (const c of buildMenu(engine)) expect(html).toContain(`/${c.name}`);
    expect(html).toContain("أوامر SeeWork");
    expect(html).toContain("أوامر Claude Code");
    expect(html).toContain("المهارات");
    expect(html).toContain("/review");
    expect(html).toContain("جلسة جديدة في المجلد نفسه");
  });

  it("أوامر المحرّك لسا تنجاب: يقول جاري الجلب", () => {
    const html = renderToStaticMarkup(createElement(HelpDialog, { items: buildMenu([]), engineLabel: "Claude Code", loading: true, onClose: () => {} }));
    expect(html).toContain("جارٍ جلب القائمة");
  });
});
