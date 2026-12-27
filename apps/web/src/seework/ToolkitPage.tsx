/** صفحة «المكونات الإضافية»: قسم للتطبيقات المربوطة، وقسم للمهارات والوكلاء والأوامر وخوادم MCP والإضافات المركّبة للمحرّكات، للمستخدم وللمشروع المختار */
import { useCallback, useEffect, useState } from "react";
import type { AppConnectorState, ClientCommand, ToolkitEditable, ToolkitItem, ToolkitKind } from "@seework/shared";
import { isRemoteMode } from "../deviceAuth";
import { FIGMA_MCP, McpDialog } from "../McpDialog";
import { serverText } from "../composerLocale";
import { ToolkitDialog, type ToolkitOpened, type ToolkitSaved } from "../ToolkitDialog";
import { EngineIcon } from "../icons";
import { ConnectedApps } from "./ConnectedApps";
import { Ms } from "./Ms";
import { L } from "./strings";

const TV = "text-light-on-surface-variant dark:text-dark-on-surface-variant";
const TS = "text-light-on-surface dark:text-dark-on-surface";
const BOV = "border-light-outline-variant dark:border-dark-outline-variant";
const FIELD = `rounded border ${BOV} bg-light-surface-container-low dark:bg-dark-surface-container-low px-gutter-sm py-gutter-xs font-body text-body-md ${TS}`;
const CHIP = `shrink-0 rounded-sm border ${BOV} px-gutter-sm font-label text-label-sm ${TV}`;

const KINDS: ToolkitKind[] = ["skill", "agent", "command", "mcp", "plugin"];
const kindLabel = (k: ToolkitKind) => ({ skill: L.toolkitSkills, agent: L.toolkitAgents, command: L.toolkitCommands, mcp: L.toolkitMcp, plugin: L.toolkitPlugins })[k];

const editable = (k: ToolkitKind): k is ToolkitEditable => k === "skill" || k === "agent" || k === "command";
const BTN = `shrink-0 rounded border ${BOV} px-gutter-sm py-gutter-xs font-label text-label-md ${TS} disabled:opacity-50`;

const EDIT = `shrink-0 inline-flex size-8 items-center justify-center rounded ${TV} hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface disabled:opacity-50`;

/** حق المشروع أول، ثم بالاسم */
export function toolkitRows(items: readonly ToolkitItem[], kind: ToolkitKind, query: string): ToolkitItem[] {
  const q = query.trim().toLowerCase();
  return items
    .filter((i) => i.kind === kind && (!q || `${i.name} ${i.description ?? ""}`.toLowerCase().includes(q)))
    .sort((a, b) => (a.scope === b.scope ? a.name.localeCompare(b.name) : a.scope === "project" ? -1 : 1));
}

