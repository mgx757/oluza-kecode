/** مركز التخصيص: المهارات والوكلاء والأوامر وخوادم MCP والإضافات المركّبة للمحرّكات، للمستخدم وللمشروع المختار */
import { useEffect, useState } from "react";
import type { ClientCommand, ToolkitItem, ToolkitKind } from "@kecode/shared";
import { EngineIcon } from "../icons";
import { L } from "./strings";

const TV = "text-light-on-surface-variant dark:text-dark-on-surface-variant";
const TS = "text-light-on-surface dark:text-dark-on-surface";
const BOV = "border-light-outline-variant dark:border-dark-outline-variant";
const FIELD = `rounded border ${BOV} bg-light-surface-container-low dark:bg-dark-surface-container-low px-gutter-sm py-gutter-xs font-body text-body-md ${TS}`;
const CHIP = `shrink-0 rounded-sm border ${BOV} px-gutter-sm font-label text-label-sm ${TV}`;

const KINDS: ToolkitKind[] = ["skill", "agent", "command", "mcp", "plugin"];
const kindLabel = (k: ToolkitKind) => ({ skill: L.toolkitSkills, agent: L.toolkitAgents, command: L.toolkitCommands, mcp: L.toolkitMcp, plugin: L.toolkitPlugins })[k];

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
  connected: boolean;
  send: (cmd: ClientCommand) => unknown;
}) {
  const [dir, setDir] = useState(props.current ?? "");
  const [kind, setKind] = useState<ToolkitKind>("skill");
  const [query, setQuery] = useState("");
  const { connected, send } = props;
  useEffect(() => {
    if (connected) send({ type: "list-toolkit", ...(dir ? { dir } : {}) });
  }, [dir, connected, send]);
  // رد لمشروع ثاني (اخترنا غيره قبل ما يوصل) ما ينعرض
  const items = props.data && (props.data.dir ?? "") === dir ? props.data.items : null;
  const rows = items ? toolkitRows(items, kind, query) : [];
  const project = !!items?.some((i) => i.scope === "project");
  return (
    <main className="flex-1 min-w-0 overflow-y-auto px-gutter-xl py-gutter-lg bg-light-surface dark:bg-dark-surface">
      <div className="max-w-4xl mx-auto space-y-gutter-md">
        <header>
          <h1 className={`font-title text-title-lg ${TS}`}>{L.toolkit}</h1>
          <p className={`font-body text-body-md ${TV}`}>{L.toolkitSub}</p>
        </header>
        <div className="flex flex-wrap gap-gutter-sm">
          <input type="search" dir="auto" aria-label={L.toolkitSearch} placeholder={L.toolkitSearch} value={query} onChange={(e) => setQuery(e.target.value)} className={`${FIELD} flex-1 min-w-40`} />
          <select aria-label={L.toolkitProject} value={dir} onChange={(e) => setDir(e.target.value)} className={`${FIELD} max-w-full`}>
            <option value="">{L.toolkitNoProject}</option>
            {props.projects.map((p) => <option key={p.dir} value={p.dir}>{p.name}</option>)}
          </select>
        </div>
        <div className={`flex flex-wrap gap-gutter-xs border-b ${BOV} pb-gutter-sm`} role="group" aria-label={L.toolkitKinds}>
          {KINDS.map((k) => (
            <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)} className={`rounded-sm px-gutter-sm py-gutter-xs font-label text-label-md ${kind === k ? `bg-light-surface-container-high dark:bg-dark-surface-container-high ${TS}` : TV}`}>
              {kindLabel(k)} {items && <bdi>{toolkitRows(items, k, query).length}</bdi>}
            </button>
          ))}
        </div>
        {project && <p className={`font-body text-body-sm ${TV}`}>{L.toolkitTrust}</p>}
        {!rows.length ? (
          <p role="status" className={`font-body text-body-md ${TV}`}>{items ? L.toolkitEmpty : L.toolkitLoading}</p>
        ) : (
          <ul className={`divide-y divide-light-outline-variant dark:divide-dark-outline-variant border-b ${BOV}`}>
            {rows.map((i) => (
              <li key={`${i.engine}|${i.file}|${i.name}`} className="flex items-start gap-gutter-sm py-gutter-sm" title={i.file}>
                <span className="mt-0.5 shrink-0"><EngineIcon engine={i.engine} size={16} /></span>
                <div className="min-w-0 flex-1">
                  <p className={`font-label text-label-md ${TS} [overflow-wrap:anywhere]`}><bdi>{i.kind === "command" ? `/${i.name}` : i.name}</bdi></p>
                  {i.description && <p dir="auto" className={`font-body text-body-sm ${TV} [overflow-wrap:anywhere]`}>{i.description}</p>}
                </div>
                {i.model && <span className={CHIP}><bdi>{i.model}</bdi></span>}
                {i.off && <span className={CHIP}>{L.toolkitOff}</span>}
                <span className={CHIP}>{i.scope === "project" ? L.toolkitThis : L.toolkitUser}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </main>
  );
}
