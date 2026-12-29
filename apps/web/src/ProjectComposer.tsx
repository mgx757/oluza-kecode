import type { ComponentProps } from "react";
import { engineCaps, type ApprovalMode, type Engine, type SessionInfo } from "@seework/shared";
import { defaultApprovalMode } from "./approvalMode";
import { Composer, type ComposerDraft } from "./Composer";
import { lastModel, modelsFor, rememberModel } from "./models";
import { AutoEngineReset } from "./AutoEngine";
import { hasModels } from "./startRules";
import type { Server } from "./useServer";
import type { StartChat } from "./useStartChat";

/** المختار في المربع قبل ما توجد جلسة؛ الناقص = الافتراضي */
export interface ProjectChoice {
  engine?: Engine;
  model?: string;
  mode?: ApprovalMode;
  plan?: boolean;
}

  /**
   * مربع الكتابة الفعلي (نفس مربع المحادثة) في صفحة المشروع: أول رسالة تبدأ محادثة جديدة في المشروع بالمحرّك والنموذج والأوضاع
   * المختارة فيه، وتنرسل لها مع مرفقاتها. ينحل بعد ما تنرسل؛ الرفض يبقي النص في المربع مع رسالة الخطأ
   */
export function ProjectComposer(props: {
  dir: string;
  server: Server;
  start: StartChat;
  draft: ComposerDraft;
  onDraftChange: (change: (d: ComposerDraft) => ComposerDraft) => void;
  choice: ProjectChoice;
  onChoice: (choice: ProjectChoice) => void;
  sessions: SessionInfo[];
  projectPreferences: ComponentProps<typeof Composer>["projectPreferences"];
  onSelectSession: (id: string) => void;
  onPickFolder: () => void;
  onSettings: () => void;
  onUsage: () => void;
}) {
  const { dir, server, start, draft, choice, onChoice: setChoice } = props;
  const { connected, engines, modelsByEngine } = server;
  const auto = choice.engine ? null : start.autoPick(draft.text);
  const engine = choice.engine ?? auto?.engine ?? start.quickEngine();
  const withModel = hasModels(engine);
  const model = choice.model ?? lastModel(engine);
  const mode = choice.mode ?? defaultApprovalMode(engine);
  const plan = engineCaps(engine).planMode ? !!choice.plan : undefined;
  return (
    <>
    <Composer
      busy={false}
      offline={!connected}
      cwd={dir}
      engine={engine}
      draft={draft}
      onDraftChange={props.onDraftChange}
      onSend={(text, attachments) => start.startWithMessage(dir, { text, attachments, fullAccess: mode === "full" }, {
        engine,
        ...(withModel ? { model } : {}),
        ...(mode !== "full" ? { approvalMode: mode } : {}),
        ...(plan ? { planMode: true } : {}),
        ...(auto ? { pick: auto } : {}),
      })}
      onStop={() => {}}
      onPickFolder={props.onPickFolder}
      sessions={props.sessions}
      projectPreferences={props.projectPreferences}
      onSelectSession={props.onSelectSession}
      onPickEngine={(e, m) => {
        if (!start.engineReady(e)) return;
        if (m) rememberModel(m, e);
        setChoice({ ...choice, engine: e, model: m });
      }}
      modelsOf={(e) => modelsFor(e, modelsByEngine)}
      engines={engines}
      {...(withModel ? { model } : {})}
      models={modelsFor(engine, modelsByEngine)}
      onPickModel={(m) => {
        // النموذج لمحرّك محدد: نثبّت المحرّك معه بدل ما يتغيّر مع الكتابة
        setChoice({ ...choice, model: m, ...(auto ? { engine } : {}) });
      }}
      loadCommands={() => Promise.resolve([])}
      onSeeWorkCommand={(name) => {
        // بدون جلسة: الإعدادات والاستهلاك بس (باقي الأوامر تخص جلسة)
        if (name === "settings") props.onSettings();
        else if (name === "usage") props.onUsage();
      }}
      approvalMode={mode}
      {...(plan !== undefined ? { planMode: plan, onTogglePlan: () => setChoice({ ...choice, plan: !choice.plan }) } : {})}
      onPickApprovalMode={(m) => setChoice({ ...choice, mode: m })}
    />
    {server.preferences?.autoEngine && !auto && (
      <AutoEngineReset onAuto={() => setChoice({ ...choice, engine: undefined, model: undefined })} />
    )}
    </>
  );
}
