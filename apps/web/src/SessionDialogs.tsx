import { GENERAL_MEMORY, type SessionInfo } from "@seework/shared";
import { MemoryDialog } from "./MemoryDialog";
import { ChecksDialog, checksBlock } from "./Checks";
import { ReviewDialog, reviewEngines } from "./Review";
import { ExportDialog } from "./ExportDialog";
import { PrReviewDialog } from "./PrReview";
import { FullAccessDialog } from "./ApprovalModeUi";
import { ackFullAccess } from "./approvalMode";
import { OFFLINE_MESSAGE, OFFLINE_MESSAGE_EN } from "./promptAck";
import { PrDialog } from "./PullRequest";
import { ChangesReviewDialog } from "./ChangesReview";
import { sameSpot } from "./diffModel";
import { ProjectSettingsDialog } from "./MergeReview";
import { activeWorktree, isBusy, mergeBlockReason, unusableReason, workspaceOpLabel } from "./sessionUi";
import { composerText as tx } from "./composerLocale";
import { DeleteSessionDialog, MergeDialog, RewindDialog, UndoDialog } from "./Workspace";
import { NO_NOTES } from "./SessionView";
import type { Server } from "./useServer";
import type { SessionDialogsState } from "./useSessionDialogs";

export function SessionDialogs({ server, dialogs, titleOf, setActiveId }: { server: Server; dialogs: SessionDialogsState; titleOf: (s: SessionInfo) => string; setActiveId: (id: string) => void }) {
  const { sessions, lost, connected, engines, folderInfo, changes, undoConfirm, send, deleteSession } = server;
  const {
    deleteFor, setDeleteFor, deleteCount, deleteChanges, deleteLoading, mergeFor, setMergeFor, mergeMessages, projectSettingsFor, setProjectSettingsFor, memoryOpen, setMemoryOpen, checksOpen, setChecksOpen,
    changesReview, setChangesReview, openChangesReview, lineNotes, setLineNotes, prOpen, setPrOpen, reviewOpen, setReviewOpen, prReviewOpen, setPrReviewOpen, exportOpen, setExportOpen, fullFor, setFullFor,
  } = dialogs;
  return (
    <>
      {fullFor && sessions[fullFor.id] && (
        <FullAccessDialog
          direct={sessions[fullFor.id].workspace?.mode !== "worktree"}
          folder={sessions[fullFor.id].workspace?.originalDir ?? sessions[fullFor.id].cwd}
          onClose={() => setFullFor(null)}
          onConfirm={() => {
            ackFullAccess(fullFor.id);
            send({ type: "set-approval-mode", sessionId: fullFor.id, mode: "full" });
            setFullFor(null);
          }}
        />
      )}

      {undoConfirm && (
        <UndoDialog
          confirm={undoConfirm}
          onClose={server.clearUndoConfirm}
          onConfirm={() => {
            // الخادم يتأكد مرة ثانية: لو تغيّر ملف جديد بعد هذا التأكيد يرجّع تأكيداً جديداً بدل ما يتراجع
            send({ type: "undo-shell", sessionId: undoConfirm.sessionId, id: undoConfirm.id, acknowledged: undoConfirm.changed });
            server.clearUndoConfirm();
          }}
        />
      )}

      {server.rewindConfirm && (
        <RewindDialog
          confirm={server.rewindConfirm}
          onClose={server.clearRewindConfirm}
          onConfirm={() => {
            const c = server.rewindConfirm!;
            // الخادم يحسب الملفات من جديد: لو تغيّر ملف ما هو في القائمة يرجّع تأكيداً جديداً بدل ما يرجّع
            send({ type: "rewind-files", sessionId: c.sessionId, checkpoint: c.checkpoint, files: c.files });
            server.clearRewindConfirm();
          }}
        />
      )}

      {deleteFor && sessions[deleteFor.id] && (
        <DeleteSessionDialog
          session={sessions[deleteFor.id]}
          title={titleOf(sessions[deleteFor.id])}
          files={deleteChanges?.error ? undefined : deleteChanges?.files}
          loading={deleteLoading}
          count={deleteCount}
          onClose={() => setDeleteFor(null)}
          onDelete={(confirmFiles) => {
            deleteSession(deleteFor.id, confirmFiles);
            setDeleteFor(null);
          }}
          onMerge={() => {
            // النتيجة تظهر في الجلسة نفسها، فنفتحها
            setActiveId(deleteFor.id);
            setMergeFor(deleteFor);
            setDeleteFor(null);
          }}
        />
      )}

      {mergeFor && sessions[mergeFor.id] && activeWorktree(sessions[mergeFor.id]) && (
        <MergeDialog
          session={sessions[mergeFor.id]}
          changes={changes[mergeFor.id]}
          onClose={() => setMergeFor(null)}
          onMerge={(message) => {
            server.clearResult();
            mergeMessages.current[mergeFor.id] = message;
            send({ type: "merge-workspace", sessionId: mergeFor.id, message });
            setMergeFor(null);
          }}
        />
      )}

      {projectSettingsFor && <ProjectSettingsDialog {...projectSettingsFor} info={folderInfo} connected={connected} send={send} onClose={() => setProjectSettingsFor(null)} />}

      {reviewOpen && sessions[reviewOpen] && (
        <ReviewDialog
          sessionId={reviewOpen}
          engines={reviewEngines(sessions[reviewOpen]!.engine, engines?.statuses)}
          worktree={activeWorktree(sessions[reviewOpen]!)}
          send={send}
          onClose={() => setReviewOpen(null)}
        />
      )}

      {exportOpen && sessions[exportOpen] && <ExportDialog sessionId={exportOpen} load={server.fetchReport} onClose={() => setExportOpen(null)} />}

      {prReviewOpen && sessions[prReviewOpen] && (
        <PrReviewDialog
          sessionId={prReviewOpen}
          engines={reviewEngines(null, engines?.statuses)}
          blocked={!connected ? tx("بانتظار الاتصال.", "Waiting for the connection.") : isBusy(sessions[prReviewOpen]!.status) ? tx("انتظر نهاية الدور.", "Wait for the turn to end.") : null}
          send={send}
          onClose={() => setPrReviewOpen(null)}
        />
      )}

      {changesReview && sessions[changesReview.sessionId] && (() => {
        const s = sessions[changesReview.sessionId]!;
        const queued = isBusy(s.status) || !!s.workspaceOp || !!s.switchingEngine || !!s.queue?.length;
        return (
          <ChangesReviewDialog
            session={s}
            changes={changes[s.id]}
            loading={changesReview.askedAt > (changes[s.id]?.at ?? 0)}
            notes={lineNotes[s.id] ?? NO_NOTES}
            onNotes={(notes) => setLineNotes((m) => ({ ...m, [s.id]: notes }))}
            queued={queued}
            sendBlock={!connected ? tx(OFFLINE_MESSAGE, OFFLINE_MESSAGE_EN) : lost[s.id] ? tx("الجلسة منقطعة.", "The session is disconnected.") : unusableReason(s) ?? (s.workspaceOp === "deleting" ? workspaceOpLabel(s) : null)}
            onSend={(text) => {
              if (queued) return send({ type: "queue-add", sessionId: s.id, text, ...(s.model ? { model: s.model } : {}) }) !== false;
              // ما تأكد الاستلام: الملاحظات ترجع بدل ما تضيع
              const kept = lineNotes[s.id] ?? NO_NOTES;
              server.sendPrompt(s.id, text, []).catch(() => setLineNotes((m) => ({ ...m, [s.id]: [...kept, ...(m[s.id] ?? NO_NOTES).filter((n) => !kept.some((k) => sameSpot(k, n)))] })));
              return true;
            }}
            onRefresh={() => openChangesReview(s)}
            onClose={() => setChangesReview(null)}
          />
        );
      })()}

      {prOpen && sessions[prOpen.sessionId] && (
        <PrDialog
          key={prOpen.at}
          sessionId={prOpen.sessionId}
          openedAt={prOpen.at}
          draft={server.prDrafts[prOpen.sessionId]}
          result={server.prResults[prOpen.sessionId]}
          blocked={mergeBlockReason(sessions[prOpen.sessionId]!, connected)}
          send={send}
          onClose={() => setPrOpen(null)}
        />
      )}
      {checksOpen && sessions[checksOpen] && (
        <ChecksDialog sessionId={checksOpen} config={server.checksConfig[checksOpen]} connected={connected} runBlock={checksBlock(sessions[checksOpen]!)} send={send} onClose={() => setChecksOpen(null)} />
      )}

      {memoryOpen && sessions[memoryOpen.sessionId] && (
        <MemoryDialog
          key={memoryOpen.sessionId + (memoryOpen.draft ?? "")}
          sessionId={memoryOpen.sessionId}
          scratch={!!sessions[memoryOpen.sessionId]!.workspace?.scratch}
          memory={server.memoryScopes[memoryOpen.sessionId] ? server.memory[server.memoryScopes[memoryOpen.sessionId]!] : undefined}
          general={server.memory[GENERAL_MEMORY]}
          connected={connected}
          draft={memoryOpen.draft}
          send={send}
          onClose={() => setMemoryOpen(null)}
        />
      )}
    </>
  );
}
