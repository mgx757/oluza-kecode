import { DEFAULT_PREFERENCES, type Preferences, type SessionInfo } from "@seework/shared";
import { composerText as tx } from "./composerLocale";
import { IconCompress } from "./icons";
import { fmtTokens } from "./seework/artkShared";

/** نسبة امتلاء السياق (0-100)، أو null لو المحرّك ما عطى الحد */
export const contextPercent = (c: SessionInfo["context"]): number | null => (c?.window ? Math.min(100, Math.round((c.used / c.window) * 100)) : null);

/** القسم يطلع لما يكبر السياق عن 1%، أو وقت الضغط. محرّك ما يعطي الحد: يطلع مع أول رقم */
export const showContext = (s: SessionInfo): boolean => !!s.compacting || (!!s.context && (s.context.window ? s.context.used / s.context.window > 0.01 : s.context.used > 0));

/** قسم «السياق» في لوحة «البيئة»: كم امتلى، وزر يضغطه الحين. نسبة الضغط التلقائي في الإعدادات، والخط على الشريط يبيّنها */
export function ContextCard(props: { session: SessionInfo; preferences?: Preferences | null | undefined; onCompact?: (() => unknown) | undefined; disabled: boolean }) {
  const { session: s } = props;
  if (!showContext(s)) return null;
  const c = s.context;
  const pct = contextPercent(c);
  const { autoCompact, autoCompactAt: at } = props.preferences ?? DEFAULT_PREFERENCES;
  const auto = autoCompact && !!props.onCompact && pct !== null;
  return (
    <section className="env-context" aria-label={tx("السياق", "Context")}>
      <header>
        <strong>{tx("السياق", "Context")}</strong>
        <span className="env-context-side">
          {pct !== null && <b>{pct}%</b>}
          {c && <span dir="ltr" className="env-context-num">{fmtTokens(c.used)}{c.window ? ` / ${fmtTokens(c.window)}` : ""}</span>}
          {props.onCompact && (
            <button type="button" disabled={props.disabled || !!s.compacting} aria-label={tx("اضغط السياق الآن", "Compact the context now")} title={tx("اضغط السياق الآن: المحرّك يلخّص المحادثة ويكمل من الملخّص. رسائلك تبقى قدامك، بس الوكيل ممكن ينسى تفاصيل قديمة", "Compact now: the engine summarizes the chat and continues from the summary. Your messages stay here, but the agent may forget older details")} onClick={() => void props.onCompact!()}>
              <IconCompress size={16} />
            </button>
          )}
        </span>
      </header>
      {pct !== null && (
        <div className="env-context-bar" data-near={auto && pct >= at ? "" : undefined} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={tx("امتلاء السياق", "Context used")}>
          <span style={{ inlineSize: `${Math.max(2, pct)}%` }} />
          {auto && <i style={{ insetInlineStart: `${at}%` }} />}
        </div>
      )}
      {s.compacting && <span role="status">{tx("جاري ضغط السياق…", "Compacting the context…")}</span>}
    </section>
  );
}
