import { TEAM_REQUEST_LIMIT_PER_MIN, TEAM_ROOM_MAX_MEMBERS, TEAM_SEND_LIMIT_PER_MIN, TEAM_TITLE_MAX, checkTeamBody, cleanTeamText, createRateLimiter, isTeamId, type TeamCommand, type TeamEvent } from "@seework/shared";
import { scope } from "../log.js";
import { TeamError, type TeamBackend } from "./backend.js";
import { MockTeamBackend } from "./mock.js";

const log = scope("team");

const COMMANDS: ReadonlySet<string> = new Set<TeamCommand["type"]>(["team-state", "team-send", "team-request", "team-respond", "team-read", "team-create-room"]);
export const isTeamCommand = (cmd: { type: string }): cmd is TeamCommand => COMMANDS.has(cmd.type);

/** مصدر البيانات حسب SEEWORK_TEAM (الافتراضي mock، وهو الوحيد المتوفر حالياً) */
export function createTeamBackend(name = process.env.SEEWORK_TEAM || "mock"): TeamBackend {
  if (name !== "mock") log.warn("مصدر بيانات الفريق غير معروف؛ نستخدم التجريبي", { data: { name: name.slice(0, 40) } });
  return new MockTeamBackend();
}

/** معرّف داخلي (محادثة، رسالة، طلب، clientId): نص قصير بدون مسافات */
function id(v: unknown, what: string): string {
  if (typeof v !== "string" || !/^[\w-]{1,100}$/.test(v)) throw new TeamError(`${what} غير صالح.`);
  return v;
}
const optId = (v: unknown, what: string) => (v === undefined ? undefined : id(v, what));

/** أوامر الفريق: التحقق والحدود هنا، والبيانات والصلاحيات عند المصدر. نصوص الرسائل ما تُكتب في السجل */
export class TeamService {
  // الحدود للحساب كله، مو لكل اتصال (إعادة الاتصال ما تصفّرها)
  private readonly sendLimit = createRateLimiter(TEAM_SEND_LIMIT_PER_MIN, 60_000);
  private readonly requestLimit = createRateLimiter(TEAM_REQUEST_LIMIT_PER_MIN, 60_000);
  private readonly off: () => void;

  constructor(
    private readonly backend: TeamBackend,
    private readonly broadcast: (e: TeamEvent) => void,
  ) {
    this.off = backend.subscribe((e) => {
      if (e.kind === "message") broadcast({ type: "team-message", message: e.message });
      else if (e.kind === "conversation") broadcast({ type: "team-conversation", conversation: e.conversation });
      else broadcast({ type: "team-request", request: e.request });
    });
  }

  async handle(cmd: TeamCommand, reply: (e: TeamEvent) => void): Promise<void> {
    try {
      await this.run(cmd, reply);
    } catch (err) {
      const known = err instanceof TeamError;
      if (known) log.warn("رُفض أمر فريق", { data: { command: cmd.type, reason: err.message } });
      else log.error("فشل أمر فريق", { data: { command: cmd.type, error: (err as Error)?.name ?? "Error" } });
      const echo = (k: "clientId" | "reqId" | "conversationId") => {
        const v = (cmd as Record<string, unknown>)[k];
        return typeof v === "string" ? { [k]: v.slice(0, 100) } : {};
      };
      reply({ type: "team-error", command: cmd.type, message: known ? err.message : "تعذّر تنفيذ الطلب. جرّب مرة ثانية.", ...echo("clientId"), ...echo("reqId"), ...echo("conversationId") });
    }
  }

  close() {
    this.off();
    this.backend.close();
  }

  private async run(cmd: TeamCommand, reply: (e: TeamEvent) => void): Promise<void> {
    switch (cmd.type) {
      case "team-state": {
        if (cmd.conversationId === undefined) return reply({ type: "team-state", state: await this.backend.state() });
        return reply({ type: "team-state", page: await this.backend.history(id(cmd.conversationId, "معرّف المحادثة"), optId(cmd.before, "معرّف الرسالة")) });
      }
      case "team-send": {
        const conversationId = id(cmd.conversationId, "معرّف المحادثة");
        const clientId = id(cmd.clientId, "معرّف الرسالة");
        const replyTo = optId(cmd.replyTo, "معرّف الرد");
        const body = checkTeamBody(cmd.body);
        if (!body.ok) throw new TeamError(body.error);
        if (!this.sendLimit.allow()) throw new TeamError(`تجاوزت ${TEAM_SEND_LIMIT_PER_MIN} رسالة في الدقيقة. انتظر شوي ثم أعد المحاولة.`);
        const r = await this.backend.send({ conversationId, body: body.body, clientId, ...(replyTo !== undefined ? { replyTo } : {}) });
        this.broadcast({ type: "team-message", message: r.message, clientId });
        return this.broadcast({ type: "team-conversation", conversation: r.conversation });
      }
      case "team-request": {
        const reqId = id(cmd.reqId, "معرّف الأمر");
        if (!isTeamId(cmd.publicId)) throw new TeamError("صيغة المعرّف غير صحيحة (OS-XXXX-XXXX).");
        this.limitRequest();
        return this.broadcast({ type: "team-request", request: await this.backend.request(cmd.publicId), reqId });
      }
      case "team-respond": {
        const reqId = id(cmd.reqId, "معرّف الأمر");
        const requestId = id(cmd.requestId, "معرّف الطلب");
        if (cmd.action !== "accept" && cmd.action !== "decline" && cmd.action !== "block") throw new TeamError("رد غير معروف.");
        const r = await this.backend.respond(requestId, cmd.action);
        if (r.conversation) this.broadcast({ type: "team-conversation", conversation: r.conversation });
        return this.broadcast({ type: "team-request", request: r.request, reqId });
      }
      case "team-read":
        return this.broadcast({ type: "team-conversation", conversation: await this.backend.read(id(cmd.conversationId, "معرّف المحادثة")) });
      case "team-create-room": {
        const reqId = id(cmd.reqId, "معرّف الأمر");
        const title = typeof cmd.title === "string" ? cleanTeamText(cmd.title).replace(/\s+/g, " ") : "";
        if (!title) throw new TeamError("اسم الغرفة مطلوب.");
        if ([...title].length > TEAM_TITLE_MAX) throw new TeamError(`اسم الغرفة ${TEAM_TITLE_MAX} حرفاً على الأكثر.`);
        if (!Array.isArray(cmd.members) || !cmd.members.every(isTeamId)) throw new TeamError("قائمة الأعضاء غير صالحة.");
        const members = [...new Set(cmd.members)];
        if (!members.length) throw new TeamError("اختر عضواً واحداً على الأقل.");
        if (members.length >= TEAM_ROOM_MAX_MEMBERS) throw new TeamError(`الغرفة ${TEAM_ROOM_MAX_MEMBERS} عضواً على الأكثر.`);
        this.limitRequest();
        return this.broadcast({ type: "team-conversation", conversation: await this.backend.createRoom(title, members), reqId });
      }
    }
  }

  private limitRequest() {
    if (!this.requestLimit.allow()) throw new TeamError("طلبات كثيرة في وقت قصير. انتظر دقيقة ثم جرّب.");
  }
}
