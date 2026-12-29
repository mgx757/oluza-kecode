import { useEffect, useRef, useState } from "react";
import { engineCaps, taskKind, type ApprovalMode, type Attachment, type ClientCommand, type Engine, type EngineErrorKind, type Isolation, type ProjectTrustInfo, type SessionInfo, type ProjectTask, type TrustDecision } from "@seework/shared";
import { taskStart } from "./Tasks";
import { lastModel, rememberModel } from "./models";
import { lsGet, lsSet } from "./sessionUi";
import { parseCwdParam } from "./embed";
import { type SwPage } from "./seework/Shell";
import { openAgents } from "./settingsNav";
import { preferredEngine } from "./enginePicker";
import { pickEngine, type AutoPick } from "./pickEngine";
import { composerText as tx } from "./composerLocale";
import { engineBlock, hasModels, startCommand, trustStep, type StartCommand } from "./startRules";
import type { Server } from "./useServer";

const LAST_ENGINE_KEY = "seework.engine";
/** آخر محرّك بدأ فيه المستخدم جلسة (للجلسة السريعة) */
const rememberEngine = (engine: Engine) => lsSet(LAST_ENGINE_KEY, engine);

export type PickerMode = "new" | "session" | "dialog";
export type StartChat = ReturnType<typeof useStartChat>;

