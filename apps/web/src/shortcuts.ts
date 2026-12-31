import { useSyncExternalStore } from "react";
import { composerText as tx } from "./composerLocale";
import { lsGet, lsSet } from "./sessionUi";

export type ShortcutId = "search" | "approve" | "reject" | "send" | "newLine" | "terminal" | "copy" | "paste";

/** المفتاح بمكانه في الكيبورد (KeyK) مو بحرفه، فيشتغل والكيبورد عربي */
export const DEFAULT_SHORTCUTS: Record<ShortcutId, string> = {
  search: "Ctrl+KeyK",
  approve: "KeyY",
  reject: "KeyN",
  send: "Enter",
  newLine: "Shift+Enter",
  terminal: "Ctrl+Backquote",
  copy: "Ctrl+Shift+KeyC",
  paste: "Ctrl+Shift+KeyV",
};
export const SHORTCUT_IDS = Object.keys(DEFAULT_SHORTCUTS) as ShortcutId[];

export const shortcutName = (id: ShortcutId): string =>
  ({
    search: tx("بحث سريع في المشاريع والمحادثات", "Quick search projects and chats"),
    approve: tx("موافقة على الطلب المعروض", "Approve the shown request"),
    reject: tx("رفض الطلب المعروض", "Reject the shown request"),
    send: tx("إرسال الرسالة", "Send message"),
    newLine: tx("سطر جديد في الرسالة", "New line in message"),
    terminal: tx("فتح الطرفية أو إخفاؤها", "Show or hide the terminal"),
    copy: tx("نسخ من الطرفية", "Copy from terminal"),
    paste: tx("لصق في الطرفية", "Paste into terminal"),
  })[id];

export interface KeyPress {
  code: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
}

/** الضغطة كنص (Ctrl+Shift+KeyC)، أو null لو مفتاح تحكم لحاله أو زر ويندوز */
export function comboOf(e: KeyPress): string | null {
  if (!e.code || e.metaKey || /^(Control|Shift|Alt|Meta)(Left|Right)$/.test(e.code)) return null;
  const code = e.code === "NumpadEnter" ? "Enter" : e.code;
  return `${e.ctrlKey ? "Ctrl+" : ""}${e.altKey ? "Alt+" : ""}${e.shiftKey ? "Shift+" : ""}${code}`;
}

/** محجوزة: حركة المتصفح والنوافذ والنسخ العادي، وCtrl+C يوقف أمر الطرفية */
const RESERVED = new Set(["Escape", "Tab", "Shift+Tab", "Ctrl+Tab", "Ctrl+KeyC", "Ctrl+KeyV", "Ctrl+KeyX", "Ctrl+KeyA", "Ctrl+KeyZ", "Ctrl+KeyY", "Alt+F4"]);

/** سبب رفض الاختصار الجديد، أو null لو يصلح */
export function shortcutProblem(id: ShortcutId, combo: string, now: Record<ShortcutId, string> = shortcuts()): string | null {
  const parts = combo.split("+");
  const key = parts.pop()!;
  const mod = parts.includes("Ctrl") || parts.includes("Alt");
  const fn = /^F\d{1,2}$/.test(key);
  // Ctrl+Alt هو AltGr: يكتب حروف في كيبوردات ثانية
  if (RESERVED.has(combo) || (parts.includes("Ctrl") && parts.includes("Alt"))) return tx("هذا الاختصار محجوز. اختر غيره", "That shortcut is reserved. Pick another");
  if (id === "approve" || id === "reject") {
    // Enter وSpace يضغطون الزر اللي عليه التركيز، فممكن توافق بالغلط
    if (!fn && !/^(Key[A-Z]|Digit\d)$/.test(key)) return tx("اختر حرفاً أو رقماً", "Pick a letter or a number");
  } else if (id === "send" || id === "newLine") {
    if (key !== "Enter" && !mod && !fn) return tx("استخدم Enter، أو أضف Ctrl أو Alt", "Use Enter, or add Ctrl or Alt");
  } else if (!fn && (!mod || key === "Enter")) return tx("أضف Ctrl أو Alt مع المفتاح", "Add Ctrl or Alt to the key");
  const other = SHORTCUT_IDS.find((o) => o !== id && now[o] === combo);
  return other ? tx(`مستخدم في «${shortcutName(other)}»`, `Already used for “${shortcutName(other)}”`) : null;
}

const KEY = "seework.shortcuts";
let cache: { raw: string | null; value: Record<ShortcutId, string> } | null = null;

/** الاختصارات الحالية؛ المحفوظ الخربان أو المتكرر يرجع للأصلي */
export function shortcuts(): Record<ShortcutId, string> {
  const raw = lsGet(KEY);
  if (cache?.raw === raw) return cache.value;
  let saved: Record<string, unknown> = {};
  try {
    const v = JSON.parse(raw ?? "{}") as unknown;
    if (v && typeof v === "object") saved = v as Record<string, unknown>;
  } catch {
    // نكمل بالأصلية
  }
  let value = { ...DEFAULT_SHORTCUTS };
  for (const id of SHORTCUT_IDS) if (typeof saved[id] === "string") value[id] = saved[id];
  if (SHORTCUT_IDS.some((id) => shortcutProblem(id, value[id], value))) value = { ...DEFAULT_SHORTCUTS };
  cache = { raw, value };
  return value;
}

const listeners = new Set<() => void>();
const store = (value: Partial<Record<ShortcutId, string>>) => {
  lsSet(KEY, JSON.stringify(value));
  for (const l of listeners) l();
};
export const saveShortcut = (id: ShortcutId, combo: string) => store({ ...shortcuts(), [id]: combo });
export const resetShortcuts = () => store({});
export const useShortcuts = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    shortcuts,
    shortcuts,
  );

/** وقت اختيار اختصار جديد ما يشتغل أي اختصار */
let capturing = false;
export const captureShortcuts = (on: boolean) => void (capturing = on);

export const isShortcut = (e: KeyPress, id: ShortcutId): boolean => !capturing && comboOf(e) === shortcuts()[id];
/** البحث يقبل ⌘ مكان Ctrl */
export const isSearchKey = (e: KeyPress): boolean => isShortcut(e.metaKey ? { ...e, metaKey: false, ctrlKey: true } : e, "search");

const KEY_NAMES: Record<string, string> = { Backquote: "`", Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Semicolon: ";", Quote: "'", Backslash: "\\", Comma: ",", Period: ".", Slash: "/" };
export const comboLabel = (combo: string): string =>
  combo.split("+").map((p) => KEY_NAMES[p] ?? p.replace(/^(Key|Digit|Arrow)(?=.)/, "")).join("+");
export const shortcutLabel = (id: ShortcutId): string => comboLabel(shortcuts()[id]);
/** لخاصية aria-keyshortcuts */
export const ariaShortcut = (id: ShortcutId): string => shortcutLabel(id).replace("Ctrl+", "Control+");
