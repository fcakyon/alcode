import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as CodexAdapterSupport from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as CodexFakeClient from "../orchestration-v2/Adapters/CodexFakeClient.ts";
import { ANTIGRAVITY_AUTH_BROWSER_MARKER } from "../provider/antigravityAuthSupport.ts";
import * as ChatOnly from "./chatOnly.ts";
import * as HostTools from "./hostTools.ts";

const threadId = ThreadId.make("chat");
const tool = { name: "search", description: "Search", inputSchema: { type: "object" } };
const windowsHost = HostProcess.Platform.defaultValue() === "win32";

it.effect("gives a ChatGPT chat the host's tools and no way back to the coding ones", () =>
  Effect.gen(function* () {
    const sent: Array<{ readonly method: string; readonly params: unknown }> = [];
    const fake = yield* CodexFakeClient.makeFakeCodexClient({
      onRequest: (method, params, _controller, handle) => {
        sent.push({ method, params });
        return handle();
      },
    });
    const host = yield* Effect.promise(() => HostTools.listen(() => {}));
    host.open(threadId, { system: "You are the host.", tools: [tool] });

    yield* Effect.gen(function* () {
      const factory = yield* CodexAdapterSupport.CodexAppServerClientFactory;
      const client = yield* factory.open({
        instanceId: ProviderInstanceId.make("codex"),
        threadId,
        providerSessionId: ProviderSessionId.make("session"),
        runtimePolicy: { runtimeMode: "approval-required", interactionMode: "default", cwd: null },
        settings: {} as never,
        environment: {},
      });
      yield* client.request("thread/start", { config: { "mcp_servers.user.enabled": true } });
      assert.deepInclude(sent.at(-1)?.params as object, {
        baseInstructions: "You are the host.",
        config: {},
        environments: [],
        isolatedDynamicTools: true,
        dynamicTools: [{ type: "function", ...tool }],
      });

      const params = { threadId: "native" };
      const refused = [
        Effect.suspend(() => client.request("thread/resume", params)),
        Effect.suspend(() => client.request("thread/fork", params)),
        Effect.suspend(() => client.raw.request("thread/resume", params)),
      ];
      for (const request of refused) assert.isTrue(Exit.isFailure(yield* Effect.exit(request)));
      assert.lengthOf(sent, 1);
    }).pipe(Effect.provide(ChatOnly.layerCodex(host).pipe(Layer.provide(fake.factoryLayer))));
  }).pipe(Effect.scoped),
);

