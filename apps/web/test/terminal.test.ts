import { describe, expect, it } from "vitest";
import { MAX_TERMINAL_INPUT_CHARS, type ClientCommand, type ServerEvent } from "@seework/shared";
import { TERMINAL_ATTR, inTerminal } from "../src/keys";
import { isShortcut } from "../src/shortcuts";
import { cardKeyAction } from "../src/risk";
import { CLIENT_BUFFER_CHARS, TERMINAL_MIN_HEIGHT, TerminalStore, clampTerminalHeight, exitLabel, inputCommands } from "../src/terminals";
import { emptyState, reducer, type FeedItem, type State } from "../src/useServer";

/** عنصر وهمي: closest يلقى الطرفية لو العنصر داخلها، وحقل الكتابة لو هو textarea */
const target = (opts: { terminal?: boolean; textarea?: boolean }) => ({
  closest: (sel: string) => {
    if (sel === `[${TERMINAL_ATTR}]`) return opts.terminal ? {} : null;
    if (sel.includes("textarea")) return opts.textarea ? {} : null;
    return null;
  },
});
const key = (code: string, t: unknown, mods: Partial<{ ctrlKey: boolean; altKey: boolean; metaKey: boolean }> = {}) => ({ code, ctrlKey: false, altKey: false, metaKey: false, ...mods, target: t as EventTarget });

describe("الاختصارات والتركيز داخل الطرفية", () => {
  it("Y وN ما يشتغلون والتركيز داخل الطرفية؛ برّاها يشتغلون", () => {
    // xterm يكتب في textarea مخفية داخل حاوية الطرفية
    const inTerm = target({ terminal: true, textarea: true });
    expect(cardKeyAction(key("KeyY", inTerm))).toBeNull();
    expect(cardKeyAction(key("KeyN", inTerm))).toBeNull();
    // حتى لو xterm ما استخدم textarea (عنصر عادي داخل الحاوية)
    const inTermPlain = target({ terminal: true });
    expect(cardKeyAction(key("KeyY", inTermPlain))).toBeNull();
    expect(cardKeyAction(key("KeyN", inTermPlain))).toBeNull();
    // على البطاقة نفسها
    const card = target({});
    expect(cardKeyAction(key("KeyY", card))).toBe("approve");
    expect(cardKeyAction(key("KeyN", card))).toBe("reject");
  });

  it("التركيز في الطرفية + ضغط Y = البطاقة باقية معلّقة وما ينرسل أي موافقة", () => {
    const req: FeedItem = { kind: "request", key: "r1", request: { id: "r1", tool: "Bash", input: { command: "npm install x" } }, state: "pending" };
    let state: State = emptyState();
    state = { ...state, feeds: { s1: [req] } };
    const sent: ClientCommand[] = [];
    // نفس مسار onCardKey في Chat: القرار من cardKeyAction، والموافقة ترسل approve
    const press = (code: string, t: unknown) => {
      const action = cardKeyAction(key(code, t));
      if (action === "approve") sent.push({ type: "approve", sessionId: "s1", id: "r1" });
      if (action === "reject") sent.push({ type: "reject", sessionId: "s1", id: "r1" });
    };
    for (const c of "yyyynnnny") press(c === "y" ? "KeyY" : "KeyN", target({ terminal: true, textarea: true }));
    expect(sent).toEqual([]);
    // ما وصل approval-resolved، فالحالة باقية pending
    expect(state.feeds.s1[0]).toMatchObject({ state: "pending" });
    state = reducer(state, { type: "event", event: { type: "terminal-output", terminalId: "t1", data: "y" } });
    expect(state.feeds.s1[0]).toMatchObject({ state: "pending" });
  });

  it("inTerminal يتعرف على أي عنصر داخل حاوية الطرفية، وCtrl+` هو الاستثناء الوحيد", () => {
    expect(inTerminal(target({ terminal: true }) as unknown as EventTarget)).toBe(true);
    expect(inTerminal(target({}) as unknown as EventTarget)).toBe(false);
    expect(inTerminal(null)).toBe(false);
    expect(isShortcut({ ctrlKey: true, code: "Backquote" }, "terminal")).toBe(true);
    expect(isShortcut({ ctrlKey: true, shiftKey: true, code: "Backquote" }, "terminal")).toBe(false);
    expect(isShortcut({ ctrlKey: false, code: "Backquote" }, "terminal")).toBe(false);
  });
});

