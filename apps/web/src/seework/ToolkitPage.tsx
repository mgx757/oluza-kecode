/** صفحة «المكونات الإضافية»: تبويب لكل نوع (التطبيقات، المهارات، الوكلاء، الأوامر، خوادم MCP، الإضافات)، وحق المشروع المختار مفصول عن حق كل المشاريع */
import { useCallback, useEffect, useState } from "react";
import type { AppConnectorState, ClientCommand, ToolkitEditable, ToolkitItem, ToolkitKind } from "@seework/shared";
import { isRemoteMode } from "../deviceAuth";
import { FIGMA_MCP, McpDialog } from "../McpDialog";
import { composerText as tx, serverText } from "../composerLocale";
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

/** وش هذا النوع ومتى يفيد، سطر واحد */
const kindHint = (k: ToolkitKind) => ({
  skill: tx("خبرة جاهزة يستخدمها الوكيل من تلقاء نفسه عندما تناسب الطلب، مثل طريقة كتابة ملاحظات الإصدار.", "Know-how the agent uses by itself when it fits the request, such as how you write release notes."),
  agent: tx("مساعد له تعليماته ونموذجه، يسلّمه وكيل المحادثة جزءاً من العمل، مثل مراجع كود.", "A helper with its own instructions and model that the chat's agent hands part of the work to, such as a code reviewer."),
  command: tx("رسالة جاهزة تشغّلها بنفسك من مربع الكتابة باسمها، مثل /release-notes.", "A ready message you run yourself from the message box by name, such as /release-notes."),
  mcp: tx("خدمة خارجية تعطي الوكيل أدوات إضافية. كل أداة تمر على موافقتك.", "An outside service that gives the agent more tools. Each tool needs your approval."),
  plugin: tx("حزمة مثبّتة في Claude قد تحتوي على مهارات وأوامر ووكلاء.", "A package set up in Claude that can hold skills, commands and agents."),
})[k];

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
  const [apps, setApps] = useState(canEdit && (props.start ?? "apps") === "apps");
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
  const project = rows.some((i) => i.scope === "project");
  const groups = [
    { title: L.toolkitThis, rows: rows.filter((i) => i.scope === "project") },
    { title: tx("كل المشاريع", "All projects"), rows: rows.filter((i) => i.scope !== "project") },
  ].filter((g) => g.rows.length);
  const tab = (id: string, label: string, on: boolean, pick: () => void, count?: number) => (
    <button key={id} type="button" role="tab" aria-selected={on} onClick={pick} className={`px-gutter-md py-gutter-xs font-label text-label-sm ${on ? TS : TV}`}>{label}{count !== undefined && <> <bdi>({count})</bdi></>}</button>
  );
  return (
    <main className="flex-1 min-w-0 overflow-y-auto px-gutter-xl py-gutter-lg bg-light-surface dark:bg-dark-surface">
      <div className="max-w-[1160px] mx-auto space-y-gutter-md">
        <h1 className="sr-only">{L.toolkit}</h1>
        <div className={`flex border-b ${BOV} pb-gutter-sm`}><div role="tablist" aria-label={L.toolkit} className="sw-ring-tabs flex flex-wrap items-center gap-gutter-xs">
          {canEdit && tab("apps", L.toolkitApps, apps, () => setApps(true))}
          {KINDS.map((k) => tab(k, kindLabel(k), !apps && kind === k, () => { setApps(false); setKind(k); }, items ? toolkitRows(items, k, query).length : undefined))}
        </div></div>
        {apps ? (
          <ConnectedApps apps={props.apps ?? null} connected={connected} send={send} figma={{ on: !!items?.some((i) => i.own && i.name === FIGMA_MCP.name), add: () => setMcp("figma") }} />
        ) : (<>
        <p className={`m-0 font-body text-body-md ${TV}`}>{kindHint(kind)}</p>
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
          {canEdit && kind === "mcp" && <button type="button" className={BTN} disabled={!connected} onClick={() => setMcp("new")}>{L.toolkitNewMcp}</button>}
          {canEdit && kind === "mcp" && items && !items.some((i) => i.own && i.name === FIGMA_MCP.name) && <button type="button" className={BTN} disabled={!connected} onClick={() => setMcp("figma")}>{L.toolkitFigma}</button>}
        </div>
        {kind === "mcp" && !mcp && saved?.error && <p className="error-text" role="alert">{serverText(saved.error)}</p>}
        {rows.some((i) => i.outside) && <p className={`font-body text-body-sm ${TV}`}>{L.toolkitOutsideNote}</p>}
        {project && <p className={`font-body text-body-sm ${TV}`}>{L.toolkitTrust}</p>}
        {!rows.length ? (
          <p role="status" className={`font-body text-body-md ${TV}`}>{items ? L.toolkitEmpty : L.toolkitLoading}</p>
        ) : groups.map((g) => (
          <section key={g.title} aria-label={g.title}>
          {/* عنوان واحد لحاله ما يفيد: كل المشاريع هو الافتراضي */}
          {project && <h2 className={`m-0 pt-gutter-sm font-label text-label-md ${TV}`}>{g.title}</h2>}
          <ul className={`divide-y divide-light-outline-variant dark:divide-dark-outline-variant border-b ${BOV}`}>
            {g.rows.map((i) => (
              <li key={`${i.engine}|${i.file}|${i.name}`} className="flex flex-wrap items-start gap-gutter-sm py-gutter-sm" title={i.file}>
                <span className="mt-0.5 shrink-0 flex gap-gutter-xs"><EngineIcon engine={i.engine} size={16} />{i.own && <EngineIcon engine="codex" size={16} />}</span>
                <div className="min-w-40 flex-1">
                  <p className={`font-label text-label-md ${TS} [overflow-wrap:anywhere]`}><bdi>{i.kind === "command" ? `/${i.name}` : i.name}</bdi></p>
                  {i.description && <p dir="auto" className={`font-body text-body-sm ${TV} [overflow-wrap:anywhere]`}>{i.description}</p>}
                </div>
                {i.model && <span className={CHIP}><bdi>{i.model}</bdi></span>}
                {i.off && <span className={CHIP}>{L.toolkitOff}</span>}
                {i.outside && <span className={CHIP}>{L.toolkitOutside}</span>}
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
                  <button type="button" className={EDIT} disabled={!connected} title={L.toolkitEdit} aria-label={`${L.toolkitEdit} ${i.name}`} onClick={() => setDialog({ kind: i.kind as ToolkitEditable, item: i })}><Ms n="edit" className="text-icon-lg" /></button>
                )}
              </li>
            ))}
          </ul>
          </section>
        ))}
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