/** كل طرق بدء محادثة: سريعة، في مشروع، من نافذة البدء، من مهمة، أو بأول رسالة. النوافذ نفسها في StartDialogs */
export function useStartChat(server: Server, app: { goPage: (page: SwPage) => void; setActiveId: (id: string) => void; setApprovalMode: (s: SessionInfo, mode: ApprovalMode) => void }) {
  const { sessions, connected, engines, folderInfo, nativeFolder, send } = server;
  const { goPage, setActiveId, setApprovalMode } = app;
  const total = Object.keys(sessions).length;
  const [localError, setLocalError] = useState<{ engine: Engine; kind: EngineErrorKind } | null>(null);
  /** آخر مجلد استُخدم (يبدأ منه متصفح المجلدات) */
  const [cwd, setCwd] = useState(() => lsGet("seework.cwd") ?? "");
  const [picker, setPicker] = useState<PickerMode | null>(null);
  /** نافذة بدء الجلسة (بعد فحص المجلد) */
  const [starting, setStarting] = useState<{ dir: string; engine: Engine } | null>(null);
  /** أمر بدء الجلسة ينتظر قرار نافذة «الثقة بالمجلد» */
  const [trustPending, setTrustPending] = useState<{ cmd: Extract<ClientCommand, { type: "start-session" }>; info: ProjectTrustInfo } | null>(null);
  /** نموذج الجلسة الجديدة؛ الافتراضي آخر نموذج استُخدم */
  const [startModel, setStartModel] = useState(() => lastModel());
  /** بدء مباشر في مشروع؛ model وapprovalMode وplanMode من مربع الكتابة في صفحة المشروع (بدونها: آخر نموذج والوضع الافتراضي) */
  const [directStart, setDirectStart] = useState<{ dir: string; engine: Engine; cloned?: boolean; model?: string; approvalMode?: ApprovalMode; planMode?: boolean; withPrompt?: boolean; pick?: AutoPick } | null>(null);
  /** نافذة «استنساخ من Git…» */
  const [cloneOpen, setCloneOpen] = useState(false);
  /** نافذة الثقة لمستودع استنسخناه للتو (تطلع دائماً قبل أول جلسة) */
  const [trustCloned, setTrustCloned] = useState(false);
  /** «فتح مجلد آخر…» أرسلناها لنافذة النظام وننتظر ردها */
  const [nativePending, setNativePending] = useState(false);

  // ?cwd=<مسار مطلق>: نقرأه مرة وحدة وننظف الرابط؛ يفتح نافذة البدء فقط، والبدء بيد المستخدم (والثقة بالمجلد تنطبق)
  const [cwdParam] = useState(() => {
    const dir = parseCwdParam(window.location.search);
    if (new URLSearchParams(window.location.search).has("cwd")) {
      const url = new URL(window.location.href);
      url.searchParams.delete("cwd");
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
    return dir;
  });
  const [cwdHandled, setCwdHandled] = useState(false);
  useEffect(() => {
    if (!cwdParam || cwdHandled || !connected || !engines) return;
    setCwdHandled(true);
    startSession(cwdParam);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  // الجلسة تنفتح تلقائياً (وتنتقل الواجهة لصفحة المحادثة) فقط لما المستخدم ينشئها بنفسه؛ التحميل والاتصال يبقون على الصفحة الحالية
  const count = useRef(0);
  const startedAt = useRef(0);
  /**
   * أول رسالة من مربع الكتابة في صفحة المشروع: تروح مع start-session نفسه (الخادم يرسلها أول ما تنشأ الجلسة ويأكّد).
   * بعد التأكيد ننتقل للمحادثة؛ الفشل أو قفل نافذة الثقة يرجع النص للمربع مع الخطأ.
   * handedOff: انبنى أمر البدء (انرسل أو ينتظر نافذة الثقة)، فالمهلة ما عادت تخصه
   */
  const firstPrompt = useRef<{ text: string; attachments: Attachment[]; fullAccess: boolean; at: number; handedOff: boolean; resolve: () => void; reject: (e: Error) => void } | null>(null);
  const dropFirstPrompt = (error: Error) => {
    const pending = firstPrompt.current;
    firstPrompt.current = null;
    pending?.reject(error);
  };
  const finishFirstPrompt = () => {
    const pending = firstPrompt.current;
    firstPrompt.current = null;
    if (!pending) return;
    pending.resolve();
    goPage("chat");
  };
  /** يرسل أمر البدء: برسالة أولى ينتظر تأكيد الخادم، وبدونها إرسال عادي */
  const dispatchStart = (cmd: Extract<ClientCommand, { type: "start-session" }>) => {
    if (!cmd.prompt) return void send(cmd);
    server.startWithPrompt({ ...cmd, prompt: cmd.prompt }).then(finishFirstPrompt, (err: unknown) => dropFirstPrompt(err instanceof Error ? err : new Error(String(err))));
  };
  useEffect(() => {
    if (total > count.current && startedAt.current && Date.now() - startedAt.current < 30_000) {
      startedAt.current = 0;
      const newest = Object.values(sessions).reduce((a, b) => (b.createdAt > a.createdAt ? b : a)).id;
      setActiveId(newest);
      const pending = firstPrompt.current;
      if (pending) {
        // برسالة أولى: ننتقل للمحادثة بعد تأكيد الخادم (dispatchStart). «وصول كامل» يمر بنافذة التأكيد المعتادة على الجلسة الجديدة
        const created = sessions[newest];
        if (pending.fullAccess && created) setApprovalMode(created, "full");
        // بدون رسالة أولى (محادثة جديدة من القائمة الجانبية، نافذة البدء، …): المحادثة تنفتح فوراً من أي صفحة
      } else goPage("chat");
    }
    count.current = total;
  }, [total]); // eslint-disable-line react-hooks/exhaustive-deps

  /** يتحقق إن المحرّك جاهز للبدء، ويعرض رسالة واضحة لو لا؛ الخادم يتحقق أيضاً */
  const engineReady = (engine: Engine): boolean => {
    const block = engineBlock(engine, engines?.statuses);
    setLocalError(block && { engine, kind: block.kind });
    if (block?.openSettings) openAgents(engine);
    return !block;
  };

  const quickEngine = () => preferredEngine(engines, lsGet(LAST_ENGINE_KEY));
  const readyEngines = (engines?.statuses ?? []).filter((x) => x.state === "ready").map((x) => x.engine);
  /** «اختر المحرّك تلقائياً» (مطفّي من البداية): اختيار من نتائج المحرّكات في نوع هذي المهمة؛ null = مطفّي */
  const autoPick = (text: string | null, usual: Engine = quickEngine()): AutoPick | null =>
    server.preferences?.autoEngine ? pickEngine(server.monthStats, text ? taskKind(text) : null, readyEngines, usual) : null;
  const rememberCwd = (dir: string) => {
    setCwd(dir);
    lsSet("seework.cwd", dir);
  };
  /** يرسل أمر بدء تنفتح محادثته لما تنشأ */
  const launch = (cmd: StartCommand) => {
    startedAt.current = Date.now();
    dispatchStart(cmd);
  };

  /** محادثة سريعة: تبدأ فوراً بلا مشروع ولا نافذة بدء (الخادم ينشئ لها مجلداً مؤقتاً) */
  const startQuickChat = (chosen?: Engine) => {
    const pick = chosen ? null : autoPick(null);
    const engine = chosen ?? pick?.engine ?? quickEngine();
    if (!engineReady(engine)) return;
    // المحرّك المعتاد هو اللي يختاره المستخدم، مو الاختيار التلقائي
    if (!pick) rememberEngine(engine);
    launch(startCommand(engine, { cwd: "", scratch: true }));
  };

  /** محادثة لمهمة: بمحرّك usual إلا لو الاختيار التلقائي شغّال. المحاولة المتوازية بالمحرّك المختار بالضبط، والخلفية ما تفتح المحادثة */
  const startTask = (task: ProjectTask, dir: string, usual: Engine, opts: { attempt?: boolean; background?: boolean } = {}): boolean => {
    const engine = (opts.attempt ? null : autoPick(`${task.title}\n${task.detail ?? ""}`, usual))?.engine ?? usual;
    if (!engineReady(engine)) return false;
    const cmd = startCommand(engine, { cwd: dir, task: { ...taskStart(task, !!opts.attempt), ...(opts.background ? { wait: true as const } : {}) } });
    if (opts.background) send(cmd);
    else launch(cmd);
    return true;
  };

  const startSession = (dir: string, engine: Engine = quickEngine()) => {
    const d = dir.trim();
    if (!d) return;
    if (!engineReady(engine)) return;
    rememberCwd(d);
    // نافذة جديدة تبدأ بآخر نموذج استُخدم (تغيير المحرّك داخلها يحافظ على اختيارها)
    // ونفس النافذة بمحرّك ثاني تبدأ بآخر نموذج لذاك المحرّك (اسم نموذج Claude ما يصلح لـ OpenCode)
    if (!starting || starting.engine !== engine) setStartModel(lastModel(engine));
    // نفحص المجلد أولاً (git؟ تعديلات غير محفوظة؟) ونعرض نافذة البدء
    setStarting({ dir: d, engine });
    send({ type: "inspect-folder", path: d });
  };
  /** «بدء الجلسة» في نافذة البدء */
  const confirmStart = (isolation: Isolation, copyFiles?: string[]) => {
    if (!starting) return;
    const { dir, engine } = starting;
    if (hasModels(engine)) rememberModel(startModel, engine);
    rememberEngine(engine);
    const cmd = startCommand(engine, { cwd: dir, isolation, model: startModel, ...(copyFiles?.length ? { copyFiles } : {}) });
    setStarting(null);
    const trust = trustStep(engine, folderInfo);
    if (trust) return setTrustPending({ cmd, info: trust.info });
    launch(cmd);
  };

  /** جلسة جديدة في مشروع تبدأ فوراً وتنفتح: آخر محرّك شغّال ونموذجه الأخير، والعزل يقرره الخادم. نفحص المجلد أولاً فقط عشان نافذة «الثقة بالمجلد» */
  const startProject = (dir: string, opts: { cloned?: boolean; engine?: Engine; model?: string; approvalMode?: ApprovalMode; planMode?: boolean; withPrompt?: boolean; pick?: AutoPick } = {}): boolean => {
    const d = dir.trim();
    if (!d) return false;
    const pick = opts.pick ?? (opts.engine ? null : autoPick(null));
    const engine = opts.engine ?? pick?.engine ?? quickEngine();
    if (!engineReady(engine)) return false;
    rememberCwd(d);
    setDirectStart({
      dir: d,
      engine,
      ...(opts.cloned ? { cloned: true } : {}),
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.approvalMode ? { approvalMode: opts.approvalMode } : {}),
      ...(opts.planMode ? { planMode: true } : {}),
      ...(opts.withPrompt ? { withPrompt: true } : {}),
      ...(pick ? { pick } : {}),
    });
    send({ type: "inspect-folder", path: d });
    return true;
  };
  useEffect(() => {
    if (!directStart || !folderInfo) return;
    const { engine, model } = directStart;
    const cmd = startCommand(engine, {
      cwd: directStart.dir,
      ...(model ? { model } : {}),
      ...(directStart.approvalMode ? { approvalMode: directStart.approvalMode } : {}),
      ...(directStart.planMode ? { planMode: true } : {}),
    });
    // الرسالة الأولى (صفحة المشروع) تروح مع الأمر نفسه
    const pending = directStart.withPrompt ? firstPrompt.current : null;
    if (pending) {
      pending.handedOff = true;
      cmd.prompt = { text: pending.text, ...(pending.attachments.length ? { attachments: pending.attachments } : {}) };
    }
    setDirectStart(null);
    if (!directStart.pick) rememberEngine(engine);
    if (model && hasModels(engine)) rememberModel(model, engine);
    const trust = trustStep(engine, folderInfo, directStart.cloned);
    setTrustCloned(!!trust?.fresh);
    if (trust) return setTrustPending({ cmd, info: trust.info });
    launch(cmd);
  }, [folderInfo]); // eslint-disable-line react-hooks/exhaustive-deps

  /** أول رسالة من مربع الكتابة في صفحة المشروع. ينحل بعد ما تنرسل، ويُرفض (والنص يبقى في المربع) لو ما بدأت */
  const startWithMessage = (dir: string, first: { text: string; attachments: Attachment[]; fullAccess: boolean }, opts: Parameters<typeof startProject>[1]) =>
    new Promise<void>((resolve, reject) => {
      const notStarted = () => new Error(tx("ما بدأت المحادثة. حاول مرة ثانية", "The chat didn't start. Try again"));
      if (firstPrompt.current) return reject(notStarted());
      const at = Date.now();
      firstPrompt.current = { ...first, at, handedOff: false, resolve, reject };
      if (!startProject(dir, { ...opts, withPrompt: true })) return dropFirstPrompt(notStarted());
      // فحص المجلد ما رجع (قبل ما ينبني أمر البدء)؛ بعده التأكيد له مهلته، ونافذة الثقة تنتظر المستخدم
      setTimeout(() => {
        if (firstPrompt.current?.at === at && !firstPrompt.current.handedOff) dropFirstPrompt(notStarted());
      }, 60_000);
    });

  /** قرار نافذة الثقة؛ null = انقفلت بدون قرار، فالمحادثة ما تبدأ */
  const decideTrust = (choice: { decision: TrustDecision; mcp: Record<string, boolean>; hooks?: Record<string, boolean> } | null) => {
    const pending = trustPending;
    setTrustPending(null);
    setTrustCloned(false);
    if (!pending) return;
    if (!choice) return dropFirstPrompt(new Error(""));
    const { decision, mcp, hooks } = choice;
    launch({ ...pending.cmd, trust: { decision, root: pending.info.root, ...(decision === "trusted" && engineCaps(pending.info.engine ?? "claude-code").trust === "claude" ? { mcp, ...(hooks ? { hooks } : {}) } : {}) } });
  };

  /** «فتح مجلد آخر…»: نافذة Windows الأصلية (من آخر مجلد استُخدم)؛ لو ما اشتغلت (غير ويندوز أو فشل) نفتح متصفح المجلدات الداخلي */
  const openFolder = () => {
    if (nativePending) return;
    if (!connected || !send({ type: "pick-folder-native", ...(cwd ? { initial: cwd } : {}) })) return setPicker("new");
    setNativePending(true);
  };
  useEffect(() => {
    if (!connected) setNativePending(false);
  }, [connected]);
  useEffect(() => {
    if (!nativePending || !nativeFolder) return;
    setNativePending(false);
    if (nativeFolder.path) startProject(nativeFolder.path);
    else if (nativeFolder.error) setPicker("new");
  }, [nativeFolder]); // eslint-disable-line react-hooks/exhaustive-deps

  /** المجلد المختار من المتصفح الداخلي، حسب مين فتحه */
  const pickFolder = (path: string, activeEngine?: Engine) => {
    if (picker === "session") startSession(path, activeEngine);
    else if (picker === "dialog" && starting) {
      // الاختيار يعبّي حقل المجلد فقط ويفحصه؛ البدء بيد المستخدم (زر «بدء الجلسة»)
      const d = path.trim();
      rememberCwd(d);
      setStarting({ ...starting, dir: d });
      send({ type: "inspect-folder", path: d });
    } else startProject(path);
    setPicker(null);
  };

  return {
    localError, clearLocalError: () => setLocalError(null), cwd, cwdParam, picker, setPicker, starting, setStarting, trustPending, trustCloned, startModel, setStartModel, cloneOpen, setCloneOpen,
    engineReady, rememberEngine, quickEngine, readyEngines, autoPick,
    startQuickChat, startTask, startSession, confirmStart, startProject, startWithMessage, decideTrust, openFolder, pickFolder,
  };
}