describe("مخزن الطرفيات", () => {
  const ev = (e: ServerEvent) => e;

  it("فتح وإخراج وخروج، واختيار الطرفية اللي طلبناها", () => {
    const st = new TerminalStore();
    st.requestOpen("s1");
    expect(st.handle(ev({ type: "terminal-opened", terminalId: "t1", sessionId: "s1", shell: "powershell" }))).toBe(true);
    expect(st.lastRequestedOpen?.terminalId).toBe("t1");
    const got: string[] = [];
    st.subscribeData("t1", (e) => e.kind === "data" && got.push(e.data));
    st.handle(ev({ type: "terminal-output", terminalId: "t1", data: "abc" }));
    expect(got).toEqual(["abc"]);
    expect(st.buffered("t1")).toBe("abc");
    st.handle(ev({ type: "terminal-exit", terminalId: "t1", code: 2 }));
    expect(st.list("s1")[0].exited).toEqual({ code: 2 });
    expect(exitLabel(2)).toBe("انتهت الطرفية (الكود 2)");
    expect(exitLabel(null)).toBe("انتهت الطرفية");
  });

  it("إعادة الاتصال: نفس الطرفية تنمسح وتنرسم من المخرجات المعادة، والغائبة عن sync تنتهي", () => {
    const st = new TerminalStore();
    st.handle(ev({ type: "terminal-opened", terminalId: "t1", sessionId: "s1", shell: "bash" }));
    st.handle(ev({ type: "terminal-opened", terminalId: "t2", sessionId: "s1", shell: "bash" }));
    st.handle(ev({ type: "terminal-output", terminalId: "t1", data: "قديم" }));
    const events: string[] = [];
    st.subscribeData("t1", (e) => events.push(e.kind));
    // الخادم يعيد t1 فقط (t2 ضاعت بإعادة تشغيله)
    st.handle(ev({ type: "terminal-opened", terminalId: "t1", sessionId: "s1", shell: "bash" }));
    st.handle(ev({ type: "terminal-output", terminalId: "t1", data: "قديم+جديد" }));
    st.handle(ev({ type: "sync", sessionIds: ["s1"], terminalIds: ["t1"] }));
    expect(events).toEqual(["reset", "data"]);
    expect(st.buffered("t1")).toBe("قديم+جديد");
    expect(st.list("s1").find((t) => t.id === "t1")!.exited).toBeUndefined();
    expect(st.list("s1").find((t) => t.id === "t2")!.exited).toEqual({ code: null });
  });

  it("الطرفية اللي قفلها المستخدم تختفي بدل سطر «انتهت»، وحذف الجلسة يشيل طرفياتها", () => {
    const st = new TerminalStore();
    st.handle(ev({ type: "terminal-opened", terminalId: "t1", sessionId: "s1", shell: "bash" }));
    st.handle(ev({ type: "terminal-opened", terminalId: "t2", sessionId: "s1", shell: "bash" }));
    st.markClosing("t1");
    st.handle(ev({ type: "terminal-exit", terminalId: "t1", code: 0 }));
    expect(st.list("s1").map((t) => t.id)).toEqual(["t2"]);
    st.handle(ev({ type: "session-deleted", sessionId: "s1" }));
    expect(st.list("s1")).toEqual([]);
  });

  it("المخرجات المحفوظة محدودة", () => {
    const st = new TerminalStore();
    st.handle(ev({ type: "terminal-opened", terminalId: "t1", sessionId: "s1", shell: "bash" }));
    for (let i = 0; i < 30; i++) st.handle(ev({ type: "terminal-output", terminalId: "t1", data: "x".repeat(10_000) }));
    expect(st.buffered("t1").length).toBeLessThanOrEqual(CLIENT_BUFFER_CHARS);
  });

  it("اللصق الطويل يتقسم لرسائل ضمن حد الخادم", () => {
    const cmds = inputCommands("t1", "a".repeat(MAX_TERMINAL_INPUT_CHARS * 2 + 5));
    expect(cmds).toHaveLength(3);
    for (const c of cmds) expect(c.type === "terminal-input" && c.data.length <= MAX_TERMINAL_INPUT_CHARS).toBe(true);
  });

  it("ارتفاع اللوحة بين 120 و70٪ من النافذة", () => {
    expect(clampTerminalHeight(50, 1000)).toBe(TERMINAL_MIN_HEIGHT);
    expect(clampTerminalHeight(900, 1000)).toBe(700);
    expect(clampTerminalHeight(300, 1000)).toBe(300);
  });
});
