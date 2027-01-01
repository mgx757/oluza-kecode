import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { callsInText, chat, setChatFetch } from "../src/engines/openaiChat.js";
import { fitHistory, pruneImages, pruneResults, retryScale, HuomAdapter } from "../src/engines/huom.js";
import type { ApprovalDecision, ApprovalRequest, EngineHost, EngineStartOptions, SavedAttachment, SeeWorkToolSpec, TurnResult } from "../src/engines/types.js";
import { autoTargets, chatTargets, checkProviders, setProviderBackends, type ChatTarget } from "../src/providers.js";

const KEY = "sk-provider-test-123456";
type Body = { model: string; messages: { role: string; content: string; tool_call_id?: string }[]; tools?: { function: { name: string } }[] };
let dir: string;
let sent: { url: string; auth: string | null; redirect?: RequestRedirect; body: Body }[];
let replies: (Response | Error | ((signal: AbortSignal) => Promise<Response>))[];
let free: string[];
/** نماذج ترى الصور */
let seeing: string[];
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

const sse = (...events: object[]) => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n");
const say = (text: string) => sse({ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 2 } });
const ask = (name: string, args: string, id = "c1") => sse(
  { choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: args.slice(0, 3) } }] } }] },
  { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(3) } }] }, finish_reason: "tool_calls" }] },
);

beforeEach(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "sw-engine-"));
  sent = [];
  replies = [];
  free = ["a/big:free", "b/small:free"];
  seeing = [];
  setProviderBackends({
    store: (id) => ({ get: () => (id === "openrouter" ? KEY : null), set: () => {}, delete: () => {} }),
    fetch: (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/api/v1/key")) return Response.json({ data: {} });
      if (url.endsWith("/api/v1/models")) return Response.json({ data: [
        ...free.map((id, i) => ({ id, name: id, context_length: 90000 - i * 1000, architecture: { input_modalities: seeing.includes(id) ? ["text", "image"] : ["text"] }, pricing: { prompt: "0", completion: "0" }, supported_parameters: ["tools"] })),
        { id: "c/paid", name: "C", context_length: 200000, pricing: { prompt: "0.1", completion: "0.1" }, supported_parameters: ["tools"] },
      ] });
      throw new TypeError("fetch failed");
    }) as typeof fetch,
  });
  setChatFetch((async (input: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(input), auth: new Headers(init?.headers).get("authorization"), redirect: init?.redirect, body: JSON.parse(String(init?.body)) as Body });
    const r = replies.shift();
    if (!r) throw new Error("no reply prepared");
    if (r instanceof Error) throw r;
    return typeof r === "function" ? r(init!.signal!) : r;
  }) as typeof fetch);
  await checkProviders();
});
afterEach(() => {
  setChatFetch(null);
  rmSync(dir, { recursive: true, force: true });
});

retryScale.value = 0.001;
const spec = (name: string): SeeWorkToolSpec => ({ name, description: name, inputSchema: { type: "object", properties: {}, additionalProperties: false } });
function run(opts: Partial<EngineStartOptions> = {}, decide: (r: ApprovalRequest) => ApprovalDecision = () => ({ approved: false })) {
  const log: string[] = [];
  const called: { name: string; args: unknown }[] = [];
  let done: ((r: TurnResult) => void) | null = null;
  let engineId = "";
  const host = {
    onText: (t: string) => log.push(`text:${t}`), onTextDelta: (t: string, first: boolean) => log.push(`${first ? "first" : "delta"}:${t}`),
    onToolUse: (t: string) => log.push(`tool:${t}`), onNotice: (t: string) => log.push(`notice:${t}`), onEngineSessionId: (id: string) => (engineId = id),
    onResumeFailed: (t: string) => log.push(`lost:${t}`), onTurnDone: (r: TurnResult) => done?.(r), onToolDone: () => {}, onNetwork: (w: boolean) => log.push(`net:${w}`), onCompacted: () => log.push("compacted"),
    requestApproval: async (r: ApprovalRequest) => decide(r), onError: () => {}, onEnded: () => {},
  } as unknown as EngineHost;
  const a = new HuomAdapter();
  const quiet = () => {};
  a.start({
    cwd: dir, uploadsDir: dir, log: { debug: quiet, info: quiet, warn: quiet, error: quiet } as never,
    seeworkTools: () => ({ tools: ["seework_app", "add_tasks", "proc_start", "delegate"].map(spec), call: async (name, args) => { called.push({ name, args }); return { text: `did ${name}`, isError: false }; } }),
    ...opts,
  }, host);
  return { a, log, called, id: () => engineId, turn: (text: string, files: SavedAttachment[] = []) => new Promise<TurnResult>((r) => { done = r; a.send(text, files); }) };
}

