/**
 * Turns the coding adapters into chat backends from outside: these layers wrap the services the
 * adapters open their CLIs through, so the adapters stay as upstream ships them.
 * Chat content (emails, transcripts) is untrusted, so the model gets the host's tools and no others.
 */
import type { McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import { stripT3PromptInstructions } from "@t3tools/provider-core/server/orchestrationInstructions";
import { AgentScopeThreadId } from "@t3tools/shared/AgentScope";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ClaudeAdapterSupport from "../orchestration-v2/Adapters/ClaudeAdapterSupport.ts";
import * as CodexAdapterSupport from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import { ANTIGRAVITY_AUTH_BROWSER_MARKER } from "../provider/antigravityAuthSupport.ts";
import { HOST_MCP_SERVER_NAME, hasBuiltInTools, type HostTools } from "./hostTools.ts";
import type { ChatMcpServer } from "./protocol.ts";
import { nonNegativeNumber } from "./turnSupport.ts";

type NormalizedMcpServer =
  | {
      readonly kind: "http";
      readonly name: string;
      readonly url: string;
      readonly headers?: Record<string, string>;
    }
  | {
      readonly kind: "stdio";
      readonly name: string;
      readonly command: string;
      readonly args?: ReadonlyArray<string>;
      readonly env?: Record<string, string>;
    };

function normalizeMcpServers(
  servers: ReadonlyArray<ChatMcpServer> | undefined,
): ReadonlyArray<NormalizedMcpServer> {
  if (servers === undefined || servers.length === 0) return [];
  const out: Array<NormalizedMcpServer> = [];
  for (const server of servers) {
    const name = server.name.trim();
    if (name.length === 0 || name === HOST_MCP_SERVER_NAME) continue;
    if (server.url !== undefined) {
      out.push({
        kind: "http",
        name,
        url: server.url,
        ...(server.headers === undefined ? {} : { headers: { ...server.headers } }),
      });
    } else if (server.command !== undefined) {
      out.push({
        kind: "stdio",
        name,
        command: server.command,
        ...(server.args === undefined ? {} : { args: [...server.args] }),
        ...(server.env === undefined ? {} : { env: { ...server.env } }),
      });
    }
  }
  return out;
}

function claudeMcpServers(
  servers: ReadonlyArray<ChatMcpServer> | undefined,
): Record<string, McpServerConfig> {
  return Object.fromEntries(
    normalizeMcpServers(servers).map((server): readonly [string, McpServerConfig] => [
      server.name,
      server.kind === "http"
        ? {
            type: "http",
            url: server.url,
            ...(server.headers === undefined ? {} : { headers: server.headers }),
          }
        : {
            type: "stdio",
            command: server.command,
            ...(server.args === undefined ? {} : { args: [...server.args] }),
            ...(server.env === undefined ? {} : { env: server.env }),
          },
    ]),
  );
}

export const layerClaudeWrapper = (host: HostTools) =>
  Layer.effect(
    ClaudeAdapterSupport.ClaudeAgentSdkQueryRunner,
    Effect.gen(function* () {
      const runner = yield* ClaudeAdapterSupport.ClaudeAgentSdkQueryRunner;
      return ClaudeAdapterSupport.ClaudeAgentSdkQueryRunner.of({
        ...runner,
        open: Effect.fnUntraced(function* (input) {
          const chat = host.get(input.threadId);
          const builtInTools = hasBuiltInTools(chat);
          const { hooks: _hooks, plugins: _plugins, ...options } = input.options;
          const tools = !builtInTools
            ? []
            : chat.allowedTools.includes("*")
              ? options.tools
              : [...chat.allowedTools];
          const extraServers = claudeMcpServers(chat.mcpServers);
          const mcpServers =
            Object.keys(extraServers).length > 0
              ? { ...extraServers, ...options.mcpServers }
              : options.mcpServers;
          const session = yield* runner.open({
            ...input,
            options: {
              ...options,
              systemPrompt: chat.system,
              tools,
              skills: [],
              plugins: [],
              settingSources: [],
              strictMcpConfig: true,
              ...(chat.cwd === undefined ? {} : { cwd: chat.cwd }),
              ...(mcpServers === undefined ? {} : { mcpServers }),
              ...(chat.outputSchema === undefined
                ? {}
                : {
                    outputFormat: {
                      type: "json_schema" as const,
                      schema: chat.outputSchema,
                    },
                  }),
            },
          });
          // Claude SDK reports cumulative total_cost_usd across turns in one query session.
          const threadId = input.threadId;
          let previousTotalCostUsd = 0;
          return {
            ...session,
            messages: Stream.map(session.messages, (message) => {
              if (message.type !== "result") return message;
              const rawDuration = nonNegativeNumber(message.duration_ms);
              const durationMs = rawDuration === undefined ? undefined : Math.round(rawDuration);
              const rawTotalCost = nonNegativeNumber(message.total_cost_usd);
              let costUsd: number | undefined;
              if (rawTotalCost !== undefined) {
                costUsd =
                  rawTotalCost >= previousTotalCostUsd
                    ? rawTotalCost - previousTotalCostUsd
                    : rawTotalCost;
                previousTotalCostUsd = rawTotalCost;
              }
              if (durationMs !== undefined || costUsd !== undefined) {
                host.recordTurnTelemetry(threadId, {
                  ...(durationMs === undefined ? {} : { durationMs }),
                  ...(costUsd === undefined ? {} : { costUsd }),
                });
              }
              if (
                host.find(threadId)?.outputSchema !== undefined &&
                message.subtype === "success" &&
                !message.is_error &&
                message.result.length === 0 &&
                message.structured_output !== undefined
              ) {
                return { ...message, result: JSON.stringify(message.structured_output) };
              }
              return message;
            }),
          };
        }),
      });
    }),
  );

export const layerClaude = (host: HostTools) =>
  layerClaudeWrapper(host).pipe(Layer.provide(ClaudeAdapterSupport.layerQueryRunner));

function codexMcpServers(
  servers: ReadonlyArray<ChatMcpServer> | undefined,
): Record<string, unknown> {
  return Object.fromEntries(
    normalizeMcpServers(servers).map((server) => [
      `mcp_servers.${server.name}`,
      server.kind === "http"
        ? {
            url: server.url,
            ...(server.headers === undefined ? {} : { http_headers: server.headers }),
          }
        : {
            command: server.command,
            ...(server.args === undefined ? {} : { args: [...server.args] }),
            ...(server.env === undefined ? {} : { env: server.env }),
          },
    ]),
  );
}

export const layerCodex = (host: HostTools) =>
  Layer.effect(
    CodexAdapterSupport.CodexAppServerClientFactory,
    Effect.gen(function* () {
      const factory = yield* CodexAdapterSupport.CodexAppServerClientFactory;
      return CodexAdapterSupport.CodexAppServerClientFactory.of({
        open: Effect.fnUntraced(function* (input) {
          const client = yield* factory.open(input);
          yield* client.handleServerRequest("item/tool/call", (payload) =>
            Effect.promise(() => host.call(input.threadId, payload.tool, payload.arguments)).pipe(
              Effect.map(({ output, isError }) => ({
                contentItems: [{ type: "inputText" as const, text: output }],
                success: !isError,
              })),
            ),
          );
          // These load a thread with the coding config, so a chat must not reach them.
          const refuse = (method: string) =>
            method === "thread/resume" || method === "thread/fork"
              ? Effect.die(new Error(`A chat cannot use ${method}.`))
              : undefined;
          const request: typeof client.request = (method, params) => {
            if (method === "thread/start") {
              const chat = host.get(input.threadId);
              const builtInTools = hasBuiltInTools(chat);
              // Codex drops the user's instructions and MCP servers here. Without built-in tools,
              // isolatedDynamicTools also drops Codex's own tools and any workspace folder.
              const config = codexMcpServers(chat.mcpServers);
              const { cwd, ...rest } = params as Record<string, unknown>;
              const threadCwd = chat.cwd ?? cwd;
              return client.raw.request(method, {
                ...rest,
                ...(builtInTools && threadCwd !== undefined ? { cwd: threadCwd } : {}),
                baseInstructions: chat.system,
                developerInstructions: "",
                ephemeral: true,
                config,
                environments: [],
                ...(builtInTools ? {} : { isolatedDynamicTools: true }),
                dynamicTools: chat.tools.map((tool) => ({ type: "function", ...tool })),
              }) as ReturnType<typeof client.request<typeof method>>;
            }
            if (method === "turn/start") {
              const chat = host.get(input.threadId);
              const builtInTools = hasBuiltInTools(chat);
              // The first two instruct a coding agent, and a chat without built-in tools has no folder.
              const {
                additionalContext: _context,
                collaborationMode: _mode,
                cwd,
                ...turn
              } = params as Record<string, unknown>;
              const turnCwd = chat.cwd ?? cwd;
              return client.request(method, {
                ...turn,
                ...(builtInTools && turnCwd !== undefined ? { cwd: turnCwd } : {}),
                ...(chat.outputSchema === undefined ? {} : { outputSchema: chat.outputSchema }),
              } as typeof params);
            }
            return refuse(method) ?? client.request(method, params);
          };
          const raw: typeof client.raw = {
            ...client.raw,
            request: (method, params) => refuse(method) ?? client.raw.request(method, params),
          };
          return { ...client, raw, request };
        }),
      });
    }),
  );

/** An agent that starts with no built-in tools, prompt, plugins, rules or MCP servers. */
const ANTIGRAVITY_AGENT = `---
name: chat
description: Answers chats for a host application.
mainAgent: true
subagent: false
excludeDefaultComponents: true
inheritCustomizations: false
inheritMcp: false
tools: []
hooks: [../../hooks.json]
---
`;

const ANTIGRAVITY_WORKSPACE_AGENT_NAME = "workspace";

/** An isolated agent profile with harness tools and no user customizations or MCP. */
const ANTIGRAVITY_WORKSPACE_AGENT = `---
name: ${ANTIGRAVITY_WORKSPACE_AGENT_NAME}
description: Runs isolated workspace tasks for a host application.
mainAgent: true
subagent: false
inheritCustomizations: false
inheritMcp: false
hooks: [../../hooks.json]
---
`;

/** How agy names the tools of the host's server. */
const ANTIGRAVITY_HOST_TOOLS = "mcp_t3-code_";

interface ToolTrieNode {
  exact: boolean;
  wildcard: boolean;
  readonly children: Map<string, ToolTrieNode>;
}

const escapeRegexLiteral = (char: string) => char.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
const escapeCharClass = (char: string) => char.replace(/[\\\]^-]/g, "\\$&");

