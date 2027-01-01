import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserElement, VisualTarget } from "@seework/shared";
import { browserStore } from "../src/browserStore";
import { VisualEditor, visualRequest } from "../src/VisualEditor";

const styles = { color: "rgb(0, 0, 0)", "background-color": "rgba(0, 0, 0, 0)", "font-size": "16px", "font-weight": "400", padding: "4px 8px", margin: "0px", "border-radius": "0px" };
const el: BrowserElement = { tag: "button", html: "<button>", text: "Save", selector: "button", components: [], source: "", styles: "", box: { x: 0, y: 0, width: 1, height: 1 }, visual: { text: "Save", styles } };
const edit = { text: "Buy", styles: { color: "#ff0000", padding: "9px" } };
const targets: VisualTarget[] = [{ what: "text", file: "a.html", line: 3 }, { what: "color", file: "a.css", line: 7, selector: ".btn", count: 4 }, { what: "padding", why: "complex", selector: ".btn" }];

describe("المحرر البصري", () => {
  beforeEach(() => browserStore.patch("s", { picked: el, visual: { edit, targets, req: 1 } }));

  it("يعرض مكان كل تغيير، وكم عنصر يتأثر، واللي يحتاج الوكيل", () => {
    const html = renderToStaticMarkup(<VisualEditor sessionId="s" el={el} view={{ edit, targets }} connected send={vi.fn()} onAsk={vi.fn()} onBack={vi.fn()} />);
    for (const text of ["a.css:7", "a.html:3", "يغيّر 4 عناصر", "يحتاج إلى الوكيل", "احفظ في الكود", "اطلبه من الوكيل"]) expect(html).toContain(text);
  });

  it("طلب الوكيل فيه الباقي بس، من القيمة للقيمة", () => {
    expect(visualRequest(el, edit, targets)).toContain("- padding: 4px 8px -> 9px");
    expect(visualRequest(el, edit, targets)).not.toContain("color:");
    expect(visualRequest(el, edit)).toContain('- text: "Save" -> "Buy"');
  });

  it("بعد الحفظ: المحفوظ صار الأصلي والباقي تعديل، والتراجع يرجّع العنصر، ورد قديم ما ينعرض", () => {
    browserStore.handle({ type: "browser-visual", sessionId: "s", req: 0, error: "old" });
    expect(browserStore.get("s").visual!.error).toBeUndefined();
    browserStore.handle({ type: "browser-visual", sessionId: "s", req: 1, targets, saved: true });
    const v = browserStore.get("s");
    expect(v.picked!.visual).toMatchObject({ text: "Buy", styles: { color: "#ff0000", padding: "4px 8px" } });
    expect(v.visual!.edit).toEqual({ styles: { padding: "9px" } });
    browserStore.patch("s", { visual: { ...v.visual!, req: 2 } });
    browserStore.handle({ type: "browser-visual", sessionId: "s", req: 2, undone: true });
    expect(browserStore.get("s").picked).toBe(el);
    expect(browserStore.get("s").visual).toEqual({ edit: { styles: {} } });
  });
});
