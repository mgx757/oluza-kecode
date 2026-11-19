import { useEffect, useRef, useState } from "react";
import { Modal } from "../Modal";
import type { Route } from "../nav";
import type { ShellProps } from "./AppShell";
import { useDismiss } from "./dismiss";
import { VxIcon } from "./shellIcons";

/** اسم الحساب ووصفه من حالة Claude (لا يوجد اسم أو بريد في الحالة؛ نعرض طريقة الدخول) */
export function accountOf(auth: ShellProps["claudeAuth"]): { name: string; sub: string; signedIn: boolean } {
  const info = auth?.info;
  if (!info || (info.mode === "apiKey" && !info.keySaved)) return { name: "غير مسجّل", sub: "Claude", signedIn: false };
  if (info.mode === "apiKey") return { name: "Claude", sub: `مفتاح API ••••${info.keyHint ?? ""}`, signedIn: true };
  return { name: "Claude", sub: "تسجيل دخول Claude Code", signedIn: true };
}

/** حساب Claude في أسفل الشريط الجانبي: صورة رمزية، والقائمة فيها الاسم/الوصف والحساب والإعدادات وتسجيل الخروج */
export function AccountButton(props: { auth: ShellProps["claudeAuth"]; connected: boolean; send: ShellProps["send"]; onNavigate: (r: Route) => void }) {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const acc = accountOf(props.auth);
  const apiKey = props.auth?.info.mode === "apiKey";
  // تسجيل الخروج الموجود في التطبيق = حذف مفتاح API المحفوظ؛ دخول Claude Code يُدار من الطرفية (claude /logout)
  const canLogout = props.connected && apiKey && !!props.auth?.info.keySaved;
  const close = (back: boolean) => {
    setOpen(false);
    if (back) btn.current?.focus();
  };
  useDismiss(open, close, [btn, menu]);
  useEffect(() => {
    if (open) menu.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
  }, [open]);
  const onMenuKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const els = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? [])];
    const i = els.indexOf(document.activeElement as HTMLElement);
    els[(i + (e.key === "ArrowDown" ? 1 : -1) + els.length) % els.length]?.focus();
  };
  const go = (r: Route) => {
    close(false);
    props.onNavigate(r);
  };
  const label = `الحساب: ${acc.name}، ${acc.sub}`;
  return (
    <div className="vx-account">
      <button ref={btn} type="button" className={`vx-side-button vx-account-button${open ? "" : " vx-tip"}`} data-tip={acc.name} aria-haspopup="menu" aria-expanded={open} aria-label={label} onClick={() => setOpen((v) => !v)}>
        <span className="vx-avatar" aria-hidden="true">
          {acc.signedIn ? acc.name.charAt(0) : <VxIcon name="user" />}
        </span>
      </button>
      {open && (
        <div ref={menu} className="vx-popover vx-user-menu vx-account-menu" role="menu" aria-label="الحساب" onKeyDown={onMenuKey}>
          <div className="vx-account-head">
            <span className="vx-avatar" aria-hidden="true">
              {acc.signedIn ? acc.name.charAt(0) : <VxIcon name="user" />}
            </span>
            <span className="vx-user-text">
              <strong>{acc.name}</strong>
              <small dir="auto">{acc.sub}</small>
            </span>
          </div>
          <div className="vx-menu-sep" role="separator" />
          <button type="button" role="menuitem" onClick={() => go({ page: "settings" })}>
            <VxIcon name="user" />
            الحساب
          </button>
          <button type="button" role="menuitem" onClick={() => go({ page: "settings" })}>
            <VxIcon name="settings" />
            الإعدادات
          </button>
          <div className="vx-menu-sep" role="separator" />
          <button
            type="button"
            role="menuitem"
            className="vx-danger"
            disabled={!canLogout}
            title={apiKey ? undefined : "تسجيل دخول Claude Code يُدار من الطرفية: claude /logout"}
            onClick={() => {
              close(false);
              setConfirm(true);
            }}
          >
            <VxIcon name="logout" />
            تسجيل الخروج من Claude
          </button>
        </div>
      )}
      {confirm && (
        <Modal title="تسجيل الخروج من Claude" onClose={() => setConfirm(false)}>
          <div className="modal-body">
            <p>سيُحذف مفتاح API المحفوظ من مخزن كلمات المرور، ولن تبدأ جلسات Claude جديدة حتى تضيف مفتاحاً.</p>
          </div>
          <div className="modal-foot">
            <button type="button" className="btn small" onClick={() => setConfirm(false)}>
              إلغاء
            </button>
            <button
              type="button"
              className="btn small danger"
              onClick={() => {
                props.send({ type: "delete-claude-key" });
                setConfirm(false);
              }}
            >
              تسجيل الخروج
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
