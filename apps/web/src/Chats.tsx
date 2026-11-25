import type { ReactNode } from "react";
import type { Engine } from "@seework/shared";
import { Typewriter } from "./Typewriter";
import { EngineLogo } from "./engineLogos";
import { IconFolder } from "./icons";
import { folderName, projectKey } from "./sidebarModel";
import "./chats.css";

/** اقتراحات البداية: عنوان قصير، وصف، والنص اللي يُرسل */
export const PROJECT_SUGGESTIONS = [
  { title: "اشرح المشروع", hint: "بنية الملفات والأجزاء الرئيسية", prompt: "اشرح لي بنية هذا المشروع وأهم أجزائه باختصار." },
  { title: "ابحث عن أخطاء", hint: "مشاكل محتملة في الكود", prompt: "راجع الكود وابحث عن أخطاء أو مشاكل محتملة، ورتّبها حسب الأهمية." },
  { title: "اكتب اختبارات", hint: "للأجزاء الأهم", prompt: "اقترح اختبارات للأجزاء الأهم في المشروع واكتبها." },
  { title: "حسّن الأداء", hint: "نقاط البطء الواضحة", prompt: "حلّل المشروع واقترح تحسينات أداء مع شرح كل واحد." },
];
/** عبارات الدردشة الفاضية (بدل بطاقات الاقتراح): تتبدّل بالآلة الكاتبة */
export const CHAT_PHRASES = ["خطّط لمشروع جديد، من الفكرة للخطوات.", "اشرح لي مفهوماً برمجياً بأمثلة بسيطة.", "اكتب لي سكربت لمهمة صغيرة.", "راجع فكرتي وقل لي نقاط القوة والضعف."] as const;

/** تحية حسب الوقت */
function greeting(name?: string): string {
  const h = new Date().getHours();
  const base = h >= 4 && h < 12 ? "صباح الخير" : "مساء الخير";
  return name?.trim() ? `${base}، ${name.trim()}` : base;
}

/**
 * محادثة جديدة: تحية باسم المستخدم، 4 اقتراحات، واختيار المشروع (بدون مشروع = دردشة منفصلة).
 * الاقتراح يُرسل (أو يُدرج) عبر onSuggest، وتغيير المشروع عبر onDir.
 */
export function ChatEmpty(props: {
  name?: string;
  engine?: Engine;
  /** المجلد المختار الآن */
  dir: string | null;
  /** مجلد الدردشات المنفصلة (خيار «بدون مشروع») */
  chatsDir: string | null;
  projects: { dir: string; label: string }[];
  onDir: (dir: string) => void;
  onSuggest: (prompt: string) => void;
  /** سبب تعطيل الاقتراحات (منقطع، بلا اتصال…) */
  disabled?: string | null;
  children?: ReactNode;
}) {
  const isChat = !props.dir || (!!props.chatsDir && projectKey(props.dir) === projectKey(props.chatsDir));
  const known = props.dir && !isChat && !props.projects.some((p) => projectKey(p.dir) === projectKey(props.dir!));
  const options = [...(props.chatsDir ? [{ dir: props.chatsDir, label: "بدون مشروع (دردشة)" }] : []), ...(known ? [{ dir: props.dir!, label: folderName(props.dir!) }] : []), ...props.projects];
  const value = props.dir ?? props.chatsDir ?? "";
  return (
    <div className="ch-empty">
      <span className="ch-empty-logo" aria-hidden="true">
        <EngineLogo engine={props.engine ?? "claude-code"} size={28} />
      </span>
      <h2 className="ch-empty-hi" dir="auto">
        {greeting(props.name)}
      </h2>
      {isChat ? <Typewriter className="muted" phrases={CHAT_PHRASES} /> : <p className="muted">جاهز للعمل على مشروعك. اكتب طلبك أو جرّب أحد الاقتراحات.</p>}
      {options.length > 0 && (
        <label className="ch-empty-project">
          <IconFolder size={14} />
          <span className="sr-only">المشروع</span>
          <select value={value} onChange={(e) => props.onDir(e.target.value)} aria-label="المشروع">
            {options.map((o) => (
              <option key={o.dir} value={o.dir}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {!isChat && (
      <div className="suggest ch-suggest" role="group" aria-label="اقتراحات للبدء">
        {PROJECT_SUGGESTIONS.map((s) => (
          <button key={s.title} type="button" className="suggest-chip" disabled={!!props.disabled} title={props.disabled ?? undefined} onClick={() => props.onSuggest(s.prompt)}>
            <strong>{s.title}</strong>
            <span>{s.hint}</span>
          </button>
        ))}
      </div>
      )}
      {props.children}
    </div>
  );
}