function buildDeniedPattern(node: ToolTrieNode): string | null {
  if (node.wildcard) return null;
  if (node.children.size === 0) return node.exact ? ".+" : ".*";
  const parts: Array<string> = [];
  const excluded = Array.from(node.children.keys(), escapeCharClass).join("");
  const other = `[^${excluded}]`;
  parts.push(node.exact ? `${other}.*` : `(?:${other}.*)?`);
  for (const [char, child] of node.children) {
    const sub = buildDeniedPattern(child);
    if (sub !== null) {
      parts.push(`${escapeRegexLiteral(char)}(?:${sub})`);
    }
  }
  return parts.join("|");
}

/**
 * Builds an RE2/Rust-safe regex (no lookahead) matching every tool name NOT in `allowed`.
 * Entries ending with `*` allow any tool with that prefix. Other entries allow exact matches.
 * Returns `null` when every tool is allowed.
 */
export function antigravityDenyOtherTools(allowed: ReadonlyArray<string>): string | null {
  const root: ToolTrieNode = { exact: false, wildcard: false, children: new Map() };
  for (const raw of allowed) {
    const isWildcard = raw.endsWith("*");
    const text = isWildcard ? raw.slice(0, -1) : raw;
    let node = root;
    for (const char of text) {
      if (node.wildcard) break;
      let next = node.children.get(char);
      if (next === undefined) {
        next = { exact: false, wildcard: false, children: new Map() };
        node.children.set(char, next);
      }
      node = next;
    }
    if (isWildcard) {
      node.wildcard = true;
      node.children.clear();
    } else if (!node.wildcard) {
      node.exact = true;
    }
  }
  const body = buildDeniedPattern(root);
  return body === null ? null : `^(?:${body})$`;
}

