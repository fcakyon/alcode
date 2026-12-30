import {
  COPILOT_ISOLATED_SESSION,
  CopilotSdk,
  type CopilotSessionHandle,
  type CopilotSessionOptions,
} from "@t3tools/provider-copilot/server/sdk";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { HOST_MCP_SERVER_NAME, type HostTools, needsOwnToolsOrSchema } from "./hostTools.ts";

/**
 * Copilot loads the user's own servers, hooks and skills from its home folder, so AgentCore gives it another
 * (`COPILOT_HOME` in main.ts). The sign-in is still the user's, because Copilot keeps it in the keychain. A chat then gets the host's prompt and tools alone.
 */
const chatSession = (
  system: string,
  { extensions: _extensions, ...options }: CopilotSessionOptions,
): CopilotSessionOptions => {
  const server = options.mcp?.servers?.[HOST_MCP_SERVER_NAME];
  if (server === undefined) throw new Error("The chat has no host tools server.");
  return {
    ...options,
    ...COPILOT_ISOLATED_SESSION,
    mcp: { ...COPILOT_ISOLATED_SESSION.mcp, servers: { [HOST_MCP_SERVER_NAME]: server } },
    tools: { availableTools: ["mcp:*"] },
    // A long chat must still be compacted, which the isolated one-answer sessions never need.
    state: { ...COPILOT_ISOLATED_SESSION.state, infiniteSessions: { enabled: true } },
    systemMessage: { mode: "replace", content: system },
    filesystem: {},
  };
};

/** Copilot would add the prompt of each command of its own that the text names, as in `$review`. */
const withoutCommands = (session: CopilotSessionHandle): CopilotSessionHandle => ({
  ...session,
  commandNames: async () => [],
});

export const layerCopilot = (host: Pick<HostTools, "find">) =>
  Layer.effect(
    CopilotSdk,
    Effect.gen(function* () {
      const sdk = yield* CopilotSdk;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      return {
        open: Effect.fn("CopilotSdk.open")(function* (input) {
          const sessions = new Set<string>();
          // Runs after the client stops. Copilot keeps a session's text on disk, and no chat is opened twice.
          yield* Effect.addFinalizer(() =>
            Effect.forEach(
              sessions,
              (id) =>
                fs
                  .remove(path.join(input.environment.COPILOT_HOME!, "session-state", id), {
                    recursive: true,
                    force: true,
                  })
                  .pipe(Effect.ignoreCause({ log: true })),
              { discard: true },
            ),
          );
          const client = yield* sdk.open(input);
          const restrict = (sessionId: string, options: CopilotSessionOptions) => {
            const chat = input.threadId === undefined ? undefined : host.find(input.threadId);
            if (chat === undefined || needsOwnToolsOrSchema(chat)) {
              throw new Error(
                "AgentCore runs GitHub Copilot with the host's tools only, and without an output schema.",
              );
            }
            sessions.add(sessionId);
            return chatSession(chat.system, options);
          };
          return {
            ...client,
            createSession: async ({ sessionId, ...options }) =>
              withoutCommands(
                await client.createSession({ ...restrict(sessionId, options), sessionId }),
              ),
            resumeSession: async (sessionId, options) =>
              withoutCommands(await client.resumeSession(sessionId, restrict(sessionId, options))),
          };
        }),
      };
    }),
  );
