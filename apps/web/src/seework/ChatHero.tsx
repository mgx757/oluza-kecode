import { ENGINES } from "@seework/shared";
import { composerText as tx } from "../composerLocale";
import { EngineIcon } from "../icons";

/** المحادثة الفاضية: السؤال في النص، والوكلاء يدورون حوله في حلقة */
export function ChatHero() {
  return (
    <div className="session-empty chat-hero">
      <div className="hero-ring" aria-hidden="true">
        {ENGINES.map((e, i) => (
          <span key={e.id} className="hero-seat" style={{ "--at": `${(360 / ENGINES.length) * i}deg` } as React.CSSProperties}>
            <span className="hero-agent"><EngineIcon engine={e.id} size={22} /></span>
          </span>
        ))}
      </div>
      <strong>{tx("ما الذي تود إنجازه اليوم؟", "What would you like to get done today?")}</strong>
      <span>{tx("اكتب فكرتك، ولنبدأ العمل عليها معًا.", "Write your idea, and let's start working on it together.")}</span>
      <em className="hero-line">{tx("تنقّل بين الوكلاء، أو اجمعهم في مشروع، أو أنشئ مهام متعددة ومجدولة", "Move between agents, bring them together in one project, or create many scheduled tasks")}</em>
    </div>
  );
}