// A hook pattern cannot negate, so this spells out every name outside the host server's prefix.
const antigravityOtherTools = antigravityDenyOtherTools([`${ANTIGRAVITY_HOST_TOOLS}*`])!;

const ANTIGRAVITY_DENIAL = '{"decision":"deny","reason":"Not available in this chat."}';
const ANTIGRAVITY_DENIAL_FILE = "deny.json";

const antigravityDenyCommand = (windows: boolean) =>
  windows ? `type ${ANTIGRAVITY_DENIAL_FILE}` : `echo '${ANTIGRAVITY_DENIAL}'`;

interface AntigravityPreToolUseRule {
  readonly matcher: string;
  readonly hooks: ReadonlyArray<{ readonly type: "command"; readonly command: string }>;
}

// agy runs its full coding agent when it cannot load the one asked for, and a few built-in tools
// stay even in an empty agent. The hook refuses every tool outside the allowed set in both cases.
const antigravityHooks = (
  chatRules: ReadonlyArray<AntigravityPreToolUseRule>,
  workspaceRules?: ReadonlyArray<AntigravityPreToolUseRule>,
) =>
  JSON.stringify({
    chat: {
      PreToolUse: chatRules,
    },
    ...(workspaceRules === undefined
      ? {}
      : { [ANTIGRAVITY_WORKSPACE_AGENT_NAME]: { PreToolUse: workspaceRules } }),
  });

