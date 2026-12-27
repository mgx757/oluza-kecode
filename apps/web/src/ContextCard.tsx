import { AUTO_COMPACT_AT, type SessionInfo } from "@kecode/shared";
import { composerText as tx } from "./composerLocale";
import { IconCompress } from "./icons";
import { fmtTokens } from "./seework/artkShared";

/** نسبة امتلاء السياق (0-100)، أو null لو المحرّك ما عطى الحد */
export const contextPercent = (c: SessionInfo["context"]): number | null => (c?.window ? Math.min(100, Math.round((c.used / c.window) * 100)) : null);

/** قسم «السياق» في لوحة «البيئة»: كم امتلى، ومتى ينضغط، وزر يضغطه الحين */
export function ContextCard(props: { session: SessionInfo; auto: boolean; onCompact?: (() => unknown) | undefined; disabled: boolean }) {
  const { session: s } = props;
  const c = s.context;
  const pct = contextPercent(c);
  const near = pct !== null && pct >= AUTO_COMPACT_AT * 100;
  return (
    <section className="env-context" aria-label={tx("السياق", "Context")}>
      <header>
        <strong>{tx("السياق", "Context")}</strong>
        <span className="env-context-side">
          {pct !== null && <b>{pct}%</b>}
          {c && <span dir="ltr" className="env-context-num">{fmtTokens(c.used)}{c.window ? ` / ${fmtTokens(c.window)}` : ""}</span>}
          {props.onCompact && (
            <button type="button" disabled={props.disabled || !!s.compacting} aria-label={tx("اضغط السياق الآن", "Compact the context now")} title={tx("اضغط السياق الآن: المحرّك يلخّص المحادثة ويكمل من الملخّص. رسائلك تبقى قدامك", "Compact now: the engine summarizes the chat and continues from the summary. Your messages stay here")} onClick={() => void props.onCompact!()}>
              <IconCompress size={16} />
            </button>
          )}
        </span>
      </header>
      {pct !== null && (
        <div className="env-context-bar" data-near={near ? "" : undefined} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={tx("امتلاء السياق", "Context used")}>
          <span style={{ inlineSize: `${Math.max(2, pct)}%` }} />
        </div>
      )}
      <footer>
        <span role="status">
          {s.compacting
            ? tx("جاري ضغط السياق…", "Compacting the context…")
            : !c
              ? tx("يظهر مع الرد الجاي، لو المحرّك يعطيه", "Appears with the next reply, if the engine reports it")
              : pct === null
                ? tx("المحرّك ما يعطي الحد", "The engine doesn't report the limit")
                : props.auto && props.onCompact
                  ? tx(`ينضغط لحاله عند ${AUTO_COMPACT_AT * 100}%`, `Compacts on its own at ${AUTO_COMPACT_AT * 100}%`)
                  : null}
        </span>
      </footer>
    </section>
  );
}
