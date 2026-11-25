import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { TEAM_BODY_MAX, TEAM_ID_LENGTH, TEAM_ID_PREFIX, TEAM_TITLE_MAX, checkTeamBody, teamIdChars, type TeamConversation, type TeamMessage, type TeamProfile, type TeamRequest, type TeamRespondAction, type TeamSnapshot } from "@seework/shared";
import { CopyIconButton } from "./Chat";
import { dayLabel, timeLabel } from "./chatsModel";
import { IconCheck, IconChevron, IconClose, IconFile, IconLock, IconReply, IconRetry, IconSearch, IconSend, IconSidebarCollapse, IconSidebarExpand, IconTrash, IconUserPlus, IconUsersPlus, IconWarn, NavIcon } from "./icons";
import { Modal } from "./Modal";
import { badgeText } from "./notificationsModel";
import { useNarrow } from "./Parallel";
import { OFFLINE_MESSAGE } from "./promptAck";
import { norm } from "./searchModel";
import { ItemMenu, KebabButton, useItemMenu } from "./SessionMenu";
import { lsGet, lsSet, num } from "./sessionUi";
import { contactsOf, incomingRequests, messageRows, outgoingRequests, secretIn, sortConversations, tokenize, type MessageRow, type Outgoing } from "./teamModel";
import type { Team } from "./useTeam";
import "./chats.css";
import "./team.css";

const RAIL_KEY = "seework.team.rail";
/** مسودات المحادثات (تبقى عند التنقل بين الصفحات) */
const drafts = new Map<string, string>();

type DialogKind = "add" | "room" | "requests";

