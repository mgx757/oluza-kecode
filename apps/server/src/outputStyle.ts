import type { Preferences } from "@seework/shared";

/** أسلوب ردود الوكيل (إعداد عام)، ينضاف لتعليمات أي محرّك وقت تشغيله. الوكيل الفرعي ما ياخذه: رده يقراه وكيل مو المستخدم */
const PRESETS = {
  concise: "Keep replies short. Lead with the result. Skip preambles, step-by-step narration and closing summaries. Still report failures, risks, anything you skipped, and any question the user must answer.",
  explain: "Teach as you work. Say why you chose an approach over the alternatives, explain the concepts the user needs in plain words, and use a short example when it helps.",
};

export function outputStylePrompt(p: Pick<Preferences, "outputStyle" | "outputStyleText">): string {
  const custom = p.outputStyleText.trim();
  const text = p.outputStyle === "custom" ? custom : p.outputStyle === "default" ? "" : PRESETS[p.outputStyle];
  if (!text) return "";
  return `# Reply style\nThe user chose this style for your replies. It affects only how you write to them, not the code, the tests or the checks you run.\n\n${text}`;
}
