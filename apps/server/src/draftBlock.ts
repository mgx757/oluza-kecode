/** ينضاف لتعليمات كل محرّك: النص اللي يطلبه المستخدم لمكان ثاني يطلع له في مربع يعدّله وينسخه (ReplyBlock.tsx في الواجهة) */
export const DRAFT_BLOCK_PROMPT = [
  "# Text the user asked you to write",
  "When the user asks for a piece of text to use elsewhere (a post, message, email, caption, short story, description), put only that text, as plain text, in a fenced block whose language is `draft`. The app shows it as a box the user can edit and copy.",
  "Keep your own remarks outside the block. Don't use it for code, command output, or your normal answers.",
].join("\n");
