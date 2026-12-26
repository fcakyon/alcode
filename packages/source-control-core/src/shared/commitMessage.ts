function trimCommitBody(body: string): string | undefined {
  const normalized = body.replace(/^(?:[ \t]*\n)+/, "").trimEnd();
  return normalized.trim().length > 0 ? normalized : undefined;
}

export function normalizeCommitMessageBody(body: string | null | undefined): string | undefined {
  if (body == null) return undefined;
  return trimCommitBody(body.replace(/\r\n?/g, "\n"));
}

export function splitCommitMessage(message: string | null | undefined): {
  readonly messageHeadline: string;
  readonly messageBody?: string;
} {
  if (message == null) return { messageHeadline: "" };
  const normalized = message.replace(/\r\n?/g, "\n");
  const newline = normalized.indexOf("\n");
  if (newline === -1) return { messageHeadline: normalized.trimEnd() };
  const messageHeadline = normalized.slice(0, newline).trimEnd();
  const messageBody = trimCommitBody(normalized.slice(newline + 1));
  return messageBody === undefined ? { messageHeadline } : { messageHeadline, messageBody };
}
