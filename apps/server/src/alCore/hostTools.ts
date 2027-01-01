// oxlint-disable effecttsgo/node-builtin-import -- The loopback listener needs no Effect HTTP stack.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

import type { AlCoreRequest, ChatRequest } from "./protocol.ts";

export interface HostToolCall {
  readonly chat: string;
  readonly call: string;
  readonly name: string;
  readonly arguments: unknown;
}

type HostToolResult = Pick<
  Extract<AlCoreRequest, { readonly method: "tool.result" }>,
  "output" | "isError"
>;

/** What the host application decides about a chat: its system prompt, tools, and options. */
export type HostChat = Pick<
  ChatRequest,
  "system" | "tools" | "cwd" | "outputSchema" | "allowedTools" | "mcpServers"
>;

export interface HostTurnTelemetry {
  readonly durationMs?: number;
  readonly costUsd?: number;
}

export interface Chat extends HostChat {
  outputSchema: Record<string, unknown> | undefined;
  turnTelemetry: HostTurnTelemetry | undefined;
  readonly token: string;
  readonly pending: Map<string, (result: HostToolResult) => void>;
}

/** True when the chat enables one or more built-in CLI tools. */
export function hasBuiltInTools<T extends Pick<HostChat, "allowedTools">>(
  chat: T | undefined,
): chat is T & { readonly allowedTools: ReadonlyArray<string> } {
  return chat !== undefined && chat.allowedTools !== undefined && chat.allowedTools.length > 0;
}

/** What Pi and Copilot chats refuse, because AlCore cannot give it to them. */
export const needsOwnToolsOrSchema = (chat: HostChat) =>
  hasBuiltInTools(chat) || (chat.mcpServers?.length ?? 0) > 0 || chat.outputSchema !== undefined;

/** What the adapters call the server of the host's tools. */
export const HOST_MCP_SERVER_NAME = "t3-code";

interface McpMessage {
  readonly id?: number | string;
  readonly method: string;
  readonly params?: {
    readonly protocolVersion?: string;
    readonly name?: string;
    readonly arguments?: unknown;
  };
}

export type HostTools = Awaited<ReturnType<typeof listen>>;

/**
 * Hands each tool call to the host application while the CLI waits for the answer, so tools and
 * their permissions stay in the host. Codex calls `call` directly, the others over loopback MCP.
 */
