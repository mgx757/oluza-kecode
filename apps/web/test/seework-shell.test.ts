import { describe, expect, it } from "vitest";
import type { SessionInfo } from "@seework/shared";
import { pendingNotices } from "../src/seework/Shell";
import { MS_PATHS } from "../src/seework/icons.gen";
import type { FeedItem } from "../src/useServer";

const session = (id: string, status: SessionInfo["status"], engine = "claude-code"): SessionInfo => ({ id, status, engine, cwd: `C:/p/${id}`, createdAt: 1, lastActivity: 1 } as unknown as SessionInfo);

describe("SeeWork: التنبيهات", () => {
  it("جلسة فيها طلب معلّق أو تنتظر قرار تطلع تنبيه، والباقي لا", () => {
    const feeds = { a: [{ kind: "edit", state: "pending" } as unknown as FeedItem], b: [{ kind: "edit", state: "approved" } as unknown as FeedItem] };
    const out = pendingNotices([session("a", "running"), session("b", "idle"), session("c", "awaiting-answer", "codex")], feeds, {}, (s) => `t-${s.id}`, 1);
    expect(out.map((n) => n.sessionId)).toEqual(["a", "c"]);
    expect(out[0].title).toBe("موافقة مطلوبة: Claude");
    expect(out[1].detail.startsWith("t-c · ")).toBe(true);
  });

  it("الجلسة المنقطعة ما تطلع", () => {
    expect(pendingNotices([session("a", "awaiting-approval")], {}, { a: true }, () => "", 1)).toEqual([]);
  });
});

describe("SeeWork: أيقونات التصميم", () => {
  it("كل أيقونات ملفات Stitch موجودة", () => {
    const design = "add add_comment analytics arrow_back arrow_upward attach_file auto_awesome bolt chat_bubble chat_bubble_outline check check_circle checklist chevron_left chevron_right close cloud cloud_download cloud_upload code commit create_new_folder crop_square data_usage difference dock_to_right done_all download edit_document expand_more folder folder_open format_list_bulleted history home inventory_2 light_mode lightbulb link logout mic more_horiz notifications open_in_new pending power_settings_new psychology push_pin radio_button_unchecked rate_review refresh remove schedule search settings shield smart_toy sync terminal tune verified_user view_quilt visibility_off".split(" ");
    for (const name of design) expect(MS_PATHS[name as keyof typeof MS_PATHS], name).toMatch(/^M/);
  });
});
