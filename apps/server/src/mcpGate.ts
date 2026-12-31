import type { McpLaunch } from "./engines/types.js";
import { clip, redactSecrets, scope } from "./log.js";
import { McpClient, McpExpired, McpUnauthorized, type McpResult, type McpTool } from "./mcpClient.js";
import { launchMcp } from "./mcpServers.js";
import { askApproval } from "./sessionAsk.js";
import type { Session } from "./session.js";

/**
 * وسيط خوادم MCP والتطبيقات المربوطة للمحرّكات اللي تشغّل خوادمها بنفسها (وكلاء ACP وOpenCode).
 * المحرّك يشوف خادماً محلياً باسم seework-<الاسم> (seework-mcp.mjs)، وSeeWork هو اللي يتصل بالخادم الحقيقي:
 *  - المفاتيح ما توصل للوكيل ولا لبيئته.
 *  - كل استدعاء يمر على موافقات SeeWork، حتى مع وكيل ما يسأل بنفسه قبل أدوات MCP.
 * Claude وCodex ياخذون الخوادم مباشرة (موافقتهم متحقق منها)، فما يمرون من هنا.
 */

const log = scope("server");

/** ما انطلبت أداة منه: ينقفل، ويتصل من جديد مع أول طلب */
const IDLE_MS = 15 * 60_000;

interface Entry {
  client: McpClient;
  tools: Promise<McpTool[]>;
  idle?: NodeJS.Timeout;
  busy: number;
}

const failed = (text: string): McpResult => ({ content: [{ type: "text", text }], isError: true });

export class McpGate {
  private readonly sessions = new Map<string, Map<string, Entry>>();
  /** خوادم بلّغنا المستخدم إنها ما اتصلت، مرة لكل محادثة */
  private readonly told = new Set<string>();

  constructor(private readonly deps: { launch?: () => McpLaunch[]; idleMs?: number } = {}) {}

  private entry(s: Session, name: string): Entry {
    const all = this.sessions.get(s.id) ?? new Map<string, Entry>();
    this.sessions.set(s.id, all);
    const old = all.get(name);
    if (old) return old;
    const launch = (this.deps.launch ?? launchMcp)().find((l) => l.name === name);
    if (!launch) throw new Error(`The MCP server "${name}" is off or was removed in SeeWork.`);
    const client: McpClient = new McpClient(launch, {
      cwd: s.cwd,
      onClose: () => {
        const e = all.get(name);
        if (e?.client !== client) return;
        clearTimeout(e.idle);
        all.delete(name);
      },
    });
    // بعد ما ينحفظ: فشل فوري (أمر ما ينشغّل) لازم يلقاه ويشيله
    const entry: Entry = { client, tools: Promise.resolve().then(() => client.connect()), busy: 0 };
    entry.tools.catch(() => {});
    all.set(name, entry);
    this.rest(entry);
    return entry;
  }

  private rest(e: Entry) {
    clearTimeout(e.idle);
    e.idle = setTimeout(() => (e.busy ? this.rest(e) : void e.client.close()), this.deps.idleMs ?? IDLE_MS);
    e.idle.unref();
  }

  /** أدوات الخادم؛ ما يرمي: خادم ما اتصل = بدون أدوات، والمستخدم يوصله السبب مرة */
  async tools(s: Session, name: string): Promise<McpTool[]> {
    if (s.closed || s.planning) return [];
    try {
      return await this.fresh(s, name, async (e) => e.tools);
    } catch (err) {
      const reason = clip(redactSecrets((err as Error).message), 200);
      log.warn("لم يتصل خادم MCP", { sessionId: s.id, data: { server: name, reason } });
      const key = `${s.id}/${name}`;
      if (!this.told.has(key) && !s.closed) {
        this.told.add(key);
        s.publish({ type: "notice", sessionId: s.id, text: `تعذّر الاتصال بـ ${name}، فسيكمل الوكيل بدون أدواته. (${reason})` });
      }
      return [];
    }
  }

  async call(s: Session, name: string, tool: string, args: unknown, signal: AbortSignal): Promise<McpResult> {
    if (s.closed) return failed("The session is closed.");
    if (s.planning) return failed("Plan mode is read-only, so this tool is not available.");
    const input = args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
    try {
      const known = await this.fresh(s, name, async (e) => (await e.tools).some((t) => t.name === tool));
      if (!known) return failed(`Unknown tool: ${tool}`);
      const adapter = s.adapter;
      const decision = await askApproval(s, { kind: "tool", tool: `mcp__${name}__${tool}`, input, signal }, { engine: s.engine, planning: () => s.planning, active: () => !s.closed && s.adapter === adapter, engineSessionId: () => s.engineSessionId });
      if (!decision.approved) return failed(`The user did not approve this tool${decision.reason ? `: ${decision.reason}` : "."}`);
      s.log.info("استدعاء أداة من خادم MCP", { data: { server: name, tool: clip(tool, 80) } });
      return await this.fresh(s, name, async (e) => {
        await e.tools;
        e.busy++;
        try {
          return await e.client.call(tool, input, signal);
        } finally {
          e.busy--;
          this.rest(e);
        }
      });
    } catch (err) {
      return failed(redactSecrets((err as Error).message));
    }
  }

  /** المفتاح أو جلسة الخادم تنتهي والاتصال مفتوح: نتصل مرة ثانية بالمفتاح الحالي (التطبيقات المربوطة تجدده). الطلب المرفوض ما تنفّذ */
  private async fresh<T>(s: Session, name: string, run: (e: Entry) => Promise<T>): Promise<T> {
    const first = this.entry(s, name);
    try {
      return await run(first);
    } catch (err) {
      if (!(err instanceof McpUnauthorized || err instanceof McpExpired)) throw err;
      await first.client.close();
      return run(this.entry(s, name));
    }
  }

  async closeSession(id: string): Promise<void> {
    const all = this.sessions.get(id);
    this.sessions.delete(id);
    for (const key of this.told) if (key.startsWith(`${id}/`)) this.told.delete(key);
    await Promise.all([...(all?.values() ?? [])].map((e) => e.client.close()));
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.sessions.keys()].map((id) => this.closeSession(id)));
  }
}
