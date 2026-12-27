import { type Engine } from "@seework/shared";
import { FolderPicker } from "./FolderPicker";
import { TrustDialog } from "./TrustDialog";
import { CloneDialog } from "./CloneDialog";
import { modelsFor } from "./models";
import { composerText as tx } from "./composerLocale";
import { StartDialog } from "./Workspace";
import type { Server } from "./useServer";
import type { StartChat } from "./useStartChat";

/** نوافذ بدء المحادثة: البدء، والاستنساخ، والثقة بالمجلد، ومتصفح المجلدات. activeProject = مجلد المحادثة المفتوحة */
export function StartDialogs({ server, start, activeProject, activeEngine }: { server: Server; start: StartChat; activeProject?: string; activeEngine?: Engine }) {
  const { connected, send, engines, folderInfo, modelsByEngine } = server;
  const { starting, trustPending, picker, startProject } = start;
  return (
    <>
      {starting && (
        <StartDialog
          focusStart={!!start.cwdParam && starting.dir === start.cwdParam}
          dir={starting.dir}
          engine={starting.engine}
          info={folderInfo}
          git={engines?.git}
          engines={engines}
          onClose={() => start.setStarting(null)}
          onPickFolder={() => start.setPicker("dialog")}
          onPickEngine={(engine) => start.startSession(starting.dir, engine)}
          model={start.startModel}
          models={modelsFor(starting.engine, modelsByEngine)}
          onPickModel={start.setStartModel}
          onSaveCopy={(copyFiles) => send({ type: "set-project-config", path: starting.dir, copyFiles })}
          onStart={start.confirmStart}
        />
      )}

      {start.cloneOpen && (
        <CloneDialog
          connected={connected}
          send={send}
          clones={server.clones}
          nativeFolder={server.nativeFolder}
          onClose={() => start.setCloneOpen(false)}
          onDone={(path) => {
            start.setCloneOpen(false);
            startProject(path, { cloned: true });
          }}
        />
      )}

      {trustPending && (
        <TrustDialog
          info={trustPending.info}
          cloned={start.trustCloned}
          onClose={() => start.decideTrust(null)}
          onDecide={(decision, mcp, hooks) => start.decideTrust({ decision, mcp, ...(hooks ? { hooks } : {}) })}
        />
      )}

      <FolderPicker
        open={picker !== null}
        initialPath={picker === "session" && activeProject ? activeProject : picker === "dialog" && starting ? starting.dir : start.cwd}
        listing={server.dirListing}
        requestList={(path) => send({ type: "list-dir", path })}
        chooseLabel={picker === "session" ? tx("فتح جلسة في هذا المجلد", "Open a session in this folder") : tx("اختيار هذا المجلد", "Choose this folder")}
        onClose={() => start.setPicker(null)}
        onChoose={(path) => start.pickFolder(path, activeEngine)}
      />
    </>
  );
}
