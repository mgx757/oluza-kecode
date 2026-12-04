// Use the same command alphabet as the existing slash-command parser. Keep
// paths, markup and control characters out of the command menu protocol.
export function commandName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.replace(/^\//, "");
  return /^[A-Za-z0-9_:.-]{1,128}$/.test(name) && !name.startsWith("__") ? name : undefined;
}

export function commandText(value: unknown, limit = 300): string {
  if (typeof value !== "string") return "";
  // Bidirectional controls could make a skill look like a different command.
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ").trim().slice(0, limit);
}