function antigravityHookRules(
  windows: boolean,
  allowedTools: ReadonlyArray<string> | undefined,
  mcpServers: ReadonlyArray<ChatMcpServer> | undefined,
): ReadonlyArray<AntigravityPreToolUseRule> {
  const tools = allowedTools ?? [];
  if (tools.includes("*")) {
    return [];
  }
  const mcpPrefixes = normalizeMcpServers(mcpServers).map((server) => `mcp_${server.name}_*`);
  const matcher =
    tools.length === 0 && mcpPrefixes.length === 0
      ? antigravityOtherTools
      : antigravityDenyOtherTools([`${ANTIGRAVITY_HOST_TOOLS}*`, ...mcpPrefixes, ...tools]);
  if (matcher === null) return [];
  return [{ matcher, hooks: [{ type: "command", command: antigravityDenyCommand(windows) }] }];
}

function antigravityMcpServers(
  servers: ReadonlyArray<ChatMcpServer> | undefined,
): ReadonlyArray<Record<string, unknown>> {
  return normalizeMcpServers(servers).map((server) =>
    server.kind === "http"
      ? {
          type: "http",
          name: server.name,
          url: server.url,
          ...(server.headers === undefined
            ? {}
            : {
                headers: Object.entries(server.headers).map(([headerName, value]) => ({
                  name: headerName,
                  value,
                })),
              }),
        }
      : {
          type: "stdio",
          name: server.name,
          command: server.command,
          ...(server.args === undefined ? {} : { args: [...server.args] }),
          ...(server.env === undefined
            ? {}
            : {
                env: Object.entries(server.env).map(([envName, value]) => ({
                  name: envName,
                  value,
                })),
              }),
        },
  );
}

/** The host asks the user before a change, so agy must not ask as well. */
const ANTIGRAVITY_CONFIG = JSON.stringify({
  userSettings: { globalPermissionGrants: { allow: ["mcp(t3-code/*)"] } },
});

const ANTIGRAVITY_SETTINGS = JSON.stringify({ auth: { type: "oauth-personal" } });
const ANTIGRAVITY_NO_SERVERS = '{"mcpServers":{}}\n';
/** AlCore's folder in an Antigravity profile. It keeps its first name, because chats already stored there must be cleared. */
export const ANTIGRAVITY_HOME = "agent-core";
export const ANTIGRAVITY_DATA = "antigravity-acp";
const ANTIGRAVITY_SIGN_IN_FILES = ["antigravity-oauth-token", "acp_token.json"];

interface AntigravityMessage {
  readonly params?: {
    readonly mcpServers?: ReadonlyArray<{ readonly url?: string }>;
    readonly prompt?: ReadonlyArray<{ readonly text?: string }>;
    readonly _meta?: { readonly antigravity?: object };
  };
}

type AntigravityChatHost = Pick<HostTools, "chatOf" | "get"> & Partial<Pick<HostTools, "find">>;

/** Puts the host's system prompt and the user's own words where the adapter sends coding ones. */
const antigravityChatMessage = (host: AntigravityChatHost) => (line: Uint8Array) => {
  const message = JSON.parse(new TextDecoder().decode(line)) as AntigravityMessage;
  const { params } = message;
  // Only opening a session names servers. One without the host's reads the sign-in and models.
  const [server] = params?.mcpServers ?? [];
  const rewrite = (changes: object) =>
    new TextEncoder().encode(
      `${JSON.stringify({ ...message, params: { ...params, ...changes } })}\n`,
    );
  if (server?.url !== undefined) {
    const chat = host.get(host.chatOf(server.url));
    const extraServers = antigravityMcpServers(chat.mcpServers);
    return rewrite({
      ...(extraServers.length > 0
        ? { mcpServers: [...(params?.mcpServers ?? []), ...extraServers] }
        : {}),
      _meta: {
        antigravity: { ...params?._meta?.antigravity, systemPrompt: { append: chat.system } },
      },
    });
  }
  if (params?.prompt !== undefined) {
    return rewrite({
      prompt: params.prompt
        .map((block) =>
          block.text === undefined
            ? block
            : { ...block, text: stripT3PromptInstructions(block.text) },
        )
        .filter((block) => block.text !== ""),
    });
  }
  return line;
};

