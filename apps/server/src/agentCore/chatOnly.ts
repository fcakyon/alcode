/**
 * Turns the coding adapters into chat backends from outside: these layers wrap the services the
 * Claude and Codex adapters open their CLIs through, so the adapters stay as upstream ships them.
 * Chat content (emails, transcripts) is untrusted, so the model gets the host's tools and no others.
 */
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ClaudeAdapterSupport from "../orchestration-v2/Adapters/ClaudeAdapterSupport.ts";
import * as CodexAdapterSupport from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import type { HostTools } from "./hostTools.ts";

export const layerClaude = (host: HostTools) =>
  Layer.effect(
    ClaudeAdapterSupport.ClaudeAgentSdkQueryRunner,
    Effect.gen(function* () {
      const runner = yield* ClaudeAdapterSupport.ClaudeAgentSdkQueryRunner;
      return ClaudeAdapterSupport.ClaudeAgentSdkQueryRunner.of({
        ...runner,
        open: Effect.fnUntraced(function* (input) {
          const { hooks: _hooks, plugins: _plugins, ...options } = input.options;
          return yield* runner.open({
            ...input,
            options: {
              ...options,
              systemPrompt: host.get(input.threadId).system,
              tools: [],
              skills: [],
              settingSources: [],
              strictMcpConfig: true,
            },
          });
        }),
      });
    }),
  ).pipe(Layer.provide(ClaudeAdapterSupport.layerQueryRunner));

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
              const { system, tools } = host.get(input.threadId);
              // Codex then drops the user's instructions and MCP servers and its built-in tools.
              // Feature flags cannot do that, because each model brings its own tool settings.
              return client.raw.request(method, {
                ...params,
                baseInstructions: system,
                developerInstructions: "",
                ephemeral: true,
                config: {},
                environments: [],
                isolatedDynamicTools: true,
                dynamicTools: tools.map((tool) => ({ type: "function", ...tool })),
              }) as ReturnType<typeof client.request<typeof method>>;
            }
            if (method === "turn/start") {
              // The first two instruct a coding agent, and an isolated chat has no folder.
              const {
                additionalContext: _context,
                collaborationMode: _mode,
                cwd: _cwd,
                ...turn
              } = params as Record<string, unknown>;
              return client.request(method, turn as typeof params);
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
