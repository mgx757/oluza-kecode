import type { SkillEngine, SkillEntry } from "@seework/shared";
import { EngineLogo } from "./engineLogos";
import { num } from "./sessionUi";
import { matchSrc, skillPlugins, type SkillSrc } from "./skillsModel";

/** أيقونة كل مصدر (نفس الأيقونة في البطاقة واللوحة) */
export const SOURCE_ICON: Record<string, string> = { all: "✦", user: "👤", project: "📁", plugin: "🧩", account: "☁", enterprise: "🏢" };

/**
 * شريط المصادر (240px): «الكل»، ثم شخصي، والمشروع (كل مشروع مسجّل تحته)، والإضافات (كل إضافة تحتها)، والحساب، والمؤسسة؛
 * ثم «المحرّك» Claude / Codex. المصدر والمحرّك يتجمّعون كمرشّحات.
 */
export function SkillsRail(props: {
  skills: SkillEntry[];
  projects: { key: string; name: string }[];
  src: SkillSrc;
  engine: SkillEngine | "all";
  onSrc: (s: SkillSrc) => void;
  onEngine: (e: SkillEngine | "all") => void;
}) {
  const count = (src: SkillSrc) => props.skills.filter((s) => matchSrc(s, src)).length;
  const plugins = skillPlugins(props.skills);
  const item = (src: SkillSrc, label: React.ReactNode, icon: React.ReactNode, nested = false, title?: string) => (
    <li key={src}>
      <button type="button" className={`sk-rail-item ${nested ? "nested" : ""}`} aria-current={props.src === src ? "true" : undefined} title={title} onClick={() => props.onSrc(src)}>
        <span className="sk-rail-ico" aria-hidden="true">
          {icon}
        </span>
        <span className="sk-rail-name">{label}</span>
        <span className="tk-count">{num(count(src))}</span>
      </button>
    </li>
  );
  const engineCount = (e: SkillEngine) => props.skills.filter((s) => s.engine === e).length;
  return (
    <nav className="sk-rail" aria-label="مصادر المهارات">
      <ul className="sk-rail-list" role="list">
        {item("all", "الكل", SOURCE_ICON.all)}
      </ul>
      <section className="sk-rail-sec" aria-labelledby="sk-src-h">
        <h3 id="sk-src-h" className="sk-rail-title">
          المصادر
        </h3>
        <ul className="sk-rail-list" role="list">
          {item("user", "شخصي", SOURCE_ICON.user)}
          {item("account", "الحساب", SOURCE_ICON.account)}
          {item("enterprise", "المؤسسة", SOURCE_ICON.enterprise)}
        </ul>
      </section>
      <section className="sk-rail-sec" aria-labelledby="sk-eng-h">
        <h3 id="sk-eng-h" className="sk-rail-title">
          المحرّك
        </h3>
        <ul className="sk-rail-list" role="list">
          {(["claude-code", "codex"] as const).map((e) => (
            <li key={e}>
              <button type="button" className="sk-rail-item" aria-pressed={props.engine === e} onClick={() => props.onEngine(props.engine === e ? "all" : e)}>
                <span className="sk-rail-ico" aria-hidden="true">
                  <EngineLogo engine={e} size={14} />
                </span>
                <span className="sk-rail-name">{e === "codex" ? "Codex" : "Claude"}</span>
                <span className="tk-count">{num(engineCount(e))}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
      <section className="sk-rail-sec" aria-labelledby="sk-proj-h">
        <h3 id="sk-proj-h" className="sk-rail-title">
          المشروع
        </h3>
        <ul className="sk-rail-list" role="list">
          {item("project", "كل المشاريع", SOURCE_ICON.project)}
          {props.projects.map((p) => item(`project:${p.key}`, <bdi dir="ltr">{p.name}</bdi>, <span className="sk-rail-dot" />, true, p.name))}
        </ul>
      </section>
      <section className="sk-rail-sec" aria-labelledby="sk-plug-h">
        <h3 id="sk-plug-h" className="sk-rail-title">
          الإضافات
        </h3>
        <ul className="sk-rail-list" role="list">
          {item("plugin", "كل الإضافات", SOURCE_ICON.plugin)}
          {plugins.map((name) => item(`plugin:${name}`, <bdi dir="ltr">{name}</bdi>, <span className="sk-rail-dot" />, true, name))}
        </ul>
      </section>
    </nav>
  );
}
