import type { AlCoreEvent } from "./protocol.ts";

export type ChatEvent = Extract<AlCoreEvent, { readonly event: "text" | "item" | "tool" | "done" }>;

interface ChatLog {
  seq: number;
  size: number;
  /** The newest events without a gap, up to `seq`. */
  lines: Array<{ readonly seq: number; readonly line: string; readonly call: string | undefined }>;
}

/** Numbers each chat's events and keeps those of its last turn, so a host can ask for what it missed. */
export const makeEvents = (write: (line: string) => void, maxLogChars = 8 * 1024 * 1024) => {
  const logs = new Map<string, ChatLog>();
  const emit = (event: Exclude<AlCoreEvent, ChatEvent>) => write(JSON.stringify(event));
  return {
    emit,
    /** An event of a closed chat goes nowhere. */
    emitChat: (event: ChatEvent) => {
      const log = logs.get(event.chat);
      if (log === undefined) return;
      const seq = ++log.seq;
      const line = JSON.stringify({ ...event, seq });
      log.lines.push({ seq, line, call: event.event === "tool" ? event.call : undefined });
      log.size += line.length;
      let removed = 0;
      while (log.size > maxLogChars) log.size -= log.lines[removed++]!.line.length;
      log.lines.splice(0, removed);
      write(line);
    },
    beginTurn: (chat: string) => {
      logs.set(chat, { seq: logs.get(chat)?.seq ?? 0, size: 0, lines: [] });
    },
    /** False when the chat had no turn since its `close`. */
    resume: (
      { chat, after }: { readonly chat: string; readonly after: number },
      answering: boolean,
      isPending: (call: string) => boolean,
    ) => {
      const log = logs.get(chat);
      if (log === undefined) return false;
      const complete = after >= log.seq - log.lines.length && after <= log.seq;
      emit({ event: "resumed", chat, seq: log.seq, complete, answering });
      for (const { seq, line, call } of log.lines) {
        if (seq > after && (call === undefined || isPending(call))) write(line);
      }
      return true;
    },
    close: (chat: string) => void logs.delete(chat),
  };
};