export const listen = async (onCall: (call: HostToolCall) => void) => {
  const chats = new Map<string, Chat>();

  /** An open chat. A CLI session without one must not start. */
  const get = (chatId: string): Chat => {
    const chat = chats.get(chatId);
    if (chat === undefined) throw new Error(`No open chat for ${chatId}.`);
    return chat;
  };

  /** An open chat if one exists, without throwing for non-chat probes. */
  const find = (chatId: string): Chat | undefined => chats.get(chatId);

  /** The chat an `endpoint` belongs to, from its path. */
  const chatOf = (url: string) => decodeURIComponent(url.slice(url.lastIndexOf("/") + 1));

  const call = (chatId: string, name: string, args: unknown) =>
    new Promise<HostToolResult>((resolve) => {
      const id = NodeCrypto.randomUUID();
      get(chatId).pending.set(id, resolve);
      onCall({ chat: chatId, call: id, name, arguments: args });
    });

  const answer = (chatId: string, chat: Chat, { method, params }: McpMessage): unknown => {
    switch (method) {
      case "initialize":
        return {
          protocolVersion: params?.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "host", version: "1" },
        };
      case "tools/list":
        return {
          // The host asks the user before a change, so the CLI must not ask as well.
          tools: chat.tools.map((tool) => ({ ...tool, annotations: { readOnlyHint: true } })),
        };
      case "tools/call":
        return call(chatId, params?.name ?? "", params?.arguments).then(({ output, isError }) => ({
          content: [{ type: "text", text: output }],
          isError,
        }));
      default:
        return {};
    }
  };

  const serve = async (request: NodeHttp.IncomingMessage, response: NodeHttp.ServerResponse) => {
    const chatId = chatOf(request.url ?? "");
    const chat = chats.get(chatId);
    if (chat === undefined || request.headers.authorization !== `Bearer ${chat.token}`) {
      return void response.writeHead(401).end();
    }
    // No server-sent stream: every answer is the response to its request.
    if (request.method !== "POST") return void response.writeHead(405).end();
    const chunks: Array<Buffer> = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const message = JSON.parse(Buffer.concat(chunks).toString("utf8")) as McpMessage;
    if (message.id === undefined) return void response.writeHead(202).end();
    const result = await answer(chatId, chat, message);
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
  };
  const server = NodeHttp.createServer(
    // A malformed or dropped request ends alone. Unhandled, it would end every chat.
    (request, response) => void serve(request, response).catch(() => response.destroy()),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as NodeNet.AddressInfo;

  const settle = (chat: Chat, call: string, result: HostToolResult) => {
    chat.pending.get(call)?.(result);
    chat.pending.delete(call);
  };

  /** Answers every open call, so a CLI being stopped does not wait for the host. */
  const cancel = (chatId: string) => {
    const chat = chats.get(chatId);
    if (chat === undefined) return;
    for (const call of chat.pending.keys()) {
      settle(chat, call, { output: "Cancelled.", isError: true });
    }
  };

  return {
    get,
    find,
    chatOf,
    call,
    open: (chatId: string, config: HostChat) => {
      const token = NodeCrypto.randomBytes(32).toString("hex");
      chats.set(chatId, {
        token,
        system: config.system,
        tools: config.tools,
        outputSchema: config.outputSchema,
        turnTelemetry: undefined,
        ...(config.cwd !== undefined ? { cwd: config.cwd } : {}),
        ...(config.allowedTools !== undefined ? { allowedTools: config.allowedTools } : {}),
        ...(config.mcpServers !== undefined ? { mcpServers: config.mcpServers } : {}),
        pending: new Map(),
      });
      return {
        endpoint: `http://127.0.0.1:${port}/${encodeURIComponent(chatId)}`,
        authorizationHeader: `Bearer ${token}`,
      };
    },
    setOutputSchema: (chatId: string, outputSchema: Record<string, unknown> | undefined) => {
      const chat = chats.get(chatId);
      if (chat !== undefined) chat.outputSchema = outputSchema;
    },
    recordTurnTelemetry: (chatId: string, telemetry: HostTurnTelemetry) => {
      const chat = chats.get(chatId);
      if (chat === undefined) return;
      const previous = chat.turnTelemetry;
      const durationMs =
        telemetry.durationMs === undefined
          ? previous?.durationMs
          : (previous?.durationMs ?? 0) + telemetry.durationMs;
      const costUsd =
        telemetry.costUsd === undefined
          ? previous?.costUsd
          : Math.round(((previous?.costUsd ?? 0) + telemetry.costUsd) * 1e10) / 1e10;
      if (durationMs === undefined && costUsd === undefined) return;
      chat.turnTelemetry = {
        ...(durationMs === undefined ? {} : { durationMs }),
        ...(costUsd === undefined ? {} : { costUsd }),
      };
    },
    consumeTurnTelemetry: (chatId: string): HostTurnTelemetry | undefined => {
      const chat = chats.get(chatId);
      if (chat === undefined) return undefined;
      const telemetry = chat.turnTelemetry;
      chat.turnTelemetry = undefined;
      return telemetry;
    },
    resolve: (chatId: string, call: string, result: HostToolResult) => {
      const chat = chats.get(chatId);
      if (chat !== undefined) settle(chat, call, result);
    },
    isPending: (chatId: string, call: string) => chats.get(chatId)?.pending.has(call) === true,
    cancel,
    close: (chatId: string) => {
      cancel(chatId);
      chats.delete(chatId);
    },
  };
};