/** «الفريق»: قائمة الطلبات والخاصة والغرف، ومحادثة نصية بين الناس (بدون أي وكيل) */
export function TeamPage(props: { team: Team; connected: boolean; activeId?: string; onOpen: (id?: string) => void }) {
  const { team, connected, activeId } = props;
  const { snapshot } = team.state;
  const narrow = useNarrow();
  const [railOpen, setRailOpen] = useState(() => lsGet(RAIL_KEY) !== "0");
  const [dialog, setDialog] = useState<DialogKind | null>(null);
  const open = railOpen && !narrow;
  const conv = snapshot?.conversations.find((c) => c.id === activeId);

  // رسائل المحادثة المفتوحة تنجاب مرة لكل اتصال
  const needs = connected && !!conv && !team.state.loaded[conv.id] && !team.state.loadError[conv.id];
  useEffect(() => {
    if (needs && conv) team.load(conv.id);
  }, [needs, conv?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // المقروء: المحادثة مفتوحة والنافذة ظاهرة
  const unread = conv?.unread ?? 0;
  const canRead = connected && !!conv && unread > 0 && !!team.state.loaded[conv.id];
  useEffect(() => {
    if (!canRead || !conv) return;
    const read = () => document.visibilityState === "visible" && team.markRead(conv.id);
    read();
    document.addEventListener("visibilitychange", read);
    return () => document.removeEventListener("visibilitychange", read);
  }, [canRead, unread, conv?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!snapshot)
    return (
      <div className="page-fill tm-center muted" role="status">
        {connected ? "جارٍ تحميل الفريق…" : OFFLINE_MESSAGE}
      </div>
    );

  return (
    <div className="page-fill pr-room">
      <div className={`pr-focus tm-page ${open ? "" : "rail-closed"}`}>
        <TeamRail
          snapshot={snapshot}
          team={team}
          open={open}
          canToggle={!narrow}
          activeId={conv?.id}
          connected={connected}
          onToggle={() => {
            lsSet(RAIL_KEY, railOpen ? "0" : "1");
            setRailOpen(!railOpen);
          }}
          onOpen={props.onOpen}
          onDialog={setDialog}
        />
        <div className="pr-focus-main ch-main">
          <header className="tm-head">
            {conv ? (
              <>
                <ConvAvatar conv={conv} meId={snapshot.me.publicId} />
                <div className="tm-head-where">
                  <h1 className="tm-head-title" dir="auto">
                    {conv.title}
                  </h1>
                  <span className="tm-head-sub">{conv.kind === "room" ? `${num(conv.members.length)} أعضاء: ${conv.members.map((m) => m.name).join("، ")}` : <bdi dir="ltr" className="mono">{otherOf(conv, snapshot.me.publicId)?.publicId}</bdi>}</span>
                </div>
              </>
            ) : (
              <div className="tm-head-where">
                <h1 className="tm-head-title">الفريق</h1>
              </div>
            )}
            {snapshot.demo && (
              <span className="badge tone-warning tm-demo" title="رسائل وأشخاص للتجربة، ترجع لأصلها مع كل تشغيل">
                بيانات تجريبية
              </span>
            )}
          </header>
          {conv ? (
            <Conversation key={conv.id} conv={conv} me={snapshot.me} team={team} connected={connected} />
          ) : (
            <div className="tm-center">
              <div className="tm-blank">
                <NavIcon name="team" size={26} />
                <h2>{activeId ? "المحادثة غير موجودة" : "اختر محادثة"}</h2>
                <p className="muted">دردشة نصية مع فريقك. أضف أحداً بمعرّفه، أو أنشئ غرفة من محادثاتك الخاصة.</p>
                <button type="button" className="btn small" onClick={() => setDialog("add")}>
                  <IconUserPlus size={14} />
                  إضافة بالمعرّف
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
      {dialog === "add" && <AddDialog me={snapshot.me} team={team} onClose={() => setDialog(null)} />}
      {dialog === "room" && (
        <RoomDialog
          contacts={contactsOf(snapshot)}
          team={team}
          onClose={() => setDialog(null)}
          onCreated={(id) => {
            setDialog(null);
            props.onOpen(id);
          }}
        />
      )}
      {dialog === "requests" && (
        <Modal title="طلبات الفريق" onClose={() => setDialog(null)}>
          <div className="modal-body">
            <RequestList snapshot={snapshot} team={team} connected={connected} />
          </div>
        </Modal>
      )}
    </div>
  );
}

const otherOf = (c: TeamConversation, meId: string) => c.members.find((m) => m.publicId !== meId);

// ---------------------------------------------------------------- الصور الرمزية

const TONES = ["--accent", "--success", "--violet", "--warning", "--info", "--danger"];

export function Avatar({ profile, size = 28 }: { profile?: TeamProfile; size?: number }) {
  const id = profile?.publicId ?? "";
  const tone = TONES[[...id].reduce((n, c) => n + c.charCodeAt(0), 0) % TONES.length];
  const style = { width: size, height: size, fontSize: Math.round(size * 0.42), "--tm-tone": `var(${tone})` } as CSSProperties;
  // صور مضمّنة فقط: رابط خارجي يكشف للطرف الثاني متى تفتح المحادثة
  if (profile?.avatar?.startsWith("data:image/")) return <img className="tm-avatar" style={style} src={profile.avatar} alt="" />;
  return (
    <span className="tm-avatar" style={style} aria-hidden="true">
      {[...(profile?.name ?? "؟")][0]}
    </span>
  );
}

function ConvAvatar({ conv, meId, size = 28 }: { conv: TeamConversation; meId: string; size?: number }) {
  if (conv.kind === "dm") return <Avatar profile={otherOf(conv, meId)} size={size} />;
  return (
    <span className="tm-avatar tm-room-ico" style={{ width: size, height: size }} aria-hidden="true">
      <NavIcon name="team" size={Math.round(size * 0.55)} stroke={1.8} />
    </span>
  );
}

// ---------------------------------------------------------------- الشريط

function TeamRail(props: { snapshot: TeamSnapshot; team: Team; open: boolean; canToggle: boolean; activeId?: string; connected: boolean; onToggle: () => void; onOpen: (id: string) => void; onDialog: (d: DialogKind) => void }) {
  const { snapshot, open } = props;
  const meId = snapshot.me.publicId;
  const [q, setQ] = useState("");
  const n = norm(q);
  const match = (c: TeamConversation) => !n || !open || norm(c.title).includes(n) || c.members.some((m) => norm(m.name).includes(n)) || norm(c.last?.body ?? "").includes(n);
  const convs = sortConversations(snapshot.conversations).filter(match);
  const dms = convs.filter((c) => c.kind === "dm");
  const rooms = convs.filter((c) => c.kind === "room");
  const incoming = incomingRequests(snapshot);
  const item = (c: TeamConversation) => <ConvItem key={c.id} conv={c} meId={meId} open={open} active={c.id === props.activeId} onOpen={() => props.onOpen(c.id)} />;
  const section = (label: string, count: number, children: ReactNode, action?: ReactNode) => (
    <section className="tm-section" aria-label={label}>
      {open && (
        <div className="pr-chat-group tm-section-head">
          <span>{label}</span>
          {count > 0 && <span className="tm-unread">{badgeText(count)}</span>}
          {action}
        </div>
      )}
      {children}
    </section>
  );
  const add = (
    <button type="button" className="icon-btn pr-rail-btn" aria-label="إضافة بالمعرّف" title="إضافة بالمعرّف" onClick={() => props.onDialog("add")}>
      <IconUserPlus size={16} />
    </button>
  );
  const unread = (list: TeamConversation[]) => list.reduce((x, c) => x + c.unread, 0);
  return (
    <nav className={`pr-rail tm-rail ${open ? "" : "closed"}`} aria-label="الفريق">
      <div className="pr-rail-head">
        {open && (
          <>
            <strong className="tm-rail-title">الفريق</strong>
            {add}
            <button type="button" className="icon-btn pr-rail-btn" aria-label="غرفة جديدة" title="غرفة جديدة" onClick={() => props.onDialog("room")}>
              <IconUsersPlus size={16} />
            </button>
          </>
        )}
        {props.canToggle && (
          <button type="button" className="icon-btn small" aria-expanded={open} aria-label={open ? "طي قائمة الفريق" : "فتح قائمة الفريق"} title={open ? "طي القائمة" : "فتح القائمة"} onClick={props.onToggle}>
            {open ? <IconSidebarCollapse size={15} /> : <IconSidebarExpand size={15} />}
          </button>
        )}
      </div>
      {!open && <div className="tm-closed-add">{add}</div>}
      {open && (
        <label className="ch-search tm-search">
          <IconSearch size={14} />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="ابحث في الفريق…" aria-label="ابحث في الفريق" dir={q ? "auto" : undefined} onKeyDown={(e) => e.key === "Escape" && setQ("")} />
        </label>
      )}
      <div className="tm-list">
        {open ? (
          !n && snapshot.requests.length > 0 && section("الطلبات", incoming.length, <RequestList snapshot={snapshot} team={props.team} connected={props.connected} />)
        ) : (
          incoming.length > 0 && (
            <button type="button" className="icon-btn tm-req-ico" aria-label={`الطلبات: ${incoming.length}`} title="الطلبات" onClick={() => props.onDialog("requests")}>
              <NavIcon name="bell" size={17} />
              <span className="tm-unread">{badgeText(incoming.length)}</span>
            </button>
          )
        )}
        {section("الخاصة", unread(dms), dms.length ? <ul className="tm-items">{dms.map(item)}</ul> : open && <p className="pr-rail-empty muted">{n ? "ما فيه نتائج." : "ما فيه محادثات خاصة بعد."}</p>)}
        {section("الغرف", unread(rooms), rooms.length ? <ul className="tm-items">{rooms.map(item)}</ul> : open && <p className="pr-rail-empty muted">{n ? "ما فيه نتائج." : "ما فيه غرف بعد."}</p>)}
      </div>
      <div className="tm-me" title={`${snapshot.me.name} · ${meId}`}>
        {open && (
          <>
            <Avatar profile={snapshot.me} size={32} />
            <div className="tm-me-text">
              <strong dir="auto">{snapshot.me.name}</strong>
              <bdi dir="ltr" className="mono">
                {meId}
              </bdi>
            </div>
          </>
        )}
        <CopyIconButton text={meId} label="نسخ معرّفي" />
      </div>
    </nav>
  );
}

function ConvItem(props: { conv: TeamConversation; meId: string; open: boolean; active: boolean; onOpen: () => void }) {
  const { conv } = props;
  const last = conv.last;
  const sender = last && (last.senderId === props.meId ? "أنت" : conv.kind === "room" ? conv.members.find((m) => m.publicId === last.senderId)?.name : undefined);
  const label = conv.unread ? `${conv.title}، ${conv.unread} غير مقروءة` : conv.title;
  return (
    <li>
      <button type="button" className={`pr-mini tm-item ${conv.unread ? "unread" : ""}`} aria-current={props.active ? "true" : undefined} aria-label={label} title={conv.title} onClick={props.onOpen}>
        <ConvAvatar conv={conv} meId={props.meId} />
        {props.open && (
          <span className="tm-item-text">
            <span className="tm-item-title" dir="auto">
              {conv.title}
            </span>
            {last && (
              <span className="tm-item-last">
                {sender ? `${sender}: ` : ""}
                <bdi>{last.body.slice(0, 120)}</bdi>
              </span>
            )}
          </span>
        )}
        {conv.unread > 0 && <span className="tm-unread">{badgeText(conv.unread)}</span>}
      </button>
    </li>
  );
}

// ---------------------------------------------------------------- الطلبات

function RequestList(props: { snapshot: TeamSnapshot; team: Team; connected: boolean }) {
  const incoming = incomingRequests(props.snapshot);
  const outgoing = outgoingRequests(props.snapshot);
  if (!incoming.length && !outgoing.length) return <p className="muted">ما فيه طلبات.</p>;
  return (
    <ul className="tm-items">
      {incoming.map((r) => (
        <RequestItem key={r.id} request={r} team={props.team} connected={props.connected} />
      ))}
      {outgoing.map((r) => (
        <li key={r.id} className="tm-req out">
          <div className="tm-req-who">
            <Avatar profile={r.to} size={24} />
            <span className="tm-item-title" dir="auto">
              {r.to.name}
            </span>
            <span className="muted tm-req-state">بانتظار القبول</span>
          </div>
        </li>
      ))}
    </ul>
  );
}

function RequestItem(props: { request: TeamRequest; team: Team; connected: boolean }) {
  const r = props.request;
  const menu = useItemMenu();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const respond = (action: TeamRespondAction) => {
    setBusy(true);
    setError(null);
    props.team.respond(r.id, action).catch((err: Error) => {
      setError(err.message);
      setBusy(false);
    });
  };
  const off = busy || !props.connected;
  return (
    <li className="tm-req">
      <div className="tm-req-who">
        <Avatar profile={r.from} size={24} />
        <span className="tm-item-title" dir="auto">
          {r.from.name}
        </span>
        <KebabButton menu={menu} label={`خيارات طلب ${r.from.name}`} />
        <ItemMenu menu={menu} label="خيارات الطلب" actions={[{ id: "block", label: "حظر", icon: <IconLock size={15} />, danger: true, disabled: off ? "غير متاح الآن" : undefined, onSelect: () => respond("block") }]} />
      </div>
      <bdi dir="ltr" className="mono tm-req-id">
        {r.from.publicId}
      </bdi>
      <div className="tm-req-actions">
        <button type="button" className="btn small primary" disabled={off} onClick={() => respond("accept")}>
          قبول
        </button>
        <button type="button" className="btn small" disabled={off} onClick={() => respond("decline")}>
          رفض
        </button>
      </div>
      {error && (
        <p className="tm-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

// ---------------------------------------------------------------- المحادثة

function Conversation(props: { conv: TeamConversation; me: TeamProfile; team: Team; connected: boolean }) {
  const { conv, me, team } = props;
  const st = team.state;
  const messages = st.messages[conv.id];
  const loaded = !!st.loaded[conv.id];
  const loadError = st.loadError[conv.id];
  const outbox = useMemo(() => st.outbox.filter((o) => o.conversationId === conv.id), [st.outbox, conv.id]);
  const rows = useMemo(() => messageRows(loaded ? (messages ?? []) : [], outbox, me.publicId), [messages, loaded, outbox, me.publicId]);
  const [replyTo, setReplyTo] = useState<TeamMessage | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const scroll = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const prev = useRef<{ first?: string; height: number }>({ height: 0 });
  const [loadingOlder, setLoadingOlder] = useState(false);

  // يثبت على آخر رسالة لو كنت تحت، ويحافظ على مكانك لما تنضاف رسائل أقدم فوق
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el) return;
    const first = rows[0]?.key;
    const older = !!prev.current.first && !!first && first !== prev.current.first && rows.some((r) => r.key === prev.current.first);
    if (older) el.scrollTop += el.scrollHeight - prev.current.height;
    else if (stick.current || rows[rows.length - 1]?.out?.status === "sending") el.scrollTop = el.scrollHeight;
    prev.current = { first, height: el.scrollHeight };
  }, [rows]);
  useEffect(() => setLoadingOlder(false), [messages, loadError]);

  const onScroll = () => {
    const el = scroll.current;
    if (!el) return;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
    setAtBottom(stick.current);
  };
  const jump = (id: string) => {
    const el = document.getElementById(`tm-${id}`);
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.classList.add("flash");
    setTimeout(() => el.classList.remove("flash"), 1200);
  };
  const nameOf = (id: string) => (id === me.publicId ? "أنت" : (conv.members.find((m) => m.publicId === id)?.name ?? "عضو سابق"));
  const find = (id: string) => messages?.find((m) => m.id === id);

  return (
    <section className="tm-chat" aria-label={`محادثة ${conv.title}`}>
      <div className="chat-scroll" ref={scroll} onScroll={onScroll}>
        <div className="tm-col">
          {loaded && st.more[conv.id] && messages?.[0] && (
            <button
              type="button"
              className="btn small tm-older"
              disabled={loadingOlder || !props.connected}
              onClick={() => {
                setLoadingOlder(true);
                team.load(conv.id, messages[0]!.id);
              }}
            >
              رسائل أقدم
            </button>
          )}
          {loadError ? (
            <p className="tm-error tm-load" role="alert">
              {loadError}
              <button type="button" className="link-btn" onClick={() => team.load(conv.id)}>
                إعادة المحاولة
              </button>
            </p>
          ) : !loaded ? (
            <p className="muted tm-load" role="status">
              جارٍ تحميل الرسائل…
            </p>
          ) : (
            !rows.length && <p className="muted tm-load">ما فيه رسائل بعد. ابدأ أنت.</p>
          )}
          <ol className="tm-msgs" aria-live="polite" aria-relevant="additions">
            {rows.map((r) => (
              <MessageItem
                key={r.key}
                row={r}
                conv={conv}
                meId={me.publicId}
                nameOf={nameOf}
                quoted={r.message.replyTo ? (find(r.message.replyTo) ?? null) : undefined}
                onJump={jump}
                onReply={() => setReplyTo(r.message)}
                onRetry={team.retry}
                onDiscard={team.discard}
                connected={props.connected}
              />
            ))}
          </ol>
        </div>
      </div>
      <footer className="composer">
        {!atBottom && (
          <button type="button" className="to-bottom" aria-label="الانتقال لآخر المحادثة" title="لآخر المحادثة" onClick={() => scroll.current?.scrollTo({ top: scroll.current.scrollHeight, behavior: "smooth" })}>
            <IconChevron size={14} />
            أحدث الرسائل
          </button>
        )}
        <TeamComposer
          conv={conv}
          connected={props.connected}
          reply={replyTo}
          replyName={replyTo ? nameOf(replyTo.senderId) : ""}
          onCancelReply={() => setReplyTo(null)}
          onSend={(body) => {
            stick.current = true;
            team.sendMessage(conv.id, body, replyTo?.id);
            setReplyTo(null);
          }}
        />
      </footer>
    </section>
  );
}

function MessageItem(props: { row: MessageRow; conv: TeamConversation; meId: string; nameOf: (id: string) => string; /** null = المردود عليها مو محمّلة */ quoted?: TeamMessage | null; onJump: (id: string) => void; onReply: () => void; onRetry: (o: Outgoing) => void; onDiscard: (clientId: string) => void; connected: boolean }) {
  const { row, conv, meId } = props;
  const m = row.message;
  const mine = m.senderId === meId;
  const profile = conv.members.find((x) => x.publicId === m.senderId);
  const q = props.quoted;
  return (
    <>
      {row.newDay && (
        <li className="day-sep" role="separator">
          {dayLabel(m.createdAt)}
        </li>
      )}
      <li id={`tm-${m.id}`} className={`tm-msg ${mine ? "mine" : ""} ${row.first ? "first" : ""} ${m.status}`}>
        {!mine && <span className="tm-msg-avatar">{row.first && <Avatar profile={profile} />}</span>}
        <div className="tm-msg-body">
          {row.first && (
            <div className="tm-who">
              {!mine && <strong dir="auto">{props.nameOf(m.senderId)}</strong>}
              <time dateTime={new Date(m.createdAt).toISOString()}>{timeLabel(m.createdAt)}</time>
            </div>
          )}
          <div className="tm-line">
            <div className="tm-bubble" title={new Date(m.createdAt).toLocaleString("ar")}>
              {q !== undefined && (
                <button type="button" className="tm-quote" disabled={!q} onClick={() => q && props.onJump(q.id)}>
                  <strong>{q ? props.nameOf(q.senderId) : "رسالة أقدم"}</strong>
                  {q && <span dir="auto">{q.body.slice(0, 160)}</span>}
                </button>
              )}
              <MessageText body={m.body} members={conv.members} meId={meId} />
            </div>
            {!row.out && (
              <button type="button" className="icon-btn small tm-reply" aria-label="رد" title="رد" onClick={props.onReply}>
                <IconReply size={14} />
              </button>
            )}
          </div>
          {row.out?.status === "sending" && (
            <span className="tm-status muted" role="status">
              جارٍ الإرسال…
            </span>
          )}
          {row.out?.status === "failed" && (
            <div className="tm-status tm-failed" role="alert">
              <IconWarn size={13} />
              <span>{row.out.error ?? "ما انرسلت."}</span>
              <button type="button" className="link-btn" disabled={!props.connected} onClick={() => props.onRetry(row.out!)}>
                <IconRetry size={12} /> إعادة المحاولة
              </button>
              <button type="button" className="link-btn" onClick={() => props.onDiscard(row.out!.clientId)}>
                <IconTrash size={12} /> حذف
              </button>
            </div>
          )}
        </div>
      </li>
    </>
  );
}

/** نص عادي فقط: React يهرّب كل شي، والمميّز هو الروابط والملفات والمنشن */
function MessageText(props: { body: string; members: TeamProfile[]; meId: string }) {
  const tokens = useMemo(() => tokenize(props.body, props.members, props.meId), [props.body, props.members, props.meId]);
  return (
    <div className="tm-text">
      {tokens.map((t, i) =>
        t.t === "text" ? (
          t.v
        ) : t.t === "mention" ? (
          <span key={i} className={`tm-mention ${t.me ? "me" : ""}`}>
            {t.v}
          </span>
        ) : t.t === "file" ? (
          <FileChip key={i} path={t.v} />
        ) : (
          <a key={i} className="tm-link" href={t.href} target="_blank" rel="noopener noreferrer nofollow" title={t.href}>
            <bdi dir="ltr">
              <b>{t.host}</b>
              {t.rest.length > 48 ? `${t.rest.slice(0, 47)}…` : t.rest}
            </bdi>
          </a>
        ),
      )}
    </div>
  );
}

function FileChip({ path }: { path: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className={`tm-file ${done ? "done" : ""}`}
      title={done ? "تم النسخ" : "نسخ المسار"}
      onClick={() => {
        void navigator.clipboard
          .writeText(path)
          .then(() => {
            setDone(true);
            setTimeout(() => setDone(false), 1500);
          })
          .catch(() => {});
      }}
    >
      {done ? <IconCheck size={12} /> : <IconFile size={12} />}
      <bdi dir="ltr">{path}</bdi>
    </button>
  );
}

// ---------------------------------------------------------------- مربع الكتابة

function TeamComposer(props: { conv: TeamConversation; connected: boolean; reply: TeamMessage | null; replyName: string; onCancelReply: () => void; onSend: (body: string) => void }) {
  const { conv } = props;
  const [text, setText] = useState(() => drafts.get(conv.id) ?? "");
  const [notice, setNotice] = useState<string | null>(null);
  /** نص يشبه سراً ينتظر التأكيد */
  const [secret, setSecret] = useState<{ body: string; label: string } | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (text) drafts.set(conv.id, text);
    else drafts.delete(conv.id);
  }, [text, conv.id]);
  useEffect(() => {
    if (props.reply) input.current?.focus();
  }, [props.reply]);

  const send = (body: string) => {
    props.onSend(body);
    setText("");
    setNotice(null);
    setSecret(null);
    requestAnimationFrame(() => input.current?.focus());
  };
  const submit = () => {
    if (!props.connected) return setNotice(OFFLINE_MESSAGE);
    if (!text.trim()) return;
    const c = checkTeamBody(text);
    if (!c.ok) return setNotice(c.error);
    const label = secretIn(c.body);
    if (label) return setSecret({ body: c.body, label });
    send(c.body);
  };
  const len = [...text].length;

  return (
    <div className="composer-box tm-composer">
      {props.reply && (
        <div className="tm-replying">
          <IconReply size={14} />
          <span className="tm-replying-text">
            <strong>رد على {props.replyName}</strong>
            <span dir="auto">{props.reply.body.slice(0, 160)}</span>
          </span>
          <button type="button" className="icon-btn small" aria-label="إلغاء الرد" title="إلغاء الرد" onClick={props.onCancelReply}>
            <IconClose size={13} />
          </button>
        </div>
      )}
      <div className="tm-composer-row">
        <textarea
          ref={input}
          rows={1}
          aria-label={`رسالة إلى ${conv.title}`}
          placeholder={`اكتب إلى ${conv.title}…`}
          value={text}
          dir={text.trim() ? "auto" : "rtl"}
          onChange={(e) => {
            setText(e.target.value);
            setNotice(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape" && props.reply) return props.onCancelReply();
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            submit();
          }}
        />
        <button type="button" className="round-btn send" aria-label="إرسال" title={props.connected ? "إرسال (Enter)" : OFFLINE_MESSAGE} disabled={!text.trim() || !props.connected || len > TEAM_BODY_MAX} onClick={submit}>
          <IconSend size={18} />
        </button>
      </div>
      {(notice || len > TEAM_BODY_MAX - 200) && (
        <div className="composer-notice" role={notice ? "alert" : "status"}>
          {notice ?? `${num(len)} / ${num(TEAM_BODY_MAX)}`}
        </div>
      )}
      {/* خارج المربع: container-type فيه يحبس position: fixed */}
      {secret && createPortal(
        <Modal title="الرسالة فيها شي يشبه السر" onClose={() => setSecret(null)} className="tm-dialog">
          <div className="modal-body">
            <p className="tm-warn">
              <IconWarn size={18} />
              <span>
                لقينا في النص: <strong>{secret.label}</strong>. لو أرسلته بيشوفه كل من في «<bdi>{conv.title}</bdi>». الأفضل ترسله بطريقة آمنة، ولو انرسل بالغلط غيّره.
              </span>
            </p>
          </div>
          <footer className="modal-foot">
            <button type="button" className="btn" onClick={() => setSecret(null)}>
              رجوع للتعديل
            </button>
            <button type="button" className="btn danger-solid" disabled={!props.connected} onClick={() => send(secret.body)}>
              إرسال على أي حال
            </button>
          </footer>
        </Modal>,
        document.body,
      )}
    </div>
  );
}

// ---------------------------------------------------------------- إضافة بالمعرّف، وغرفة جديدة

const maskId = (chars: string) => (chars.length > 4 ? `${chars.slice(0, 4)}-${chars.slice(4)}` : chars);

function AddDialog(props: { me: TeamProfile; team: Team; onClose: () => void }) {
  const [chars, setChars] = useState("");
  const [dropped, setDropped] = useState(false);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const caret = useRef<number | null>(null);
  // القناع يعيد كتابة القيمة؛ نرجّع المؤشر لمكانه
  useLayoutEffect(() => {
    if (caret.current !== null) input.current?.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  });
  const publicId = `${TEAM_ID_PREFIX}${maskId(chars)}`;
  const complete = chars.length === TEAM_ID_LENGTH;
  const self = complete && publicId === props.me.publicId;
  const problem = error ?? (self ? "هذا معرّفك أنت." : dropped ? "المعرّفات ما فيها 0 ولا 1 ولا I ولا L ولا O ولا U ولا رموز." : touched && chars && !complete ? `المعرّف ${TEAM_ID_LENGTH} خانات بعد OS-.` : null);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!complete || self || busy) return;
    setBusy(true);
    setError(null);
    props.team
      .request(publicId)
      .then((ev) => {
        setSent(ev.type === "team-request" ? ev.request.to.name : "");
        setChars("");
        setTouched(false);
      })
      .catch((err: Error) => setError(err.message))
      .finally(() => setBusy(false));
  };

  return (
    <Modal title="إضافة بالمعرّف" onClose={props.onClose} className="tm-dialog">
      <form onSubmit={submit} noValidate>
        <div className="modal-body">
          <div className="field">
            <label className="field-label" htmlFor="tm-id">
              معرّف الشخص
            </label>
            <div className={`input-wrap tm-id ${problem ? "bad" : ""}`} dir="ltr">
              <span className="mono" aria-hidden="true">
                {TEAM_ID_PREFIX}
              </span>
              <input
                ref={input}
                id="tm-id"
                className="mono"
                value={maskId(chars)}
                placeholder="XXXX-XXXX"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                disabled={busy}
                aria-invalid={!!problem}
                aria-describedby="tm-id-msg"
                onBlur={() => setTouched(true)}
                onChange={(e) => {
                  const raw = e.target.value;
                  const before = teamIdChars(raw.slice(0, e.target.selectionStart ?? raw.length)).length;
                  caret.current = before > 4 ? before + 1 : before;
                  const next = teamIdChars(raw);
                  // ملصوق مع OS- عادي؛ غيره حرف ما يُستخدم في المعرّفات
                  setDropped(raw.toUpperCase().replace(/^\W*OS[\s-]*/, "").replace(/[\s-]/g, "").slice(0, TEAM_ID_LENGTH) !== next);
                  setChars(next);
                  setError(null);
                  setSent(null);
                }}
              />
              {complete && !problem && (
                <span className="tm-id-ok" aria-hidden="true">
                  <IconCheck size={15} />
                </span>
              )}
            </div>
            <p id="tm-id-msg" className={problem ? "tm-error" : "muted tm-hint"} role={problem ? "alert" : "status"}>
              {problem ?? (sent !== null ? `انرسل الطلب إلى ${sent}. تظهر المحادثة بعد ما يُقبل.` : "اطلب المعرّف من صاحبه. البحث بالمعرّف الكامل فقط.")}
            </p>
          </div>
          <div className="tm-mine">
            <span className="muted">معرّفك:</span>
            <bdi dir="ltr" className="mono">
              {props.me.publicId}
            </bdi>
            <CopyIconButton text={props.me.publicId} label="نسخ معرّفي" />
          </div>
        </div>
        <footer className="modal-foot">
          <button type="button" className="btn" onClick={props.onClose}>
            إغلاق
          </button>
          <button type="submit" className="btn primary" disabled={!complete || self || busy}>
            {busy ? "جارٍ الإرسال…" : "إرسال الطلب"}
          </button>
        </footer>
      </form>
    </Modal>
  );
}

function RoomDialog(props: { contacts: TeamProfile[]; team: Team; onClose: () => void; onCreated: (id: string) => void }) {
  const [title, setTitle] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = !!title.trim() && picked.length > 0 && !busy;
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    props.team
      .createRoom(title.trim(), picked)
      .then((ev) => ev.type === "team-conversation" && props.onCreated(ev.conversation.id))
      .catch((err: Error) => {
        setError(err.message);
        setBusy(false);
      });
  };
  return (
    <Modal title="غرفة جديدة" onClose={props.onClose} className="tm-dialog">
      <form onSubmit={submit}>
        <div className="modal-body">
          <label className="field">
            <span className="field-label">اسم الغرفة</span>
            <input className="input" value={title} maxLength={TEAM_TITLE_MAX} dir="auto" onChange={(e) => setTitle(e.target.value)} />
          </label>
          <fieldset className="field">
            <legend className="field-label">الأعضاء</legend>
            {!props.contacts.length && <p className="muted tm-hint">أضف أحداً بمعرّفه أولاً.</p>}
            {props.contacts.map((c) => (
              <label key={c.publicId} className="tm-pick">
                <input type="checkbox" checked={picked.includes(c.publicId)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, c.publicId] : p.filter((x) => x !== c.publicId)))} />
                <Avatar profile={c} size={24} />
                <span dir="auto">{c.name}</span>
              </label>
            ))}
          </fieldset>
          {error && (
            <p className="tm-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <footer className="modal-foot">
          <button type="button" className="btn" onClick={props.onClose}>
            إلغاء
          </button>
          <button type="submit" className="btn primary" disabled={!ready}>
            إنشاء
          </button>
        </footer>
      </form>
    </Modal>
  );
}
