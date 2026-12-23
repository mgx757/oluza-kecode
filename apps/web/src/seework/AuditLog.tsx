/** سجل السماح التلقائي: كل أداة سمح لها Kecode بدون ما يسأل، ومتى وليش */
import { useEffect, useState } from "react";
import { ENGINES, type AuditEntry, type AuditWhy } from "@kecode/shared";
import type { AuditLogData } from "../useServer";
import { EngineIcon } from "../icons";
import { Reveal } from "../hiddenChars";
import { relTime } from "../sidebarModel";
import { L } from "./strings";

const TV = "text-light-on-surface-variant dark:text-dark-on-surface-variant";
const TS = "text-light-on-surface dark:text-dark-on-surface";
const BOV = "border-light-outline-variant dark:border-dark-outline-variant";
const BTN = `rounded-sm border ${BOV} px-gutter-sm py-gutter-xs font-label text-label-sm ${TS}`;
const PAGE = 100;

export const whyText = (why: AuditWhy): string =>
  ({ partial: L.auditPartial, full: L.auditFull, address: L.auditAddress, check: L.auditCheck, policy: L.auditPolicy })[why];

export function AuditLog(props: { log: AuditLogData | null; connected: boolean; onLoad: (query: string, limit: number) => void; now?: number; startOpen?: boolean }) {
  const [open, setOpen] = useState(props.startOpen ?? false);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const { connected, onLoad } = props;
  useEffect(() => {
    if (!open || !connected) return;
    const t = setTimeout(() => onLoad(query.trim(), limit), query ? 250 : 0);
    return () => clearTimeout(t);
    // onLoad يتجدد مع كل رسم
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, connected, query, limit]);
  const log = props.log;
  return (
    <section id="set-audit" aria-label={L.auditTitle} className={`border-t ${BOV} p-gutter-md space-y-gutter-sm`}>
      <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
        <h3 className={`font-label text-label-lg ${TS}`}>{L.auditTitle}</h3>
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={BTN}>{open ? L.auditHide : L.auditShow}</button>
      </div>
      <p className={`font-body text-body-sm ${TV}`}>{L.auditHint}</p>
      {open && (
        <>
          <input
            type="search"
            aria-label={L.auditSearch}
            placeholder={L.auditSearch}
            value={query}
            maxLength={200}
            onChange={(e) => {
              setQuery(e.target.value);
              setLimit(PAGE);
            }}
            className={`h-8 w-full rounded-sm border ${BOV} bg-light-surface-container dark:bg-dark-surface-container px-gutter-sm font-body text-body-sm ${TS}`}
          />
          {log && !log.entries.length && <p className={`font-body text-body-sm ${TV}`}>{log.query ? L.auditNoMatch : L.auditEmpty}</p>}
          {!!log?.entries.length && (
            <ol className={`m-0 max-h-[480px] list-none overflow-y-auto rounded-sm border ${BOV} p-0 divide-y divide-light-outline-variant dark:divide-dark-outline-variant`}>
              {log.entries.map((e, i) => <Entry key={`${e.at}:${i}`} e={e} now={props.now} />)}
            </ol>
          )}
          {log && log.total > log.entries.length && (
            <button type="button" className={BTN} onClick={() => setLimit(limit + PAGE)}>{L.auditMore(log.entries.length, log.total)}</button>
          )}
        </>
      )}
    </section>
  );
}

function Entry({ e, now }: { e: AuditEntry; now?: number }) {
  const project = e.dir?.split(/[\\/]/).filter(Boolean).at(-1);
  return (
    <li className="space-y-gutter-xs px-gutter-sm py-gutter-sm">
      <div className={`flex flex-wrap items-center gap-x-gutter-sm gap-y-gutter-xs font-label text-label-sm ${TV}`}>
        <EngineIcon engine={e.engine} size={14} />
        <span className={TS}>{ENGINES.find((x) => x.id === e.engine)?.label ?? e.engine}{e.sub ? ` · ${L.auditSub}` : ""}</span>
        <bdi>{e.tool}</bdi>
        {project && <bdi title={e.dir}>{project}</bdi>}
        <time dateTime={new Date(e.at).toISOString()} title={new Date(e.at).toLocaleString()}>{relTime(e.at, now)}</time>
        <span className={`rounded-sm border ${BOV} px-gutter-xs`}>{whyText(e.why)}</span>
      </div>
      {e.what && <pre dir="ltr" className={`m-0 whitespace-pre-wrap font-mono text-[12px] [overflow-wrap:anywhere] ${TS}`}><Reveal text={e.what} /></pre>}
    </li>
  );
}
