import { useEffect, useRef, useState } from "react";
import type { SessionInfo } from "@seework/shared";
import { fmtTokens, HOVER, INK, LINE, MUTED } from "./artkShared";
import { Ms } from "./Ms";
import { L } from "./strings";

const short = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : fmtTokens(n));

/** الإدخال والإخراج والكاش والتكلفة، أو null قبل أول استهلاك يبلّغ عنه المحرّك. full = الرقم كامل للتلميح */
export function usageRows(s: SessionInfo): { label: string; value: string; full: string }[] | null {
  const u = s.usage;
  const cost = u?.costUsd;
  if (!u || !(u.inputTokens || u.outputTokens || u.cacheReadTokens || cost)) return null;
  const tokens = (label: string, n = 0) => ({ label, value: short(n), full: n.toLocaleString("en-US") });
  const money = cost === undefined ? "—" : `$${cost.toFixed(2)}`;
  return [tokens(L.envInput, u.inputTokens), tokens(L.envOutput, u.outputTokens), tokens(L.envCache, u.cacheReadTokens), { label: L.cost, value: money, full: money }];
}

/** أعلى المحادثة على اليسار: زر الطرفية، و«!» شفافة تفتح استهلاك المحادثة وتكلفتها */
export function ChatUsage(props: { session: SessionInfo; terminal?: { open: boolean; off: string | null; toggle: () => void } }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => setOpen(false), [props.session.id]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  const rows = usageRows(props.session);
  const t = props.terminal;
  if (!rows && !t) return null;
  return (
    <div ref={wrap} className="absolute top-gutter-xs end-gutter-sm z-raised flex items-center gap-0.5">
      {t && (
        <button type="button" title={t.off ?? L.terminal} aria-label={L.terminal} aria-pressed={t.open} disabled={!!t.off && !t.open} onClick={t.toggle} className={`inline-flex size-8 items-center justify-center rounded-full ${t.open ? INK : MUTED} ${HOVER} disabled:opacity-40`}>
          <Ms n="terminal" className="text-icon-xl" />
        </button>
      )}
      {rows && <>
      <button ref={button} type="button" title={L.usageButton} aria-label={L.usageButton} aria-expanded={open} onClick={() => setOpen((v) => !v)} className={`inline-flex size-8 items-center justify-center rounded-full ${open ? INK : `${MUTED} opacity-60 hover:opacity-100 focus-visible:opacity-100`} ${HOVER} transition-opacity duration-state-change`}>
        <Ms n="data_usage" className="text-icon-xl" />
      </button>
      {open && (
        <dl aria-label={L.usageButton} className={`absolute top-full end-0 m-0 mt-1 w-48 rounded-lg border ${LINE} bg-light-surface-container-lowest dark:bg-dark-surface-container-low shadow-lg px-gutter-md py-gutter-sm space-y-gutter-xs`}>
          {rows.map((r) => (
            <div key={r.label} className="flex items-center justify-between gap-gutter-md">
              <dt className={`font-label text-label-md ${MUTED}`}>{r.label}</dt>
              <dd className={`m-0 font-mono text-mono-sm tabular-nums ${INK}`} dir="ltr" title={r.full}>{r.value}</dd>
            </div>
          ))}
        </dl>
      )}
      </>}
    </div>
  );
}
