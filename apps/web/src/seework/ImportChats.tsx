import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { MAX_IMPORT_CHATS, type ClientCommand, type ImportableChat } from "@seework/shared";
import { composerText as tx, isEnglish, serverText } from "../composerLocale";
import { EngineIcon } from "../icons";
import { Modal } from "../Modal";
import { importStore } from "./importStore";

const keyOf = (c: ImportableChat) => `${c.engine}:${c.id}`;
const folderName = (cwd: string) => cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? cwd;
export const canImport = (c: ImportableChat) => !c.imported;

/** المحادثات مجمّعة حسب مجلدها، والمجموعة الأحدث أول */
export function importGroups(chats: readonly ImportableChat[], query: string): { cwd: string; chats: ImportableChat[] }[] {
  const q = query.trim().toLowerCase();
  const groups = new Map<string, { cwd: string; chats: ImportableChat[] }>();
  for (const c of chats) {
    if (q && !`${c.title} ${c.cwd}`.toLowerCase().includes(q)) continue;
    const key = c.cwd.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
    const g = groups.get(key) ?? { cwd: c.cwd, chats: [] };
    g.chats.push(c);
    groups.set(key, g);
  }
  return [...groups.values()];
}

/** «استيراد»: يختار محادثات من Claude Code وCodex وOpenCode، وتنضاف لمشاريعها. الأصل ما يتغيّر */
export function ImportChats(props: { connected: boolean; send: (cmd: ClientCommand) => boolean; onDone: (done: { sessionId: string; title: string }[]) => void; onClose: () => void }) {
  const { connected, send, onDone, onClose } = props;
  const last = useSyncExternalStore(importStore.subscribe, importStore.get, importStore.get);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    importStore.clear();
    if (connected) send({ type: "list-import-chats" });
  }, [connected, send]);
  useEffect(() => {
    if (!last?.done) return;
    setBusy(false);
    if (last.done.length) onDone(last.done);
    if (!last.failed) return onClose();
    setPicked(new Set());
    send({ type: "list-import-chats" });
  }, [last?.done]); // eslint-disable-line react-hooks/exhaustive-deps
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (last?.done && last.failed) setProblem(`${tx(`${last.failed} لم تُستورد`, `${last.failed} not imported`)}: ${serverText(last.error ?? "")}`);
  }, [last?.done]); // eslint-disable-line react-hooks/exhaustive-deps

  const chats = last?.chats;
  const groups = useMemo(() => importGroups(chats ?? [], query), [chats, query]);
  const toggle = (list: ImportableChat[], on: boolean) => setPicked((p) => {
    const next = new Set(p);
    for (const c of list) if (!on) next.delete(keyOf(c)); else if (next.size < MAX_IMPORT_CHATS) next.add(keyOf(c));
    return next;
  });
  const start = () => {
    const list = (chats ?? []).filter((c) => picked.has(keyOf(c)));
    setProblem(null);
    if (send({ type: "import-chats", chats: list.map((c) => ({ engine: c.engine, id: c.id })) })) setBusy(true);
  };
  const date = (at: number) => new Date(at).toLocaleDateString(isEnglish() ? "en" : "ar-u-nu-latn", { day: "numeric", month: "short", year: "numeric" });
  return (
    <Modal title={tx("استيراد المحادثات", "Import chats")} onClose={onClose} className="import-chats">
      <div className="modal-body">
        <input type="search" dir="auto" className="input" aria-label={tx("ابحث في المحادثات", "Search chats")} placeholder={tx("ابحث باسم المحادثة أو المشروع", "Search by chat or project")} value={query} onChange={(e) => setQuery(e.target.value)} />
        {problem && <p className="error-text" role="alert">{problem}</p>}
        {!chats ? <p className="muted" role="status">{tx("جارٍ البحث عن محادثاتك على الجهاز…", "Looking for your chats on this computer…")}</p>
          : !groups.length && <p className="muted" role="status">{chats.length ? tx("لا توجد نتيجة.", "No matches.") : tx("لم نعثر على محادثات من Claude أو Codex أو OpenCode على هذا الجهاز.", "No Claude, Codex or OpenCode chats were found on this computer.")}</p>}
        <div className="import-list">
          {groups.map((g) => {
            const open = g.chats.filter(canImport);
            const all = open.length > 0 && open.every((c) => picked.has(keyOf(c)));
            return (
              <fieldset key={g.cwd}>
                <legend title={g.cwd}>
                  <label><input type="checkbox" checked={all} disabled={!open.length || busy} onChange={(e) => toggle(open, e.target.checked)} /> <bdi>{folderName(g.cwd)}</bdi></label>
                  {!g.chats[0]!.folder && <small>{tx("مجلده غير موجود: ستُضاف كمحادثة سريعة", "Its folder is missing: added as a quick chat")}</small>}
                </legend>
                {g.chats.map((c) => (
                  <label key={keyOf(c)} className="import-row" data-off={canImport(c) ? undefined : ""}>
                    <input type="checkbox" checked={picked.has(keyOf(c))} disabled={!canImport(c) || busy} onChange={(e) => toggle([c], e.target.checked)} />
                    <EngineIcon engine={c.engine} size={16} />
                    <span><bdi>{c.title}</bdi></span>
                    <small>{c.imported ? tx("موجودة", "Already here") : date(c.at)}</small>
                  </label>
                ))}
              </fieldset>
            );
          })}
        </div>
        <p className="muted small-text">{tx("تعمل المحادثة على مجلد مشروعها مباشرة وبوضع «يدوي»، ولا يتغيّر الأصل. تظهر الأوامر القديمة مختصرة بدون مخرجاتها.", "The chat works directly in its project folder and asks before each action; the original doesn’t change. Old commands appear without their output.")}</p>
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>{tx("إلغاء", "Cancel")}</button>
          <button type="button" className="btn primary" disabled={!picked.size || busy || !connected} onClick={start}>{busy ? tx("جارٍ الاستيراد…", "Importing…") : picked.size ? tx(`استورد (${picked.size})`, `Import (${picked.size})`) : tx("استورد", "Import")}</button>
        </div>
      </div>
    </Modal>
  );
}