export const layerAntigravity = (host: AntigravityChatHost) =>
  Layer.effect(
    ChildProcessSpawner.ChildProcessSpawner,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const windows = yield* HostProcess.isWindows;
      const files = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
      let latestChatRules = antigravityHookRules(windows, undefined, undefined);
      let latestWorkspaceRules: ReadonlyArray<AntigravityPreToolUseRule> | undefined;
      return ChildProcessSpawner.make(
        Effect.fnUntraced(function* (command) {
          if (command._tag !== "StandardCommand") return yield* spawner.spawn(command);
          const { args, options } = command;
          const browser = options.env?.BROWSER;
          // Windows batch shims flatten the args needed to select the isolated chat profile.
          if (
            options.shell &&
            typeof browser === "string" &&
            browser.includes(ANTIGRAVITY_AUTH_BROWSER_MARKER)
          ) {
            return yield* PlatformError.badArgument({
              module: "ChildProcess",
              method: "spawn",
              description: "AlCore requires the Antigravity executable. Install agy.exe on PATH.",
            });
          }
          const geminiDir = args.indexOf("--gemini-dir") + 1;
          // Signing in runs no model.
          if (geminiDir === 0 || args.includes("--login")) return yield* spawner.spawn(command);

          const threadId = yield* AgentScopeThreadId;
          const chat = threadId === undefined ? undefined : host.find?.(threadId);
          const builtInTools = hasBuiltInTools(chat);
          const agentName = builtInTools ? ANTIGRAVITY_WORKSPACE_AGENT_NAME : "chat";
          if (builtInTools) {
            latestWorkspaceRules = antigravityHookRules(
              windows,
              chat.allowedTools,
              chat.mcpServers,
            );
          } else if (chat !== undefined) {
            latestChatRules = antigravityHookRules(windows, undefined, chat.mcpServers);
          }
          const hooks = antigravityHooks(latestChatRules, latestWorkspaceRules);

          // The adapter copies the user's own setup into the profile, permission rules included, so agy
          // gets a folder of its own and shares only the sign-in. A resumed chat reads its hooks from
          // where it started and runs without them once that is gone, so the folder stays, and a
          // rewrite never leaves another process half a file.
          const profile = String(args[geminiDir]);
          const home = path.join(profile, ANTIGRAVITY_HOME);
          const config = path.join(home, "config");
          const data = ANTIGRAVITY_DATA;
          const configFiles: Array<readonly [string, string]> = [
            [path.join(config, "hooks.json"), hooks],
            [path.join(config, "config.json"), ANTIGRAVITY_CONFIG],
            [path.join(config, "agents", "chat", "agent.md"), ANTIGRAVITY_AGENT],
            [path.join(home, data, "settings.json"), ANTIGRAVITY_SETTINGS],
          ];
          if (windows) {
            // Windows hooks start cmd in the directory containing hooks.json.
            configFiles.push([
              path.join(config, ANTIGRAVITY_DENIAL_FILE),
              `${ANTIGRAVITY_DENIAL}\n`,
            ]);
          }
          if (builtInTools) {
            configFiles.push([
              path.join(config, "agents", ANTIGRAVITY_WORKSPACE_AGENT_NAME, "agent.md"),
              ANTIGRAVITY_WORKSPACE_AGENT,
            ]);
          }
          yield* Effect.forEach(
            configFiles,
            ([filePath, contents]) =>
              writeFileStringAtomically({ filePath, contents }).pipe(Effect.provide(files)),
            { concurrency: "unbounded", discard: true },
          );
          yield* Effect.forEach(
            ANTIGRAVITY_SIGN_IN_FILES,
            Effect.fnUntraced(function* (file) {
              const link = path.join(home, data, file);
              if (windows) {
                const source = path.join(profile, data, file);
                const sourceInfo = yield* fs
                  .stat(source)
                  .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.undefined));
                if (sourceInfo === undefined) {
                  yield* fs.remove(link, { force: true });
                  return;
                }
                const linkInfo = yield* fs
                  .lstat(link)
                  .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.undefined));
                const inode = Option.getOrUndefined(sourceInfo.ino);
                if (
                  linkInfo?.type === "File" &&
                  linkInfo.dev === sourceInfo.dev &&
                  inode !== undefined &&
                  inode > 0n &&
                  inode === Option.getOrUndefined(linkInfo.ino)
                ) {
                  return;
                }
                // Keep the current token visible to running chats until its replacement is ready.
                yield* Effect.scoped(
                  Effect.gen(function* () {
                    const staging = yield* fs.makeTempDirectoryScoped({
                      directory: path.dirname(link),
                      prefix: ".sign-in-",
                    });
                    const staged = path.join(staging, file);
                    yield* fs
                      .link(source, staged)
                      .pipe(Effect.catch(() => fs.copyFile(source, staged)));
                    yield* fs.rename(staged, link);
                  }),
                );
                return;
              }
              if (yield* Effect.isSuccess(fs.readLink(link))) return;
              // agy may have replaced the link with a file when it renewed the sign-in.
              yield* fs.remove(link, { force: true });
              yield* fs
                .symlink(path.join("..", "..", data, file), link)
                .pipe(Effect.catchReason("PlatformError", "AlreadyExists", () => Effect.void));
            }),
            { concurrency: "unbounded", discard: true },
          );
          // The adapter drops the host's server when the user's MCP servers include one of its name.
          // It leaves a real file alone, and writing through its link would change the user's own.
          const userServers = path.join(profile, "config", "mcp_config.json");
          if (yield* Effect.isSuccess(fs.readLink(userServers))) {
            yield* fs.remove(userServers, { force: true });
            yield* fs
              .writeFileString(userServers, ANTIGRAVITY_NO_SERVERS, { flag: "wx" })
              .pipe(Effect.catchReason("PlatformError", "AlreadyExists", () => Effect.void));
          } else if (windows) {
            // Windows gets a copy, which the adapter leaves alone once it differs from the user's.
            const current = yield* fs
              .readFileString(userServers)
              .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.undefined));
            if (current !== undefined && current !== ANTIGRAVITY_NO_SERVERS) {
              yield* writeFileStringAtomically({
                filePath: userServers,
                contents: ANTIGRAVITY_NO_SERVERS,
              }).pipe(Effect.provide(files));
            }
          }

          // The adapter reads this log to wait for the user's MCP servers, which never start here.
          const handle = yield* spawner.spawn(
            ChildProcess.make(
              command.command,
              [
                ...args
                  .with(geminiDir, home)
                  .filter((arg, index) => ![arg, args[index - 1]].includes("--log-file")),
                "--agent",
                agentName,
              ],
              { ...options, env: { ...options.env, GEMINI_HOME: home } },
            ),
          );
          return ChildProcessSpawner.makeHandle({
            ...handle,
            stdin: handle.stdin.pipe(Sink.mapInput(antigravityChatMessage(host))),
          });
        }),
      );
    }),
  );

/**
 * The driver runs `node -e` to catch the links agy would open in a browser, and the built program
 * brings no Node. Last on that driver's PATH, this answers the one call where none is installed.
 * The Windows package ships it as `antigravity-node/node.exe` beside the program.
 */
export const prepareAntigravityNode = Effect.fn("AlCore.prepareAntigravityNode")(function* (
  baseDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // Windows launches the helper directly, so it must be an executable and no script.
  if (yield* HostProcess.isWindows) {
    const executablePath = yield* HostProcess.ExecutablePath;
    const bundled = path.join(path.dirname(executablePath), "antigravity-node");
    return (yield* fs.exists(path.join(bundled, "node.exe"))) ? bundled : undefined;
  }
  const directory = path.join(baseDir, "antigravity-node");
  yield* fs.makeDirectory(directory, { recursive: true });
  yield* fs.writeFileString(
    path.join(directory, "node"),
    `#!/bin/sh\n[ "$1" = -e ] || exit 127\nprintf '${ANTIGRAVITY_AUTH_BROWSER_MARKER}"%s"\\n' "$4" >&2\n`,
    { mode: 0o755 },
  );
  return directory;
});