describe("محرّك HUOM", () => {
  it("رد بالبث: المفتاح لمزوّده بس، وما يلحق تحويلة، والمجاني ما ينحسب عليه تكلفة", async () => {
    replies = [say("أهلاً")];
    const s = run();
    const r = await s.turn("هلا");
    expect(r).toMatchObject({ isError: false, usage: { inputTokens: 10, outputTokens: 2, costUsd: 0 } });
    expect(s.log).toEqual(["first:أهلاً", "text:أهلاً"]);
    expect(sent[0]).toMatchObject({ url: "https://openrouter.ai/api/v1/chat/completions", auth: `Bearer ${KEY}`, redirect: "error", body: { model: "a/big:free" } });
  });

  it("أدوات إدارة التطبيق بس: الأوامر والتفويض ما ينعرضون، وطلبهم ما يتنفّذ", async () => {
    replies = [ask("proc_start", "{}"), ask("seework_app", '{"action":"list"}'), say("تم")];
    const s = run({ appOnly: true });
    await s.turn("شغّل أمراً");
    expect(sent[0]!.body.tools!.map((t) => t.function.name)).toEqual(["seework_app", "add_tasks"]);
    expect(s.called).toEqual([{ name: "seework_app", args: { action: "list" } }]);
    expect(sent[1]!.body.messages.at(-1)!.content).toContain('no tool named "proc_start"');
    expect(sent[2]!.body.messages.at(-1)).toMatchObject({ role: "tool", tool_call_id: "c1", content: "did seework_app" });
    expect(s.log).toContain("tool:mcp__seework__seework_app");
  });

  it("مدخلات مكسورة ترجع للنموذج، وتكرار نفس الغلط يوقف الأدوات", async () => {
    replies = [ask("seework_app", "{oops"), ask("seework_app", "{oops"), ask("seework_app", "{oops"), say("ما قدرت")];
    const s = run();
    expect((await s.turn("جرّب")).isError).toBe(false);
    expect(s.called).toEqual([]);
    expect(sent[3]!.body.tools).toBeUndefined();
  });

  it("تلقائي: المشغول ننتقل للي بعده، والمدفوع ما ينختار؛ والمختار بيده ما يتبدّل", async () => {
    replies = [new Response("{}", { status: 429 }), say("أنا الثاني")];
    expect((await run().turn("هلا")).isError).toBe(false);
    expect(sent.map((x) => x.body.model)).toEqual(["a/big:free", "b/small:free"]);
    expect(autoTargets(chatTargets())).toEqual(["openrouter/a/big:free", "openrouter/b/small:free"]);

    sent = [];
    replies = [new Response("{}", { status: 402 })];
    const r = await run({ model: "openrouter/c/paid" }).turn("هلا");
    expect(r).toMatchObject({ isError: true, errorCode: "quota_limit" });
    expect(sent).toHaveLength(1);
  });

  it("نموذج مدفوع: السعر المعلن ينحسب، وبدونه التكلفة غير معروفة مو صفر", async () => {
    const paid = (cost?: number) => sse({ choices: [{ delta: { content: "ok" } }], usage: { prompt_tokens: 5, completion_tokens: 1, ...(cost === undefined ? {} : { cost }) } });
    replies = [paid(0.02), paid()];
    const s = run({ model: "openrouter/c/paid" });
    expect((await s.turn("هلا")).usage).toMatchObject({ costUsd: 0.02 });
    expect((await s.turn("هلا")).usage).not.toHaveProperty("costUsd");
    expect(s.log.at(-2)).toContain("سقف التكلفة");
  });

  it("نص خطأ الخادم ما يوصل للمستخدم", async () => {
    replies = [new Response(`bad key ${KEY}`, { status: 401 })];
    const r = await run({ model: "openrouter/c/paid" }).turn("هلا");
    expect(r.errorMessage).toContain("OpenRouter");
    expect(r.errorMessage).not.toContain(KEY);
  });

  it("المحادثة ترجع بعد إعادة التشغيل، وملف ضايع ينقال", async () => {
    replies = [say("حفظتها"), say("اسمك سالم"), say("؟")];
    const first = run();
    await first.turn("اسمي سالم");
    const again = run({ resumeId: first.id() });
    await again.turn("وش اسمي؟");
    expect(sent[1]!.body.messages.map((m) => m.content).slice(1)).toEqual(["اسمي سالم", "حفظتها", "وش اسمي؟"]);
    const lost = run({ resumeId: "other" });
    await lost.turn("هلا");
    expect(lost.log[0]).toMatch(/^lost:/);
  });

  it("الإيقاف يقطع الطلب، والرسالة بعده تشتغل", async () => {
    replies = [(signal) => new Promise((_, no) => signal.addEventListener("abort", () => no(new DOMException("x", "AbortError")))), say("رجعت")];
    const s = run();
    const turn = s.turn("طويل");
    while (!sent.length) await new Promise((r) => setTimeout(r, 10));
    await s.a.interrupt();
    expect((await turn).isError).toBe(false);
    await s.turn("هلا");
    expect(sent[1]!.body.messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
  });

  it("وكيل برمجة: يقرأ ثم يعدّل بعد الموافقة، والتخطيط قراءة بس", async () => {
    writeFileSync(path.join(dir, "a.ts"), "const a = 1;\n");
    replies = [ask("read_file", '{"path":"a.ts"}'), ask("edit_file", '{"path":"a.ts","old_text":"a = 1","new_text":"a = 2"}'), say("غيّرتها"), say("لم أفحصها"), say("لم أفحصها")];
    const asked: ApprovalRequest[] = [];
    const s = run({}, (r) => (asked.push(r), { approved: true, input: {} }));
    expect((await s.turn("غيّر a إلى 2")).isError).toBe(false);
    expect(asked).toMatchObject([{ kind: "edit", files: [{ change: "content", after: "const a = 2;\n" }] }]);
    expect(readFileSync(path.join(dir, "a.ts"), "utf8")).toBe("const a = 2;\n");
    expect(sent[0]!.body.messages[0]!.content).toContain("in Arabic");
    const names = sent[0]!.body.tools!.map((x) => x.function.name);
    expect(names).toEqual(expect.arrayContaining(["read_file", "edit_file", "run_command", "proc_start"]));

    sent = [];
    replies = [ask("write_file", '{"path":"b.ts","content":"x"}'), say("الخطة: …")];
    const p = run({ planMode: true }, () => { throw new Error("must not ask"); });
    expect(await p.turn("خطّط")).toMatchObject({ isError: false, plan: "الخطة: …" });
    expect(sent[0]!.body.tools!.map((x) => x.function.name)).toEqual(["read_file", "find_files", "search"]);
    expect(sent[1]!.body.messages.at(-1)!.content).toContain("no tool named");
  });

  describe("التحقق من شغله", () => {
    const change = (to: number) => ask("edit_file", JSON.stringify({ path: "a.ts", old_text: `a = ${to - 1}`, new_text: `a = ${to}` }));
    const checks = (...results: string[]) => {
      const runs: string[] = [];
      return { runs, opts: { projectChecks: () => ({ ready: true, looped: false }), seeworkTools: () => ({ tools: [spec("run_checks")], call: async (name: string) => (runs.push(name), { text: results.shift()!, isError: false }) }) } };
    };
    const yes = () => ({ approved: true as const, input: {} });
    beforeEach(() => writeFileSync(path.join(dir, "a.ts"), "const a = 1;\n"));

    it("يشغّل فحوص المشروع بنفسه، ولو نجحت ينتهي بدون رد ثاني", async () => {
      replies = [change(2), say("غيّرتها")];
      const c = checks("Checks passed (1s).\n- npm test: pass");
      const s = run(c.opts, yes);
      expect((await s.turn("غيّر")).isError).toBe(false);
      expect([c.runs, sent.length, s.log.filter((l) => l.startsWith("text"))]).toEqual([["run_checks"], 2, ["text:غيّرتها"]]);
      // المحادثة بعدها سليمة: طلب الأداة ونتيجتها ورد
      replies = [say("أهلاً")];
      await s.turn("شكراً");
      expect(sent[2]!.body.messages.slice(-4).map((m) => m.role)).toEqual(["assistant", "tool", "assistant", "user"]);
    });

    it("فشلت: النموذج يشوف السبب ويصلح، والفحص ينعاد", async () => {
      replies = [change(2), say("غيّرتها"), change(3), say("أصلحتها")];
      const c = checks("Checks failed (1s).\n- npm test: FAIL (exit 1)\nexpected 3", "Checks passed (1s).");
      const s = run(c.opts, yes);
      await s.turn("غيّر");
      expect(c.runs).toHaveLength(2);
      expect(JSON.stringify(sent[2]!.body.messages.slice(-2))).toContain("expected 3");
      expect(sent[2]!.body.messages.at(-1)!.content).toContain("The last check failed");
      expect(readFileSync(path.join(dir, "a.ts"), "utf8")).toContain("a = 3");
      expect(s.log.some((l) => l.startsWith("notice"))).toBe(false);
    });

    it("نفس الفشل مرتين: يوقف ويقولها للمستخدم", async () => {
      replies = [change(2), say("غيّرتها"), change(3), say("أصلحتها")];
      const c = checks("Checks failed (1s).\nx", "Checks failed (2s).\nx");
      const s = run(c.opts, yes);
      expect((await s.turn("غيّر")).isError).toBe(false);
      expect([c.runs.length, sent.length]).toEqual([2, 4]);
      expect(s.log.at(-1)).toContain("ما زال الفحص فاشلاً");
    });

    it("الفحوص ما اشتغلت: ما تنعاد، والنموذج يقولها", async () => {
      replies = [change(2), say("غيّرتها"), say("لم تُفحص")];
      const runs: string[] = [];
      const s = run({ projectChecks: () => ({ ready: true, looped: false }), seeworkTools: () => ({ tools: [spec("run_checks")], call: async (n) => (runs.push(n), { text: "busy", isError: true }) }) }, yes);
      await s.turn("غيّر");
      expect([runs.length, sent.length]).toEqual([1, 3]);
    });

    it("المزوّد فشل بعد التعديل: الدور اللي بعده يفحصه", async () => {
      replies = [change(2), new Response("{}", { status: 402 })];
      const c = checks("Checks passed (1s).");
      const s = run({ ...c.opts, model: "openrouter/c/paid" }, yes);
      expect((await s.turn("غيّر")).isError).toBe(true);
      replies = [say("ملخص"), say("كمّلت")];
      await s.turn("/compact");
      await s.turn("كمّل");
      expect(c.runs).toEqual(["run_checks"]);
    });

    it("الفحص والإصلاح بعد الدور مفعّلين، أو تعديل رفضه المستخدم: ما نكرر شي", async () => {
      replies = [change(2), say("غيّرتها")];
      const c = checks();
      await run({ ...c.opts, projectChecks: () => ({ ready: true, looped: true }) }, yes).turn("غيّر");
      replies = [change(3), say("رفضت")];
      await run(c.opts).turn("غيّر");
      expect([c.runs, sent.length]).toEqual([[], 4]);
    });
  });

  it("طلب كتابة انقطع في نصه ما ينكتب", async () => {
    replies = [sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "write_file", arguments: '{"path":"b.ts","content":"half' } }] }, finish_reason: "length" }] }), say("أقسّمها")];
    const s = run({}, () => { throw new Error("must not ask"); });
    await s.turn("اكتب ملفاً طويلاً");
    expect(sent[1]!.body.messages.at(-1)!.content).toContain("length limit");
  });

  it("زحمة عابرة: يعيد نفس النداء، وبعد عدة مرات يوقف بالسبب", async () => {
    replies = [new Response("{}", { status: 503 }), new Response("{}", { status: 429 }), say("تم")];
    const s = run({ model: "openrouter/c/paid" });
    expect((await s.turn("هلا")).isError).toBe(false);
    expect(s.log.filter((l) => /^net|مشغولة/.test(l))).toEqual([expect.stringContaining("مشغولة")]);
    replies = [new TypeError("fetch failed"), say("رجعت")];
    await s.turn("هلا");
    expect(s.log.filter((l) => l.startsWith("net"))).toEqual(["net:true", "net:false"]);
    replies = [503, 503, 503, 503, 503, 503].map((status) => new Response("{}", { status }));
    expect(await run({ model: "openrouter/c/paid" }).turn("هلا")).toMatchObject({ isError: true, errorCode: "provider_unavailable" });
  });

  it("رد فاضي: يطلب الخلاصة مرة، والشغل اللي تم ما ينحسب خطأ", async () => {
    const empty = () => sse({ choices: [{ delta: { reasoning: "done" }, finish_reason: "stop" }] });
    replies = [ask("find_files", '{"pattern":"*"}'), empty(), say("خلصت")];
    const s = run();
    expect((await s.turn("هلا")).isError).toBe(false);
    expect(s.log.at(-1)).toBe("text:خلصت");
    replies = [ask("find_files", '{"pattern":"*"}'), empty(), empty()];
    expect((await s.turn("هلا")).isError).toBe(false);
    replies = [empty(), empty()];
    expect((await s.turn("هلا")).isError).toBe(true);
  });

  it("السياق امتلى: نتائج الأدوات القديمة تنشال أول، ثم تلخيص يبقي طلب المستخدم", async () => {
    const big = "y".repeat(3000);
    const round = (n: number) => [{ role: "assistant", content: "", tool_calls: [{ id: `c${n}`, type: "function", function: { name: "search", arguments: "{}" } }] }, { role: "tool", tool_call_id: `c${n}`, content: big }] as const;
    const h = [{ role: "user" as const, content: "اعمل كذا" }, ...[1, 2, 3, 4, 5, 6, 7].flatMap(round)] as Parameters<typeof pruneResults>[0];
    expect(pruneResults(h, 6000)).toBe(true);
    expect(h.filter((m) => m.role === "tool").map((m) => m.content === big)).toEqual([false, false, false, true, true, true, true]);
    expect(pruneResults(h, 2000)).toBe(false);

    const s = run({ contextLimit: () => 9000 });
    replies = [say("x".repeat(30000)), say("y".repeat(30000)), say("ملخص العمل"), say("أكملت")];
    await s.turn("أول طلب");
    await s.turn("ثاني طلب");
    await s.turn("طلبي الأخير");
    expect(s.log).toContain("compacted");
    const last = sent.at(-1)!.body.messages;
    expect(last[1]!.content).toContain("ملخص العمل");
    expect(JSON.stringify(last)).toContain("طلبي الأخير");
  });

  it("التفكير الموقّع يرجع لنفس النموذج بس", async () => {
    const details = [{ type: "reasoning.encrypted", data: "sig" }];
    replies = [sse({ choices: [{ delta: { reasoning_details: details, tool_calls: [{ index: 0, id: "c1", function: { name: "find_files", arguments: '{"pattern":"*"}' } }] } }] }), say("تم")];
    const s = run();
    await s.turn("هلا");
    const mine = sent[1]!.body.messages.find((m) => m.role === "assistant") as object;
    expect(mine).toMatchObject({ reasoning_details: details });
    expect(mine).not.toHaveProperty("by");
    s.a.setModel("openrouter/c/paid");
    replies = [say("أنا غيره")];
    await s.turn("كمّل");
    expect(sent.at(-1)!.body.messages.some((m) => "reasoning_details" in m)).toBe(false);
  });

  const url = `data:image/png;base64,${PNG.toString("base64")}`;
  const attach = () => {
    const file = path.join(dir, "shot.png");
    writeFileSync(file, PNG);
    return [{ name: "shot.png", mime: "image/png", path: file }];
  };

  it("صورة مرفقة: «تلقائي» يختار نموذجاً يراها، وتبقى بعد إعادة التشغيل بدون ما تنحفظ في السجل", async () => {
    seeing = ["b/small:free"];
    await checkProviders();
    replies = [say("زر أحمر"), say("نعم")];
    const s = run();
    await s.turn("وش في الصورة؟", attach());
    expect(sent[0]!.body.model).toBe("b/small:free");
    expect(sent[0]!.body.messages.at(-1)!.content).toEqual([{ type: "text", text: "وش في الصورة؟" }, { type: "image_url", image_url: { url } }]);
    expect(s.log.some((l) => l.startsWith("notice"))).toBe(false);
    const saved = readFileSync(path.join(dir, `huom-${s.id()}.json`), "utf8");
    expect(saved).not.toContain(PNG.toString("base64").slice(0, 30));
    await run({ resumeId: s.id() }).turn("متأكد؟");
    expect(JSON.stringify(sent[1]!.body.messages)).toContain(url);
  });

  it("نموذج ما يرى: الرسالة توصل بدون الصورة، والمستخدم والنموذج يدرون", async () => {
    replies = [say("ما أشوفها")];
    const s = run({ model: "openrouter/a/big:free" });
    await s.turn("وش في الصورة؟", attach());
    expect(JSON.stringify(sent[0]!.body)).not.toContain("image_url");
    expect(sent[0]!.body.messages.at(-1)!.content).toContain("you can't see images");
    expect(s.log[0]).toContain("لا يرى هذا النموذج الصور");
    expect(sent[0]!.body.tools!.some((x) => x.function.name === "view_image")).toBe(false);
  });

  it("صورة من المشروع أو من أداة: توصل برسالة بعد نتائج الأدوات، وملف باسم صورة ما ينرسل", async () => {
    seeing = ["a/big:free"];
    await checkProviders();
    attach();
    writeFileSync(path.join(dir, "fake.png"), "secret text");
    replies = [
      sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "view_image", arguments: '{"path":"shot.png"}' } }, { index: 1, id: "c2", function: { name: "view_image", arguments: '{"path":"fake.png"}' } }, { index: 2, id: "c3", function: { name: "proc_start", arguments: "{}" } }] } }] }),
      say("شفتها"),
    ];
    const s = run({ seeworkTools: () => ({ tools: [spec("proc_start")], call: async () => ({ text: "shot", isError: false, images: [{ data: PNG.toString("base64"), mimeType: "image/png" }] }) }) });
    await s.turn("شوف الصورة");
    const m = sent[1]!.body.messages;
    expect(m.slice(-4).map((x) => x.role)).toEqual(["tool", "tool", "tool", "user"]);
    expect(m.at(-3)!.content).toContain("not a png");
    expect((m.at(-1)!.content as unknown as object[]).filter((x) => "image_url" in x)).toHaveLength(2);
    expect(JSON.stringify(m)).not.toContain(Buffer.from("secret text").toString("base64"));
    // لغة المستخدم من رسالته هو، مو من رسالة الصور
    expect(m[0]!.content).toContain("in Arabic");
  });

  it("الصور القديمة تنشال، والأحدث تبقى", () => {
    const img = { path: "x", mime: "image/png" };
    const h = [1, 2, 3].map(() => ({ role: "user" as const, content: "q", images: [img, img] }));
    pruneImages(h, 3);
    expect(h.map((m) => ("images" in m ? m.images?.length ?? 0 : 0))).toEqual([0, 1, 2]);
    expect(h[0]!.content).toContain("2 earlier image(s) removed");
  });

  it("تعليمات المشروع تنقرأ، إلا لو كانت رابطاً لملف أسرار", async () => {
    writeFileSync(path.join(dir, "AGENTS.md"), "Use tabs.");
    replies = [say("أهلاً"), say("أهلاً")];
    await run().turn("هلا");
    expect(sent[0]!.body.messages[0]!.content).toContain("Use tabs.");
    rmSync(path.join(dir, "AGENTS.md"));
    writeFileSync(path.join(dir, ".env"), "KEY=top-secret");
    try { symlinkSync(path.join(dir, ".env"), path.join(dir, "AGENTS.md")); } catch { return; /* بدون صلاحية روابط */ }
    await run().turn("هلا");
    expect(sent[1]!.body.messages[0]!.content).not.toContain("top-secret");
  });

  it("بدون نموذج: سبب واضح قبل ما تنقبل الرسالة", async () => {
    free = [];
    await checkProviders();
    expect(await run().a.preflight()).toContain("لا يوجد نموذج");
    expect(await run({ model: "ollama/gone" }).a.preflight()).toContain("غير متاح");
  });
});

