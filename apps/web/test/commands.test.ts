import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FALLBACK_MODELS_BY_ENGINE, SEEWORK_COMMANDS, type EngineCommand } from "@seework/shared";
import { CommandMenu } from "../src/CommandMenu";
import { Composer } from "../src/Composer";
import { HelpDialog } from "../src/CommandDialogs";
import { buildMenu, filterMenu, seeworkCommand, menuKeyAction, menuQuery, parseSlash, routeSlash, stepActive, takesArgs, terminalOnlyMessage } from "../src/commands";

const engine: EngineCommand[] = [
  { name: "compact", description: "Clear conversation history but keep a summary in context", argumentHint: "<optional custom summarization instructions>" },
  { name: "oluza-remap", description: "خريطة المشروع" },
  { name: "code-review", description: "Review the diff", argumentHint: "[low|medium|high]", aliases: ["review"] },
];

describe("قائمة الأوامر", () => {
  it("أوامر SeeWork أولاً (clear وmodel وusage وsettings وhelp)، ثم أوامر المحرّك وسكلزه", () => {
    const menu = buildMenu(engine);
    expect(menu.filter((c) => c.group === "seework").map((c) => c.name)).toEqual(["clear", "model", "usage", "settings", "help"]);
    expect(menu.filter((c) => c.group === "engine").map((c) => c.name)).toEqual(["compact", "oluza-remap", "code-review"]);
    expect(menu.findIndex((c) => c.group === "engine")).toBe(SEEWORK_COMMANDS.length);
    expect(menu.find((c) => c.name === "compact")?.argumentHint).toBe("<optional custom summarization instructions>");
  });

  it("بدون أوامر محرّك (ما انجابت بعد): أوامر SeeWork بس", () => {
    expect(buildMenu([]).every((c) => c.group === "seework")).toBe(true);
  });

  it("التصفية: بداية الاسم أولاً، ثم جزء منه، ثم المرادف، ثم الوصف؛ الفاضي يرجّع الكل", () => {
    const menu = buildMenu(engine);
    expect(filterMenu(menu, "")).toHaveLength(menu.length);
    // compact وcode-review يبدأون بـ co، وusage عن طريق مرادفه cost
    expect(filterMenu(menu, "co").map((c) => c.name)).toEqual(["compact", "code-review", "usage"]);
    // جزء من الاسم
    expect(filterMenu(menu, "remap").map((c) => c.name)).toEqual(["oluza-remap"]);
    // مرادف
    expect(filterMenu(menu, "rev").map((c) => c.name)[0]).toBe("code-review");
    // الوصف
    expect(filterMenu(menu, "خريطة").map((c) => c.name)).toEqual(["oluza-remap"]);
    expect(filterMenu(menu, "zzzz")).toEqual([]);
    // الاسم أولاً، وبعده اللي وصفه يذكر clear
    expect(filterMenu(menu, "  CLEAR ").map((c) => c.name)).toEqual(["clear", "compact"]);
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
    expect(parseSlash("  /oluza-remap  اشرح الهيكل ")).toEqual({ name: "oluza-remap", args: "اشرح الهيكل" });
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
    expect(routeSlash("/oluza-remap اشرح", engine)).toEqual({ kind: "engine" });
    expect(routeSlash("/review 12", engine)).toEqual({ kind: "engine" });
  });

  it("/config و/doctor (مو في القائمة): ما ينرسلون", () => {
    expect(routeSlash("/config", engine)).toEqual({ kind: "blocked", name: "config" });
    expect(routeSlash("/doctor", engine)).toEqual({ kind: "blocked", name: "doctor" });
    expect(terminalOnlyMessage("Claude Code")).toBe("هذا الأمر يحتاج طرفية Claude Code نفسها.");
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
    expect(takesArgs(menu.find((c) => c.name === "oluza-remap")!)).toBe(false);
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
  });

  it("Shift+Enter سطر جديد، وIME ما يختار، وحرف عادي يكمل للمربع", () => {
    expect(menuKeyAction({ key: "Enter", shiftKey: true }, 3)).toBeNull();
    expect(menuKeyAction({ key: "Enter", composing: true }, 3)).toBeNull();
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
  });
});

