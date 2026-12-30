import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Redacted from "effect/Redacted";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import {
  T3_MCP_URL_ENV,
  T3_PI_MCP_EXTENSION_PATH_ENV,
} from "@t3tools/provider-pi/server/mcpExtensionSource";

import { type HostTools, needsOwnToolsOrSchema } from "./hostTools.ts";

/** Leaves Pi its sign-in, models and settings, and none of the code or text the user added to it. */
const PI_BARE = [
  "--no-extensions",
  "--no-mcp",
  "--no-skills",
  "--no-prompt-templates",
  "--no-themes",
  "--no-context-files",
  "--no-approve",
  "--no-builtin-tools",
];

const PI_PROMPT_FILE = "agent-core-prompt.mjs";

/** Set for every Pi launch, because a Windows shim hides the arguments. */
export const PI_MARKER_ENV = "ALCODE_AGENT_CORE_PI";

/**
 * Loads after the bridge, whose hook adds coding instructions, and the last hook decides the whole prompt. Pi ends
 * at once when an extension it was given fails, so a chat never runs with a prompt the host did not write.
 */
const promptExtension = (systemPrompt: string) =>
  `export default (pi) => pi.on("before_agent_start", () => (${JSON.stringify({ systemPrompt })}));\n`;

/**
 * Pi reads its launch arguments last to first in importance, so these replace the adapter's own. A chat keeps its
 * session file only while it is open, because it holds the host's private text.
 */
export const layerPi = (host: Pick<HostTools, "chatOf" | "get">, baseDir: string) =>
  Layer.effect(
    ChildProcessSpawner.ChildProcessSpawner,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      return ChildProcessSpawner.make(
        Effect.fnUntraced(function* (command) {
          if (command._tag !== "StandardCommand") return yield* spawner.spawn(command);
          const mode = command.args.indexOf("--mode");
          const env = command.options.env ?? {};
          const bridge = env[T3_PI_MCP_EXTENSION_PATH_ENV];
          if (env[PI_MARKER_ENV] !== undefined && command.options.shell) {
            return yield* PlatformError.badArgument({
              module: "ChildProcess",
              method: "spawn",
              description: "AgentCore cannot restrict Pi when a Windows batch file starts it.",
            });
          }
          // No other CLI of this program speaks RPC this way.
          if (mode < 0 || command.args[mode + 1] !== "rpc") return yield* spawner.spawn(command);
          const url = env[T3_MCP_URL_ENV];
          if (url === undefined || bridge === undefined) {
            // Reads the models a chat can use, so it must not see those an extension adds.
            return yield* spawner.spawn(
              ChildProcess.make(command.command, [...command.args, ...PI_BARE], command.options),
            );
          }
          const chat = host.get(host.chatOf(Redacted.isRedacted(url) ? Redacted.value(url) : url));
          if (chat === undefined || needsOwnToolsOrSchema(chat)) {
            return yield* PlatformError.badArgument({
              module: "ChildProcess",
              method: "spawn",
              description:
                "AgentCore runs Pi with the host's tools only, and without an output schema.",
            });
          }
          // In the host's own folder, so it can clear what a crash leaves behind.
          const directory = path.join(baseDir, "pi");
          yield* fs.makeDirectory(directory, { recursive: true });
          const session = yield* fs.makeTempDirectoryScoped({ directory, prefix: "chat-" });
          const prompt = path.join(session, PI_PROMPT_FILE);
          yield* fs.writeFileString(prompt, promptExtension(chat.system));
          return yield* spawner.spawn(
            ChildProcess.make(
              command.command,
              [
                // The script, when Node runs Pi.
                ...command.args.slice(0, mode),
                "--mode",
                "rpc",
                "--session-dir",
                session,
                ...PI_BARE,
                "--extension",
                bridge,
                "--extension",
                prompt,
              ],
              command.options,
            ),
          );
        }),
      );
    }),
  );