it.effect.each([
  ...(!windowsHost && symlinksSupported ? (["symlink"] as const) : []),
  "hardlink",
  "copy",
] as const)("restricts Antigravity chats and shares sign-in by %s", (mode) =>
  Effect.gen(function* () {
    const windows = mode !== "symlink";
    const spawned: Array<ChildProcess.StandardCommand["args"]> = [];
    const spawner = Layer.succeed(
      ChildProcessSpawner.ChildProcessSpawner,
      ChildProcessSpawner.make((command) => {
        if (command._tag === "StandardCommand") spawned.push(command.args);
        return Effect.succeed(
          ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(1),
            exitCode: Effect.never,
            exitStatus: Effect.never,
            isRunning: Effect.succeed(true),
            kill: () => Effect.void,
            unref: Effect.succeed(Effect.void),
            stdin: Sink.drain,
            stdout: Stream.empty,
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          }),
        );
      }),
    );
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const profile = yield* fs.makeTempDirectoryScoped();
    const host = {
      get: () => assert.fail("The fake CLI never opens a chat"),
      chatOf: () => assert.fail("The fake CLI never opens a chat"),
    };
    const servers = path.join(yield* fs.makeTempDirectoryScoped(), "mcp_config.json");
    const profileServers = path.join(profile, "config", "mcp_config.json");
    if (mode !== "hardlink") {
      yield* fs.writeFileString(servers, "the user's own");
      yield* fs.makeDirectory(path.dirname(profileServers));
      if (windows) yield* fs.copyFile(servers, profileServers);
      else yield* fs.symlink(servers, profileServers);
    }
    const home = path.join(profile, "agent-core");
    const data = "antigravity-acp";
    const tokenFileName = "antigravity-oauth-token";
    const token = path.join(home, data, tokenFileName);
    const source = path.join(profile, data, tokenFileName);
    const stale = path.join(home, data, "acp_token.json");
    yield* fs.makeDirectory(path.dirname(source));
    yield* fs.writeFileString(source, "current");
    if (windows) {
      yield* fs.makeDirectory(path.dirname(token), { recursive: true });
      yield* fs.writeFileString(token, "stale");
      yield* fs.writeFileString(stale, "expired");
    }

    const chatFileSystem =
      mode === "copy"
        ? FileSystem.FileSystem.of({
            ...fs,
            link: () =>
              Effect.fail(
                PlatformError.systemError({
                  _tag: "Unknown",
                  module: "FileSystem",
                  method: "link",
                  cause: { code: "EXDEV" },
                }),
              ),
          })
        : fs;

    // A resumed chat looks for its hooks where it started, so a restart must not move them.
    yield* Effect.gen(function* () {
      const { spawn } = yield* ChildProcessSpawner.ChildProcessSpawner;
      if (mode === "hardlink") {
        const shim = ChildProcess.make("agy.cmd", [], {
          env: { BROWSER: ANTIGRAVITY_AUTH_BROWSER_MARKER },
          shell: true,
        });
        const denied = yield* Effect.flip(spawn(shim));
        assert.include(denied.message, "Install agy.exe on PATH");
      }
      const command = ChildProcess.make("agy", ["acp", "--gemini-dir", profile]);
      yield* spawn(command);
      yield* spawn(command);
    }).pipe(
      Effect.provide(
        ChatOnly.layerAntigravity(host).pipe(
          Layer.provide(Layer.succeed(FileSystem.FileSystem, chatFileSystem)),
          Layer.provide(spawner),
        ),
      ),
      Effect.provideService(HostProcess.Platform, windows ? "win32" : "linux"),
    );
    assert.lengthOf(spawned, 2);
    assert.deepEqual(spawned[0], spawned[1]);
    assert.deepEqual(spawned[0], ["acp", "--gemini-dir", home, "--agent", "chat"]);

    const config = path.join(home, "config");
    const hooks = JSON.parse(yield* fs.readFileString(path.join(config, "hooks.json")));
    const refused = new RegExp(hooks.chat.PreToolUse[0].matcher);
    assert.notMatch("mcp_t3-code_search", refused);
    for (const name of ["search_web", "run_command", "mcp_other_search", "mcp_t3-codex_search"]) {
      assert.match(name, refused);
    }
    if (windows) {
      const command = hooks.chat.PreToolUse[0].hooks[0].command;
      assert.equal(command, "type deny.json");
      const denial =
        windowsHost && mode === "hardlink"
          ? yield* (yield* ChildProcessSpawner.ChildProcessSpawner).string(
              ChildProcess.make("cmd.exe", ["/d", "/c", command], { cwd: config }),
            )
          : yield* fs.readFileString(path.join(config, "deny.json"));
      assert.equal(JSON.parse(denial).decision, "deny");
    }

    const settings = JSON.parse(yield* fs.readFileString(path.join(home, data, "settings.json")));
    assert.notProperty(settings, "permissions");
    assert.equal(yield* fs.readFileString(token), "current");
    if (windows) {
      assert.isFalse(yield* Effect.isSuccess(fs.readLink(token)));
      assert.isFalse(yield* fs.exists(stale));
      yield* fs.writeFileString(source, "updated");
      assert.equal(yield* fs.readFileString(token), mode === "copy" ? "current" : "updated");
    } else {
      assert.equal(yield* fs.readLink(token), path.join("..", "..", data, tokenFileName));
    }
    if (mode === "hardlink") {
      assert.isFalse(yield* fs.exists(profileServers));
    } else {
      assert.equal(yield* fs.readFileString(servers), "the user's own");
      assert.equal(yield* fs.readFileString(profileServers), '{"mcpServers":{}}\n');
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("finds the Antigravity browser helper beside a Windows program", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const install = yield* fs.makeTempDirectoryScoped();
    const directory = path.join(install, "antigravity-node");
    const prepare = ChatOnly.prepareAntigravityNode(path.join(install, "state")).pipe(
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.provideService(HostProcess.ExecutablePath, path.join(install, "agent-core.exe")),
    );
    assert.isUndefined(yield* prepare);
    yield* fs.makeDirectory(directory);
    yield* fs.writeFileString(path.join(directory, "node.exe"), "");
    assert.equal(yield* prepare, directory);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("writes the Antigravity browser helper on POSIX", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped();
    const directory = yield* ChatOnly.prepareAntigravityNode(baseDir).pipe(
      Effect.provideService(HostProcess.Platform, "linux"),
    );
    assert.equal(directory, path.join(baseDir, "antigravity-node"));
    const info = yield* fs.stat(path.join(baseDir, "antigravity-node", "node"));
    // Windows file systems keep no execute bits.
    if (!windowsHost) assert.equal(info.mode & 0o777, 0o755);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