describe("عرض القائمة", () => {
  const items = buildMenu(engine);
  const render = (active = 0, extra: Partial<Parameters<typeof CommandMenu>[0]> = {}) =>
    renderToStaticMarkup(createElement(CommandMenu, { id: "m", items, active, engineLabel: "Claude Code", loading: false, onPick: () => {}, onHover: () => {}, ...extra }));

  it("مجموعتان بعنوانهما، والاسم LTR، والـ argument-hint، والوصف", () => {
    const html = render();
    expect(html).toContain('role="listbox"');
    expect(html).toContain("أوامر SeeWork");
    expect(html).toContain("أوامر وسكلز Claude Code");
    expect(html).toMatch(/<bdi dir="ltr" class="cmd-name mono">\/compact<\/bdi>/);
    expect(html).toContain("&lt;optional custom summarization instructions&gt;");
    expect(html).toContain("خريطة المشروع");
    // العنوان مرة وحدة لكل مجموعة
    expect(html.match(/أوامر وسكلز Claude Code/g)).toHaveLength(1);
    expect(html.match(/أوامر SeeWork/g)).toHaveLength(1);
  });

  it("العنصر الحالي aria-selected وله معرّف يشير له المربع", () => {
    const html = render(2);
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
    expect(html).toMatch(/id="m-opt-2"[^>]*aria-selected="true"/);
  });

  it("جاري الجلب وفشله وعدم وجود نتائج", () => {
    expect(render(0, { loading: true })).toContain("جاري جلب أوامر Claude Code");
    expect(render(0, { error: "تعذّر الجلب" })).toContain("تعذّر الجلب");
    expect(render(0, { items: [] })).toContain("ما فيه أمر يطابق");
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
        checking: false,
        onRecheck: () => {},
        modelsByEngine: FALLBACK_MODELS_BY_ENGINE,
        onPickModel: () => {},
        loadCommands: async () => [],
        onSeeWorkCommand: () => {},
        ...extra,
      }),
    );

  it("زر «الأوامر» جنب زر الإرسال (قبله)، والقائمة مقفلة افتراضياً", () => {
    const html = composer();
    expect(html).toContain('aria-label="الأوامر"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('role="listbox"');
    expect(html.indexOf('aria-label="الأوامر"')).toBeLessThan(html.indexOf('aria-label="إرسال"'));
  });

  it("الجلسة المقفلة: الزر معطّل", () => {
    expect(composer({ disabled: true })).toMatch(/<button[^>]*aria-label="الأوامر"[^>]*disabled=""|<button[^>]*disabled=""[^>]*aria-label="الأوامر"/);
  });

  it("المربع combobox مرتبط بالقائمة", () => {
    expect(composer()).toMatch(/<textarea[^>]*role="combobox"[^>]*aria-haspopup="listbox"/);
  });
});

describe("/help", () => {
  it("كل الأوامر مع وصفها ومرادفاتها، مقسومة حسب المصدر", () => {
    const html = renderToStaticMarkup(createElement(HelpDialog, { items: buildMenu(engine), engineLabel: "Claude Code", loading: false, onClose: () => {} }));
    for (const c of buildMenu(engine)) expect(html).toContain(`/${c.name}`);
    expect(html).toContain("أوامر SeeWork");
    expect(html).toContain("أوامر وسكلز Claude Code");
    expect(html).toContain("/review");
    expect(html).toContain("جلسة جديدة بنفس المجلد");
  });

  it("أوامر المحرّك لسا تنجاب: يقول جاري الجلب", () => {
    const html = renderToStaticMarkup(createElement(HelpDialog, { items: buildMenu([]), engineLabel: "Claude Code", loading: true, onClose: () => {} }));
    expect(html).toContain("جاري جلب القائمة");
  });
});