export function SwToolkit(props: {
  data: { dir?: string; items: ToolkitItem[] } | null;
  projects: { dir: string; name: string }[];
  current?: string;
  apps?: AppConnectorState[] | null;
  opened?: ToolkitOpened;
  saved?: ToolkitSaved;
  connected: boolean;
  send: (cmd: ClientCommand) => unknown;
  /** القسم المفتوح أول؛ الجوال ما يربط تطبيقات فيفتح على المهارات */
  start?: "apps" | "skills";
}) {
  const [dir, setDir] = useState(props.current ?? "");
  const [kind, setKind] = useState<ToolkitKind>("skill");
  const [query, setQuery] = useState("");
  const [dialog, setDialog] = useState<{ kind: ToolkitEditable; item?: ToolkitItem } | null>(null);
  const { connected, send } = props;
  const [mcp, setMcp] = useState<"new" | "figma" | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const canEdit = !isRemoteMode();
  const [section, setSection] = useState(canEdit ? props.start ?? "apps" : "skills");
  const onSaved = useCallback(() => {
    setDialog(null);
    setMcp(null);
    setRemoving(null);
    send({ type: "list-toolkit", ...(dir ? { dir } : {}) });
  }, [dir, send]);
  useEffect(() => {
    if (connected) send({ type: "list-toolkit", ...(dir ? { dir } : {}) });
  }, [dir, connected, send]);
  // تشغيل وإطفاء وحذف الخوادم من القائمة نفسها: نعيد القراءة بعد الرد
  const { saved } = props;
  useEffect(() => {
    if (saved && !saved.error && !saved.file) onSaved();
  }, [saved, onSaved]);
  // رد لمشروع ثاني (اخترنا غيره قبل ما يوصل) ما ينعرض
  const items = props.data && (props.data.dir ?? "") === dir ? props.data.items : null;
  const rows = items ? toolkitRows(items, kind, query) : [];
  const project = !!items?.some((i) => i.scope === "project");
  return (
    <main className="flex-1 min-w-0 overflow-y-auto px-gutter-xl py-gutter-lg bg-light-surface dark:bg-dark-surface">
      <div className="max-w-[1160px] mx-auto space-y-gutter-md">
        <h1 className={`font-title text-title-lg ${TS}`}>{L.toolkit}</h1>
        {canEdit && (
          <div role="group" aria-label={L.toolkit} className={`grid grid-cols-2 gap-gutter-xs rounded-xl border ${BOV} bg-light-surface-container-low dark:bg-dark-surface-container-low p-1`}>
            {(["apps", "skills"] as const).map((s) => (
              <button key={s} type="button" aria-pressed={section === s} onClick={() => setSection(s)} className={`h-9 rounded-lg font-label text-label-lg transition-colors ${section === s ? `bg-light-surface-container-high dark:bg-dark-surface-container-high ${TS}` : TV}`}>{s === "apps" ? L.toolkitApps : L.toolkitSkills}</button>
            ))}
          </div>
        )}
        {section === "apps" ? (
          <ConnectedApps apps={props.apps ?? null} connected={connected} send={send} figma={{ on: !!items?.some((i) => i.own && i.name === FIGMA_MCP.name), add: () => setMcp("figma") }} />
        ) : (<>
        <div className="flex flex-wrap gap-gutter-sm">
          <input type="search" dir="auto" aria-label={L.toolkitSearch} placeholder={L.toolkitSearch} value={query} onChange={(e) => setQuery(e.target.value)} className={`${FIELD} flex-1 min-w-40`} />
          <select aria-label={L.toolkitProject} value={dir} onChange={(e) => setDir(e.target.value)} className={`${FIELD} max-w-full`}>
            <option value="">{L.toolkitNoProject}</option>
            {props.projects.map((p) => <option key={p.dir} value={p.dir}>{p.name}</option>)}
          </select>
          {canEdit && editable(kind) && (
            <button type="button" className={BTN} disabled={!connected} onClick={() => setDialog({ kind })}>
              {{ skill: L.toolkitNewSkill, agent: L.toolkitNewAgent, command: L.toolkitNewCommand }[kind]}
            </button>
          )}
        </div>
        <div className={`flex flex-wrap gap-gutter-xs border-b ${BOV} pb-gutter-sm`} role="group" aria-label={L.toolkitKinds}>
          {KINDS.map((k) => (
            <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)} className={`rounded-sm px-gutter-sm py-gutter-xs font-label text-label-md ${kind === k ? `bg-light-surface-container-high dark:bg-dark-surface-container-high ${TS}` : TV}`}>
              {kindLabel(k)} {items && <bdi>{toolkitRows(items, k, query).length}</bdi>}
            </button>
          ))}
        </div>
        {canEdit && kind === "mcp" && (
          <div className="flex flex-wrap gap-gutter-sm">
            <button type="button" className={BTN} disabled={!connected} onClick={() => setMcp("new")}>{L.toolkitNewMcp}</button>
            {items && !items.some((i) => i.own && i.name === FIGMA_MCP.name) && <button type="button" className={BTN} disabled={!connected} onClick={() => setMcp("figma")}>{L.toolkitFigma}</button>}
          </div>
        )}
        {kind === "mcp" && !mcp && saved?.error && <p className="error-text" role="alert">{serverText(saved.error)}</p>}
        {rows.some((i) => i.outside) && <p className={`font-body text-body-sm ${TV}`}>{L.toolkitOutsideNote}</p>}
        {project && <p className={`font-body text-body-sm ${TV}`}>{L.toolkitTrust}</p>}
        {!rows.length ? (
          <p role="status" className={`font-body text-body-md ${TV}`}>{items ? L.toolkitEmpty : L.toolkitLoading}</p>
        ) : (
          <ul className={`divide-y divide-light-outline-variant dark:divide-dark-outline-variant border-b ${BOV}`}>
            {rows.map((i) => (
              <li key={`${i.engine}|${i.file}|${i.name}`} className="flex flex-wrap items-start gap-gutter-sm py-gutter-sm" title={i.file}>
                <span className="mt-0.5 shrink-0 flex gap-gutter-xs"><EngineIcon engine={i.engine} size={16} />{i.own && <EngineIcon engine="codex" size={16} />}</span>
                <div className="min-w-40 flex-1">
                  <p className={`font-label text-label-md ${TS} [overflow-wrap:anywhere]`}><bdi>{i.kind === "command" ? `/${i.name}` : i.name}</bdi></p>
                  {i.description && <p dir="auto" className={`font-body text-body-sm ${TV} [overflow-wrap:anywhere]`}>{i.description}</p>}
                </div>
                {i.model && <span className={CHIP}><bdi>{i.model}</bdi></span>}
                {i.off && <span className={CHIP}>{L.toolkitOff}</span>}
                {(i.outside || i.scope === "project") && <span className={CHIP}>{i.outside ? L.toolkitOutside : L.toolkitThis}</span>}
                {canEdit && i.own && (removing === i.name ? (
                  <>
                    <button type="button" className={BTN} disabled={!connected} onClick={() => send({ type: "remove-mcp", name: i.name })}>{L.toolkitRemoveSure}</button>
                    <button type="button" className={BTN} onClick={() => setRemoving(null)}>{L.toolkitKeep}</button>
                  </>
                ) : (
                  <>
                    <button type="button" className={BTN} disabled={!connected} aria-label={`${i.off ? L.toolkitOn : L.toolkitTurnOff} ${i.name}`} onClick={() => send({ type: "set-mcp", name: i.name, on: !!i.off })}>{i.off ? L.toolkitOn : L.toolkitTurnOff}</button>
                    <button type="button" className={BTN} disabled={!connected} aria-label={`${L.toolkitRemove} ${i.name}`} onClick={() => setRemoving(i.name)}>{L.toolkitRemove}</button>
                  </>
                ))}
                {canEdit && editable(i.kind) && (
                  <button type="button" className={EDIT} disabled={!connected} title={L.toolkitEdit} aria-label={`${L.toolkitEdit} ${i.name}`} onClick={() => setDialog({ kind: i.kind as ToolkitEditable, item: i })}><Ms n="edit" className="text-[18px]" /></button>
                )}
              </li>
            ))}
          </ul>
        )}
        </>)}
      </div>
      {mcp && <McpDialog key={mcp} figma={mcp === "figma"} saved={saved ?? null} connected={connected} send={send} onClose={() => setMcp(null)} onSaved={onSaved} />}
      {dialog && (
        <ToolkitDialog
          kind={dialog.kind}
          {...(dialog.item ? { item: dialog.item } : {})}
          {...(dir ? { dir } : {})}
          opened={props.opened ?? null}
          saved={props.saved ?? null}
          connected={connected}
          send={send}
          onClose={() => setDialog(null)}
          onSaved={onSaved}
        />
      )}
    </main>
  );
}
