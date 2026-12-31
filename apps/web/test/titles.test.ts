import { describe, expect, it } from "vitest";
import type { SessionInfo } from "@seework/shared";
import { NEW_CHAT_TITLE, sessionTitle } from "../src/titles";
import type { FeedItem } from "../src/useServer";

const zero = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 };
const session = (scratch: boolean, usage = zero): SessionInfo => ({
  id: "s",
  cwd: "C:\tmp\q",
  workspace: { mode: "direct", originalDir: scratch ? "" : "D:\proj", git: false, ...(scratch ? { scratch: true } : {}) },
  engine: "claude-code",
  status: "idle",
  usage,
  createdAt: Date.parse("2026-12-03T15:34:00"),
  lastActivity: 0,
});
const user = (text: string): FeedItem => ({ kind: "user", key: "u", text });

describe("عنوان الجلسة", () => {
  it("محادثة سريعة بلا رسائل: «محادثة جديدة»", () => {
    expect(sessionTitle(session(true), undefined, [])).toBe(NEW_CHAT_TITLE);
    // ما انحمّلت بعد، وما استهلكت ولا توكن
    expect(sessionTitle(session(true), undefined, undefined)).toBe(NEW_CHAT_TITLE);
  });

  it("أول رسالة تحط العنوان", () => {
    expect(sessionTitle(session(true), undefined, [user("كيف أطابق رقم جوال؟\nسطر ثاني")])).toBe("كيف أطابق رقم جوال؟");
    expect(sessionTitle(session(true), "عنوان محفوظ", [])).toBe("عنوان محفوظ");
  });

  it("محادثة فيها استهلاك وسجلها ما انحمّل: تاريخ البداية، مو «جديدة»", () => {
    expect(sessionTitle(session(true, { ...zero, inputTokens: 10 }), undefined, undefined)).toMatch(/^جلسة /);
  });

  it("التاريخ والوقت كل واحد معزول لحاله، عشان قص التبويب الضيق ياخذ من الوقت مو من أول التاريخ", () => {
    expect(sessionTitle(session(false), undefined, [])).toMatch(/^جلسة \u2066\d{2}\/\d{2}\u2069 · \u2066\d{2}:\d{2}\u2069$/);
  });

  it("جلسة مشروع فاضية تبقى بتاريخها", () => {
    expect(sessionTitle(session(false), undefined, [])).toMatch(/^جلسة /);
  });
});
