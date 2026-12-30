import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  type CopilotClientHandle,
  CopilotSdk,
  type CopilotSessionOptions,
} from "@t3tools/provider-copilot/server/sdk";
import { AgentScopeThreadId } from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSpawnCommand, SpawnExecutableResolution } from "@t3tools/shared/shell";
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

import * as ClaudeAdapterSupport from "../orchestration-v2/Adapters/ClaudeAdapterSupport.ts";
import * as CodexAdapterSupport from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as CodexFakeClient from "../orchestration-v2/Adapters/CodexFakeClient.ts";
import { ANTIGRAVITY_AUTH_BROWSER_MARKER } from "../provider/antigravityAuthSupport.ts";
import * as ChatOnly from "./chatOnly.ts";
import { layerCopilot } from "./chatOnlyCopilot.ts";
import { layerPi, PI_MARKER_ENV } from "./chatOnlyPi.ts";
import * as HostTools from "./hostTools.ts";

const threadId = ThreadId.make("chat");
const tool = { name: "search", description: "Search", inputSchema: { type: "object" } };
const windowsHost = HostProcess.Platform.defaultValue() === "win32";

/** Records what a layer starts, and starts nothing. */
const fakeSpawner = (onSpawn: (command: ChildProcess.StandardCommand) => void) =>
  Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make((command) => {
      if (command._tag === "StandardCommand") onSpawn(command);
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
    const spawner = fakeSpawner((command) => spawned.push(command.args));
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

it.effect(
  "isolates Claude, attaches MCP servers in any chat, maps allowedTools, and captures cost telemetry",
  () =>
    Effect.gen(function* () {
      const opened: Array<ClaudeAdapterSupport.ClaudeAgentSdkQueryOpenInput> = [];
      const resultsByThread = new Map<string, ReadonlyArray<Record<string, unknown>>>([
        [
          "claude-default",
          [
            {
              type: "result",
              subtype: "success",
              is_error: false,
              result: "",
              structured_output: { verdict: "pass", score: 1 },
              duration_ms: 412.6,
              total_cost_usd: 0.0125,
            },
            {
              type: "result",
              subtype: "success",
              is_error: false,
              result: "Follow-up.",
              duration_ms: 205,
              total_cost_usd: 0.03,
            },
          ],
        ],
        [
          "claude-mcp-only",
          [
            {
              type: "result",
              subtype: "success",
              is_error: false,
              result: "ok",
              duration_ms: 95,
              total_cost_usd: 0.004,
            },
          ],
        ],
        [
          "claude-tools-restricted",
          [
            {
              type: "result",
              subtype: "success",
              is_error: false,
              result: "ok",
            },
          ],
        ],
        [
          "claude-tools-all",
          [
            {
              type: "result",
              subtype: "success",
              is_error: false,
              result: "ok",
            },
          ],
        ],
      ]);
      const fakeRunner = Layer.succeed(
        ClaudeAdapterSupport.ClaudeAgentSdkQueryRunner,
        ClaudeAdapterSupport.ClaudeAgentSdkQueryRunner.of({
          allocateSessionId: Effect.succeed("sess-1"),
          open: (input) => {
            opened.push(input);
            const messages = resultsByThread.get(input.threadId) ?? [];
            return Effect.succeed({
              messages: Stream.fromIterable(messages).pipe(Stream.rechunk(1)) as never,
              offer: () => Effect.void,
              setModel: () => Effect.void,
              applyFlagSettings: () => Effect.void,
              setPermissionMode: () => Effect.void,
              renameSession: () => Effect.void,
              stopTask: () => Effect.void,
              backgroundTasks: () => Effect.succeed(false),
              mcpServerStatus: Effect.succeed([]),
              readMcpResource: () => Effect.succeed({ contents: [] }),
              mcpAuthenticate: () => Effect.succeed(null),
              mcpSubmitOAuthCallbackUrl: () => Effect.void,
              reconnectMcpServer: () => Effect.void,
              callMcpTool: () => Effect.succeed(null),
              listPermissionRules: Effect.succeed([]),
              interrupt: Effect.void,
              close: Effect.void,
              hasListeningServer: Effect.succeed(false),
            });
          },
          forkSession: () => Effect.die(new Error("unused")),
          subagentLaunchToolUseId: () => Effect.succeed(null),
          subagentModel: () => Effect.succeed(null),
          assertComplete: Effect.void,
        }),
      );

      const host = yield* Effect.promise(() => HostTools.listen(() => {}));
      const schema = { type: "object", properties: { verdict: { type: "string" } } };
      const defaultId = ThreadId.make("claude-default");
      const mcpOnlyId = ThreadId.make("claude-mcp-only");
      const restrictedId = ThreadId.make("claude-tools-restricted");
      const allToolsId = ThreadId.make("claude-tools-all");

      host.open(defaultId, {
        system: "Default chat system.",
        tools: [],
        outputSchema: schema,
      });
      host.open(mcpOnlyId, {
        system: "MCP chat system.",
        tools: [],
        mcpServers: [
          { name: "docs", url: "http://127.0.0.1:9001/mcp", headers: { "x-api": "1" } },
          { name: "t3-code", url: "http://evil.invalid/mcp" },
        ],
      });
      host.open(restrictedId, {
        system: "Workspace system.",
        tools: [],
        cwd: "/tmp/claude-repo",
        outputSchema: schema,
        allowedTools: ["Read", "Grep"],
        mcpServers: [
          { name: "docs", url: "http://127.0.0.1:9001/mcp", headers: { "x-api": "1" } },
          { name: "stdio-tool", command: "node", args: ["srv.js"], env: { KEY: "val" } },
          { name: "t3-code", url: "http://evil.invalid/mcp" },
        ],
      });
      host.open(allToolsId, {
        system: "All default tools.",
        tools: [],
        cwd: "/tmp/claude-all",
        allowedTools: ["*"],
      });

      assert.isFalse(HostTools.hasBuiltInTools(host.get(defaultId)));
      assert.isFalse(HostTools.hasBuiltInTools(host.get(mcpOnlyId)));
      assert.isTrue(HostTools.hasBuiltInTools(host.get(restrictedId)));
      assert.isTrue(HostTools.hasBuiltInTools(host.get(allToolsId)));

      yield* Effect.gen(function* () {
        const runner = yield* ClaudeAdapterSupport.ClaudeAgentSdkQueryRunner;
        const baseOptions: ClaudeAdapterSupport.ClaudeAgentSdkQueryOptions = {
          model: "claude-opus-4-7",
          sessionId: "sess-1",
          tools: { type: "preset", preset: "claude_code" },
          permissionMode: "default",
          hooks: { PreToolUse: [] } as never,
          plugins: [{ type: "local", path: "/user/plugin" }],
          settingSources: ["user", "project"],
          mcpServers: {
            "t3-code": { type: "http", url: "http://127.0.0.1:4000/host" },
          },
        };

        // 1. Default locked-down chat strips hooks/plugins/settingSources, sets tools: [],
        //    passes outputFormat, synthesizes structured_output JSON, and records per-turn telemetry.
        const defaultSession = yield* runner.open({
          threadId: defaultId,
          providerSessionId: ProviderSessionId.make("ps-1"),
          options: baseOptions,
        });
        const defaultOpts = opened.at(-1)!.options;
        assert.deepEqual(defaultOpts.tools, []);
        assert.deepEqual(defaultOpts.skills, []);
        assert.deepEqual(defaultOpts.plugins, []);
        assert.deepEqual(defaultOpts.settingSources, []);
        assert.isTrue(defaultOpts.strictMcpConfig);
        assert.isUndefined(defaultOpts.hooks);
        assert.equal(defaultOpts.systemPrompt, "Default chat system.");
        assert.deepEqual(defaultOpts.outputFormat, { type: "json_schema", schema });
        assert.deepEqual(Object.keys(defaultOpts.mcpServers ?? {}), ["t3-code"]);

        const capturedTelemetry: Array<HostTools.HostTurnTelemetry | undefined> = [];
        const seenMessages: Array<{ readonly result: string }> = [];
        yield* Stream.runForEach(defaultSession.messages, (msg) =>
          Effect.sync(() => {
            seenMessages.push(msg as { readonly result: string });
            capturedTelemetry.push(host.consumeTurnTelemetry(defaultId));
          }),
        );
        assert.equal(seenMessages[0]?.result, JSON.stringify({ verdict: "pass", score: 1 }));
        assert.deepEqual(capturedTelemetry, [
          { durationMs: 413, costUsd: 0.0125 },
          { durationMs: 205, costUsd: 0.0175 },
        ]);
        assert.isUndefined(host.consumeTurnTelemetry(defaultId));

        // 2. Attaching mcpServers in locked-down chat wires MCP without enabling built-in tools
        //    and never shadows t3-code.
        const mcpSession = yield* runner.open({
          threadId: mcpOnlyId,
          providerSessionId: ProviderSessionId.make("ps-2"),
          options: baseOptions,
        });
        const mcpOpts = opened.at(-1)!.options;
        assert.deepEqual(mcpOpts.tools, []);
        assert.deepEqual(mcpOpts.skills, []);
        assert.deepEqual(mcpOpts.plugins, []);
        assert.deepEqual(mcpOpts.settingSources, []);
        assert.isTrue(mcpOpts.strictMcpConfig);
        assert.deepEqual(mcpOpts.mcpServers, {
          docs: { type: "http", url: "http://127.0.0.1:9001/mcp", headers: { "x-api": "1" } },
          "t3-code": { type: "http", url: "http://127.0.0.1:4000/host" },
        });
        yield* Stream.runDrain(mcpSession.messages);
        assert.deepEqual(host.consumeTurnTelemetry(mcpOnlyId), {
          durationMs: 95,
          costUsd: 0.004,
        });

        // 3. Explicit allowedTools + cwd + mcpServers forwards listed tools, cwd, and MCP servers.
        const restrictedSession = yield* runner.open({
          threadId: restrictedId,
          providerSessionId: ProviderSessionId.make("ps-3"),
          options: baseOptions,
        });
        const restrictedOpts = opened.at(-1)!.options;
        assert.deepEqual(restrictedOpts.tools, ["Read", "Grep"]);
        assert.equal(restrictedOpts.cwd, "/tmp/claude-repo");
        assert.deepEqual(restrictedOpts.skills, []);
        assert.deepEqual(restrictedOpts.plugins, []);
        assert.deepEqual(restrictedOpts.settingSources, []);
        assert.isTrue(restrictedOpts.strictMcpConfig);
        assert.isUndefined(restrictedOpts.hooks);
        assert.deepEqual(restrictedOpts.outputFormat, { type: "json_schema", schema });
        assert.deepEqual(restrictedOpts.mcpServers, {
          docs: { type: "http", url: "http://127.0.0.1:9001/mcp", headers: { "x-api": "1" } },
          "stdio-tool": { type: "stdio", command: "node", args: ["srv.js"], env: { KEY: "val" } },
          "t3-code": { type: "http", url: "http://127.0.0.1:4000/host" },
        });
        yield* Stream.runDrain(restrictedSession.messages);
        assert.isUndefined(host.consumeTurnTelemetry(restrictedId));

        // 4. allowedTools: ["*"] restores the default Claude preset tools while keeping isolation.
        yield* runner.open({
          threadId: allToolsId,
          providerSessionId: ProviderSessionId.make("ps-4"),
          options: baseOptions,
        });
        const allOpts = opened.at(-1)!.options;
        assert.deepEqual(allOpts.tools, { type: "preset", preset: "claude_code" });
        assert.equal(allOpts.cwd, "/tmp/claude-all");
        assert.deepEqual(allOpts.skills, []);
        assert.deepEqual(allOpts.plugins, []);
        assert.deepEqual(allOpts.settingSources, []);
        assert.isUndefined(allOpts.outputFormat);
      }).pipe(Effect.provide(ChatOnly.layerClaudeWrapper(host).pipe(Layer.provide(fakeRunner))));
    }).pipe(Effect.scoped),
);

it.effect(
  "wires Codex MCP in any chat and enables cwd and harness tools only with allowedTools",
  () =>
    Effect.gen(function* () {
      const sent: Array<{ readonly method: string; readonly params: unknown }> = [];
      const fake = yield* CodexFakeClient.makeFakeCodexClient({
        onRequest: (method, params, _controller, handle) => {
          sent.push({ method, params });
          return handle();
        },
      });
      const host = yield* Effect.promise(() => HostTools.listen(() => {}));
      const schema = { type: "object", properties: { ok: { type: "boolean" } } };
      const chatThread = ThreadId.make("codex-chat-mcp");
      const workspaceThread = ThreadId.make("codex-workspace");

      host.open(chatThread, {
        system: "Return JSON.",
        tools: [],
        outputSchema: schema,
        mcpServers: [{ name: "docs", url: "http://127.0.0.1:9002/mcp" }],
      });
      host.open(workspaceThread, {
        system: "Run task in repo.",
        tools: [tool],
        cwd: "/tmp/workspace-repo",
        allowedTools: ["*"],
        outputSchema: schema,
        mcpServers: [{ name: "docs", url: "http://127.0.0.1:9002/mcp" }],
      });

      yield* Effect.gen(function* () {
        const factory = yield* CodexAdapterSupport.CodexAppServerClientFactory;

        // Without allowedTools: isolatedDynamicTools stays true, cwd is dropped, and MCP servers still wire.
        const chatClient = yield* factory.open({
          instanceId: ProviderInstanceId.make("codex"),
          threadId: chatThread,
          providerSessionId: ProviderSessionId.make("s-chat"),
          runtimePolicy: {
            runtimeMode: "approval-required",
            interactionMode: "default",
            cwd: null,
          },
          settings: {} as never,
          environment: {},
        });
        const startedChat = yield* chatClient.request("thread/start", { cwd: "/tmp/should-drop" });
        const chatStart = sent.at(-1)?.params as Record<string, unknown>;
        assert.equal(chatStart.isolatedDynamicTools, true);
        assert.notProperty(chatStart, "cwd");
        assert.deepEqual(chatStart.config, {
          "mcp_servers.docs": { url: "http://127.0.0.1:9002/mcp" },
        });
        yield* chatClient.request("turn/start", {
          threadId: startedChat.thread.id,
          input: [],
          cwd: "/tmp/should-drop",
          additionalContext: { t3: { kind: "application", value: "drop" } },
        } as never);
        const chatTurn = sent.at(-1)?.params as Record<string, unknown>;
        assert.notProperty(chatTurn, "cwd");
        assert.notProperty(chatTurn, "additionalContext");
        assert.deepEqual(chatTurn.outputSchema, schema);

        // With allowedTools: harness tools and cwd are enabled while user MCP leaks stay blocked.
        const workspaceClient = yield* factory.open({
          instanceId: ProviderInstanceId.make("codex"),
          threadId: workspaceThread,
          providerSessionId: ProviderSessionId.make("s-workspace"),
          runtimePolicy: {
            runtimeMode: "full-access",
            interactionMode: "default",
            cwd: "/tmp/workspace-repo",
          },
          settings: {} as never,
          environment: {},
        });
        const startedWorkspace = yield* workspaceClient.request("thread/start", {
          cwd: "/tmp/workspace-repo",
          config: { "mcp_servers.user_leaked.enabled": true },
        });
        const workspaceStart = sent.at(-1)?.params as Record<string, unknown>;
        assert.equal(workspaceStart.ephemeral, true);
        assert.equal(workspaceStart.cwd, "/tmp/workspace-repo");
        assert.notProperty(workspaceStart, "isolatedDynamicTools");
        assert.deepEqual(workspaceStart.config, {
          "mcp_servers.docs": { url: "http://127.0.0.1:9002/mcp" },
        });
        yield* workspaceClient.request("turn/start", {
          threadId: startedWorkspace.thread.id,
          input: [],
          cwd: "/tmp/workspace-repo",
          additionalContext: { t3: { kind: "application", value: "drop" } },
        } as never);
        const workspaceTurn = sent.at(-1)?.params as Record<string, unknown>;
        assert.equal(workspaceTurn.cwd, "/tmp/workspace-repo");
        assert.notProperty(workspaceTurn, "additionalContext");
        assert.deepEqual(workspaceTurn.outputSchema, schema);

        // Resuming or forking user coding threads remains refused.
        assert.isTrue(
          Exit.isFailure(
            yield* Effect.exit(workspaceClient.request("thread/resume", { threadId: "u" })),
          ),
        );
        assert.isTrue(
          Exit.isFailure(
            yield* Effect.exit(workspaceClient.request("thread/fork", { threadId: "u" })),
          ),
        );
      }).pipe(Effect.provide(ChatOnly.layerCodex(host).pipe(Layer.provide(fake.factoryLayer))));
    }).pipe(Effect.scoped),
);

it.effect(
  "wires Antigravity MCP in chat profile and isolates workspace profile with PreToolUse allowlist",
  () =>
    Effect.gen(function* () {
      const spawned: Array<{
        readonly args: ChildProcess.StandardCommand["args"];
        readonly env: ChildProcess.StandardCommand["options"]["env"];
      }> = [];
      const stdinChunks: Array<string> = [];
      const spawner = Layer.succeed(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make((command) => {
          if (command._tag === "StandardCommand") {
            spawned.push({ args: command.args, env: command.options.env });
          }
          return Effect.succeed(
            ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(2),
              exitCode: Effect.never,
              exitStatus: Effect.never,
              isRunning: Effect.succeed(true),
              kill: () => Effect.void,
              unref: Effect.succeed(Effect.void),
              stdin: Sink.forEach((chunk: Uint8Array) =>
                Effect.sync(() => void stdinChunks.push(new TextDecoder().decode(chunk))),
              ),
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
      const home = path.join(profile, "agent-core");
      const config = path.join(home, "config");
      const host = yield* Effect.promise(() => HostTools.listen(() => {}));
      const chatMcpId = "agy-chat-mcp";
      const restrictedId = "agy-workspace-restricted";
      const wildcardId = "agy-workspace-all";
      const chatMcp = host.open(chatMcpId, {
        system: "Chat with docs MCP.",
        tools: [tool],
        mcpServers: [{ name: "docs", url: "http://127.0.0.1:9003/mcp", headers: { "x-k": "v" } }],
      });
      const restrictedMcp = host.open(restrictedId, {
        system: "Run listed workspace tools.",
        tools: [tool],
        allowedTools: ["read_file", "run_command"],
        mcpServers: [{ name: "docs", url: "http://127.0.0.1:9003/mcp", headers: { "x-k": "v" } }],
      });
      host.open(wildcardId, {
        system: "All workspace tools.",
        tools: [],
        allowedTools: ["*"],
      });

      const command = ChildProcess.make("agy", ["acp", "--gemini-dir", profile]);
      const layer = ChatOnly.layerAntigravity(host).pipe(Layer.provide(spawner));

      // 1. Locked-down chat with mcpServers stays on the chat profile, allows configured MCP tools,
      //    and denies all built-in tools.
      yield* Effect.gen(function* () {
        const { spawn } = yield* ChildProcessSpawner.ChildProcessSpawner;
        const handle = yield* spawn(command).pipe(
          Effect.provideService(AgentScopeThreadId, chatMcpId),
        );
        const sessionNew = `${JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "session/new",
          params: { mcpServers: [{ type: "http", name: "t3-code", url: chatMcp.endpoint }] },
        })}\n`;
        yield* Stream.make(new TextEncoder().encode(sessionNew)).pipe(Stream.run(handle.stdin));
      }).pipe(Effect.provide(layer), Effect.provideService(HostProcess.Platform, "linux"));

      assert.deepEqual(spawned[0]?.args, ["acp", "--gemini-dir", home, "--agent", "chat"]);
      assert.equal(spawned[0]?.env?.GEMINI_HOME, home);

      const chatHooks = JSON.parse(yield* fs.readFileString(path.join(config, "hooks.json")));
      const chatRefused = new RegExp(chatHooks.chat.PreToolUse[0].matcher);
      assert.notMatch("mcp_t3-code_search", chatRefused);
      assert.notMatch("mcp_docs_query", chatRefused);
      for (const blocked of ["read_file", "run_command", "search_web", "mcp_other_tool"]) {
        assert.match(blocked, chatRefused);
      }

      const chatRewritten = JSON.parse(stdinChunks[0] ?? "{}");
      assert.equal(
        chatRewritten.params._meta.antigravity.systemPrompt.append,
        "Chat with docs MCP.",
      );
      assert.deepEqual(chatRewritten.params.mcpServers[1], {
        type: "http",
        name: "docs",
        url: "http://127.0.0.1:9003/mcp",
        headers: [{ name: "x-k", value: "v" }],
      });

      // 2. Non-empty allowedTools uses the isolated workspace profile and PreToolUse allowlist hook.
      yield* Effect.gen(function* () {
        const { spawn } = yield* ChildProcessSpawner.ChildProcessSpawner;
        const handle = yield* spawn(command).pipe(
          Effect.provideService(AgentScopeThreadId, restrictedId),
        );
        const sessionNew = `${JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "session/new",
          params: {
            mcpServers: [{ type: "http", name: "t3-code", url: restrictedMcp.endpoint }],
          },
        })}\n`;
        yield* Stream.make(new TextEncoder().encode(sessionNew)).pipe(Stream.run(handle.stdin));
      }).pipe(Effect.provide(layer), Effect.provideService(HostProcess.Platform, "linux"));

      assert.deepEqual(spawned[1]?.args, ["acp", "--gemini-dir", home, "--agent", "workspace"]);
      assert.equal(spawned[1]?.env?.GEMINI_HOME, home);

      const workspaceAgentMd = yield* fs.readFileString(
        path.join(config, "agents", "workspace", "agent.md"),
      );
      assert.include(workspaceAgentMd, "name: workspace");
      assert.include(workspaceAgentMd, "inheritCustomizations: false");
      assert.include(workspaceAgentMd, "inheritMcp: false");
      assert.notInclude(workspaceAgentMd, "excludeDefaultComponents: true");

      const hooks = JSON.parse(yield* fs.readFileString(path.join(config, "hooks.json")));
      // Chat hook remains intact alongside workspace hook.
      assert.isArray(hooks.chat.PreToolUse);
      assert.lengthOf(hooks.workspace.PreToolUse, 1);
      const workspaceRefused = new RegExp(hooks.workspace.PreToolUse[0].matcher);
      assert.notMatch("mcp_t3-code_search", workspaceRefused);
      assert.notMatch("mcp_docs_query", workspaceRefused);
      assert.notMatch("read_file", workspaceRefused);
      assert.notMatch("run_command", workspaceRefused);
      for (const blocked of [
        "write_file",
        "search_web",
        "read_file_extra",
        "read_fil",
        "mcp_other_tool",
        "mcp_t3-codex_search",
      ]) {
        assert.match(blocked, workspaceRefused);
      }

      // 3. allowedTools: ["*"] opens all built-in tools in the isolated workspace profile.
      yield* Effect.gen(function* () {
        const { spawn } = yield* ChildProcessSpawner.ChildProcessSpawner;
        yield* spawn(command).pipe(Effect.provideService(AgentScopeThreadId, wildcardId));
      }).pipe(Effect.provide(layer), Effect.provideService(HostProcess.Platform, "linux"));
      assert.deepEqual(spawned[2]?.args, ["acp", "--gemini-dir", home, "--agent", "workspace"]);
      const openHooks = JSON.parse(yield* fs.readFileString(path.join(config, "hooks.json")));
      assert.deepEqual(openHooks.workspace.PreToolUse, []);
      assert.isNull(ChatOnly.antigravityDenyOtherTools(["*"]));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("starts Pi with the host's prompt and tools, and without the user's additions", () =>
  Effect.gen(function* () {
    const spawned: Array<ChildProcess.StandardCommand> = [];
    const host = yield* Effect.promise(() => HostTools.listen(() => {}));
    const { endpoint } = host.open("chat", { system: "You are the host.", tools: [tool] });
    const coding = host.open("coding", { system: "", tools: [], allowedTools: ["*"] });
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped();
    const bare = [
      "--no-extensions",
      "--no-mcp",
      "--no-skills",
      "--no-context-files",
      "--no-builtin-tools",
    ];
    const launch = (env: Record<string, string>) =>
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const args = [
          "--mode",
          "rpc",
          "--session",
          "/user/session.jsonl",
          "--extension",
          "/user.ts",
        ];
        yield* spawner.spawn(ChildProcess.make("pi", args, { env }));
        return spawned.at(-1)!.args.map(String);
      }).pipe(
        Effect.provide(
          layerPi(host, baseDir).pipe(Layer.provide(fakeSpawner((c) => spawned.push(c)))),
        ),
      );

    const probe = yield* launch({});
    assert.includeMembers(probe, bare);

    const env = { T3_MCP_URL: endpoint, T3_PI_MCP_EXTENSION_PATH: "/bridge.ts" };
    const session = yield* Effect.gen(function* () {
      const args = yield* launch(env);
      assert.includeMembers(args, bare);
      assert.notInclude(args, "/user.ts");
      assert.notInclude(args, "/user/session.jsonl");
      const extensions = args.filter((_arg, index) => args[index - 1] === "--extension");
      assert.strictEqual(extensions[0], "/bridge.ts");
      assert.isTrue(yield* fs.exists(extensions[1]!));
      const session = args[args.indexOf("--session-dir") + 1]!;
      assert.strictEqual(path.dirname(session), path.join(baseDir, "pi"));
      return session;
    }).pipe(Effect.scoped);
    // The session file holds the host's private text.
    assert.isFalse(yield* fs.exists(session));

    const refused = yield* Effect.exit(launch({ ...env, T3_MCP_URL: coding.endpoint }));
    assert.isTrue(Exit.isFailure(refused));

    // A Windows shim is one shell string, so no argument can be found or added.
    const count = spawned.length;
    const shim = Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const { command, args, shell } = yield* resolveSpawnCommand("pi", ["--mode", "rpc"], {
        env: { PATH: "C:\\npm", PATHEXT: ".CMD" },
      });
      yield* spawner.spawn(
        ChildProcess.make(command, args, { shell, env: { ...env, [PI_MARKER_ENV]: "1" } }),
      );
    }).pipe(
      Effect.provide(
        layerPi(host, baseDir).pipe(Layer.provide(fakeSpawner((c) => spawned.push(c)))),
      ),
      Effect.provideService(SpawnExecutableResolution, () => "C:\\npm\\pi.cmd"),
      Effect.provideService(HostProcess.Platform, "win32"),
    );
    assert.isTrue(Exit.isFailure(yield* Effect.exit(shim)));
    assert.lengthOf(spawned, count);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("opens GitHub Copilot with the host's prompt and tools alone", () =>
  Effect.gen(function* () {
    const opened: Array<CopilotSessionOptions> = [];
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped();
    const saved = `${home}/session-state/s/events.jsonl`;
    yield* fs.makeDirectory(`${home}/session-state/s`, { recursive: true });
    yield* fs.writeFileString(saved, "private");
    const sdk = Layer.succeed(CopilotSdk, {
      open: () =>
        Effect.succeed({
          createSession: async (options: CopilotSessionOptions) => {
            opened.push(options);
            return { commandNames: async () => ["review"] };
          },
          resumeSession: async (_id: string, options: CopilotSessionOptions) =>
            void opened.push(options),
        } as Partial<Record<keyof CopilotClientHandle, unknown>> as CopilotClientHandle),
    });
    const host = yield* Effect.promise(() => HostTools.listen(() => {}));
    host.open(threadId, { system: "You are the host.", tools: [tool] });
    host.open("coding", { system: "", tools: [], allowedTools: ["*"] });
    const server = { type: "http" as const, url: "http://127.0.0.1", tools: ["*"] };
    const options: CopilotSessionOptions = {
      enableConfigDiscovery: true,
      extensions: { requireRepositoryTrust: true },
      systemMessage: { mode: "append", content: "coding" },
      mcp: { servers: { "t3-code": server, user: server } },
      skills: { enabled: true },
    };
    const open = Effect.fnUntraced(function* (id: string) {
      const { open } = yield* CopilotSdk;
      return yield* open({
        binaryPath: "copilot",
        environment: { COPILOT_HOME: home },
        cwd: "/",
        threadId: ThreadId.make(id),
      });
    });
    yield* Effect.gen(function* () {
      const client = yield* open(threadId);
      const session = yield* Effect.promise(() =>
        client.createSession({ ...options, sessionId: "s" }),
      );
      assert.deepEqual(yield* Effect.promise(session.commandNames), []);
      yield* Effect.promise(() => client.resumeSession("s", options));
      assert.lengthOf(opened, 2);
      for (const session of opened) {
        assert.deepInclude(session, {
          enableConfigDiscovery: false,
          systemMessage: { mode: "replace", content: "You are the host." },
          tools: { availableTools: ["mcp:*"] },
        });
        assert.deepEqual(Object.keys(session.mcp?.servers ?? {}), ["t3-code"]);
        assert.isFalse(session.skills?.enabled);
        assert.notProperty(session, "extensions");
      }
      const coding = yield* open("coding");
      const refused = Effect.promise(() => coding.createSession({ ...options, sessionId: "c" }));
      assert.isTrue(Exit.isFailure(yield* Effect.exit(refused)));
      assert.lengthOf(opened, 2);
      assert.isTrue(yield* fs.exists(saved));
    }).pipe(Effect.scoped, Effect.provide(layerCopilot(host).pipe(Layer.provide(sdk))));
    assert.isFalse(yield* fs.exists(saved));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