describe("قراءة ردود الخوادم", () => {
  const target: ChatTarget = { provider: "x", name: "X / m", base: "http://127.0.0.1:1/v1", key: null, model: "m", local: true, free: true };
  const call = (o: { quietMs?: number } = {}) => chat(target, { messages: [] }, { signal: new AbortController().signal, ...o });
  it("خادم تجاهل البث، وخطأ وسط البث، وسكوت طويل", async () => {
    replies = [Response.json({ choices: [{ message: { content: "كامل" } }] })];
    expect((await call()).text).toBe("كامل");
    replies = [new Response(JSON.stringify({ choices: [{ message: { content: "مرتب" } }] }, null, 2) + "\n")];
    expect((await call()).text).toBe("مرتب");
    // خلص وترك الاتصال مفتوحاً
    replies = [new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"تم"}}]}\n\ndata: [DONE]\n\n')) }))];
    expect((await call({ quietMs: 200 })).text).toBe("تم");
    replies = [sse({ error: { code: 429, message: "slow" } })];
    await expect(call()).rejects.toMatchObject({ kind: "rate" });
    replies = [async (signal) => new Response(new ReadableStream({ start: (c) => {
      c.enqueue(new TextEncoder().encode(": ping\n\n"));
      // fetch الحقيقي يقطع جسم الرد مع الإشارة
      signal.addEventListener("abort", () => c.error(signal.reason));
    } }))];
    await expect(call({ quietMs: 40 })).rejects.toMatchObject({ kind: "timeout" });
    replies = [new Response('{"error":"Trying to keep the first 5000 tokens when context length is 4096"}', { status: 400 })];
    await expect(call()).rejects.toMatchObject({ kind: "context" });
    replies = [new TypeError("fetch failed")];
    await expect(call()).rejects.toMatchObject({ kind: "offline" });
  });
  it("طلب أداة مكتوب كنص: المعروفة بس", () => {
    const t = 'قبل <tool_call>{"name":"a","arguments":{"x":1}}</tool_call>';
    expect(callsInText(t, (n) => n === "a")).toMatchObject({ text: "قبل", calls: [{ name: "a", arguments: '{"x":1}' }] });
    expect(callsInText(t, () => false)).toMatchObject({ text: t, calls: [] });
  });
  it("السياق الضيق: أقدم الأدوار تروح كاملة، وآخر سؤال يبقى", () => {
    const long = "x".repeat(3000);
    const h = [{ role: "user", content: long }, { role: "assistant", content: long }, { role: "user", content: "آخر" }] as const;
    expect(fitHistory(h, 600).map((m) => m.content)).toEqual(["آخر"]);
    expect(fitHistory(h, 9000)).toHaveLength(3);
  });
});
