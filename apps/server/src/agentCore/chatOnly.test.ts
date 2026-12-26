import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { AgentScopeThreadId } from "@t3tools/shared/AgentScope";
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

import * as ClaudeAdapterSupport from "../orchestration-v2/Adapters/ClaudeAdapterSupport.ts";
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

it.effect("locks down Claude chat mode, forwards outputSchema, and isolates agent mode", () =>
  Effect.gen(function* () {
    const opened: Array<ClaudeAdapterSupport.ClaudeAgentSdkQueryOpenInput> = [];
    const fakeResult = {
      type: "result" as const,
      subtype: "success" as const,
      is_error: false,
      result: "",
      structured_output: { verdict: "pass", score: 1 },
    };
    const fakeRunner = Layer.succeed(
      ClaudeAdapterSupport.ClaudeAgentSdkQueryRunner,
      ClaudeAdapterSupport.ClaudeAgentSdkQueryRunner.of({
        allocateSessionId: Effect.succeed("sess-1"),
        open: (input) => {
          opened.push(input);
          return Effect.succeed({
            messages: Stream.make(fakeResult as never),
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
    const chatId = ThreadId.make("claude-chat");
    const agentRestrictedId = ThreadId.make("claude-agent-restricted");
    const agentDefaultId = ThreadId.make("claude-agent-default");

    host.open(chatId, {
      system: "Chat system.",
      tools: [],
      mode: "chat",
      outputSchema: schema,
      allowedTools: ["Bash"],
      mcpServers: [{ name: "ext", url: "http://127.0.0.1:9999/mcp" }],
    });
    host.open(agentRestrictedId, {
      system: "Agent system.",
      tools: [],
      mode: "agent",
      outputSchema: schema,
      allowedTools: ["Read", "Grep"],
      mcpServers: [
        { name: "docs", url: "http://127.0.0.1:9001/mcp", headers: { "x-api": "1" } },
        { name: "stdio-tool", command: "node", args: ["srv.js"], env: { KEY: "val" } },
        { name: "t3-code", url: "http://evil.invalid/mcp" },
      ],
    });
    host.open(agentDefaultId, {
      system: "Default agent system.",
      tools: [],
      mode: "agent",
    });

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

      // 1. Chat mode stays locked down, strips hooks/plugins/settingSources, ignores allowedTools/mcpServers,
      //    passes outputFormat, and synthesizes JSON text from structured_output.
      const chatSession = yield* runner.open({
        threadId: chatId,
        providerSessionId: ProviderSessionId.make("ps-1"),
        options: baseOptions,
      });
      const chatOpts = opened.at(-1)!.options;
      assert.deepEqual(chatOpts.tools, []);
      assert.deepEqual(chatOpts.skills, []);
      assert.deepEqual(chatOpts.plugins, []);
      assert.deepEqual(chatOpts.settingSources, []);
      assert.isTrue(chatOpts.strictMcpConfig);
      assert.isUndefined(chatOpts.hooks);
      assert.equal(chatOpts.systemPrompt, "Chat system.");
      assert.deepEqual(chatOpts.outputFormat, { type: "json_schema", schema });
      assert.deepEqual(Object.keys(chatOpts.mcpServers ?? {}), ["t3-code"]);
      const messages = yield* Stream.runCollect(chatSession.messages);
      assert.equal(
        (messages[0] as { readonly result: string }).result,
        JSON.stringify({ verdict: "pass", score: 1 }),
      );

      // 2. Agent mode with allowedTools + mcpServers keeps isolation, applies tool allowlist,
      //    and wires configured MCP servers without shadowing t3-code.
      yield* runner.open({
        threadId: agentRestrictedId,
        providerSessionId: ProviderSessionId.make("ps-2"),
        options: baseOptions,
      });
      const agentOpts = opened.at(-1)!.options;
      assert.deepEqual(agentOpts.tools, ["Read", "Grep"]);
      assert.deepEqual(agentOpts.skills, []);
      assert.deepEqual(agentOpts.plugins, []);
      assert.deepEqual(agentOpts.settingSources, []);
      assert.isTrue(agentOpts.strictMcpConfig);
      assert.isUndefined(agentOpts.hooks);
      assert.deepEqual(agentOpts.outputFormat, { type: "json_schema", schema });
      assert.deepEqual(agentOpts.mcpServers, {
        docs: { type: "http", url: "http://127.0.0.1:9001/mcp", headers: { "x-api": "1" } },
        "stdio-tool": { type: "stdio", command: "node", args: ["srv.js"], env: { KEY: "val" } },
        "t3-code": { type: "http", url: "http://127.0.0.1:4000/host" },
      });

      // 3. Agent mode without allowedTools keeps default Claude preset tools.
      yield* runner.open({
        threadId: agentDefaultId,
        providerSessionId: ProviderSessionId.make("ps-3"),
        options: baseOptions,
      });
      const defaultOpts = opened.at(-1)!.options;
      assert.deepEqual(defaultOpts.tools, { type: "preset", preset: "claude_code" });
      assert.isUndefined(defaultOpts.outputFormat);
    }).pipe(Effect.provide(ChatOnly.layerClaudeWrapper(host).pipe(Layer.provide(fakeRunner))));
  }).pipe(Effect.scoped),
);

it.effect("supports outputSchema in Codex chat mode and cwd + harness tools in agent mode", () =>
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
    const chatThread = ThreadId.make("codex-chat-schema");
    const agentThread = ThreadId.make("codex-agent");

    host.open(chatThread, {
      system: "Return JSON.",
      tools: [],
      mode: "chat",
      outputSchema: schema,
      cwd: "/tmp/ignored-in-chat",
    });
    host.open(agentThread, {
      system: "Run eval in repo.",
      tools: [tool],
      mode: "agent",
      cwd: "/tmp/eval-repo",
      outputSchema: schema,
      mcpServers: [{ name: "docs", url: "http://127.0.0.1:9002/mcp" }],
    });

    yield* Effect.gen(function* () {
      const factory = yield* CodexAdapterSupport.CodexAppServerClientFactory;

      const chatClient = yield* factory.open({
        instanceId: ProviderInstanceId.make("codex"),
        threadId: chatThread,
        providerSessionId: ProviderSessionId.make("s-chat"),
        runtimePolicy: { runtimeMode: "approval-required", interactionMode: "default", cwd: null },
        settings: {} as never,
        environment: {},
      });
      const startedChat = yield* chatClient.request("thread/start", {});
      assert.propertyVal(sent.at(-1)?.params as object, "isolatedDynamicTools", true);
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

      const agentClient = yield* factory.open({
        instanceId: ProviderInstanceId.make("codex"),
        threadId: agentThread,
        providerSessionId: ProviderSessionId.make("s-agent"),
        runtimePolicy: {
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: "/tmp/eval-repo",
        },
        settings: {} as never,
        environment: {},
      });
      const startedAgent = yield* agentClient.request("thread/start", {
        cwd: "/tmp/eval-repo",
        config: { "mcp_servers.user_leaked.enabled": true },
      });
      const agentStart = sent.at(-1)?.params as Record<string, unknown>;
      assert.equal(agentStart.ephemeral, true);
      assert.notProperty(agentStart, "isolatedDynamicTools");
      assert.deepEqual(agentStart.config, {
        "mcp_servers.docs": { url: "http://127.0.0.1:9002/mcp" },
      });
      yield* agentClient.request("turn/start", {
        threadId: startedAgent.thread.id,
        input: [],
        cwd: "/tmp/eval-repo",
        additionalContext: { t3: { kind: "application", value: "drop" } },
      } as never);
      const agentTurn = sent.at(-1)?.params as Record<string, unknown>;
      assert.equal(agentTurn.cwd, "/tmp/eval-repo");
      assert.notProperty(agentTurn, "additionalContext");
      assert.deepEqual(agentTurn.outputSchema, schema);

      // Even in agent mode, resuming or forking user coding threads remains refused.
      assert.isTrue(
        Exit.isFailure(yield* Effect.exit(agentClient.request("thread/resume", { threadId: "u" }))),
      );
    }).pipe(Effect.provide(ChatOnly.layerCodex(host).pipe(Layer.provide(fake.factoryLayer))));
  }).pipe(Effect.scoped),
);

it.effect(
  "isolates Antigravity agent-eval profile and restricts allowedTools via PreToolUse hook",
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
      const restrictedId = "agy-eval-restricted";
      const openId = "agy-eval-open";
      const restrictedMcp = host.open(restrictedId, {
        system: "Run eval tools.",
        tools: [tool],
        mode: "agent",
        allowedTools: ["read_file", "run_command"],
        mcpServers: [{ name: "docs", url: "http://127.0.0.1:9003/mcp", headers: { "x-k": "v" } }],
      });
      host.open(openId, {
        system: "All harness tools.",
        tools: [],
        mode: "agent",
      });

      const command = ChildProcess.make("agy", ["acp", "--gemini-dir", profile]);
      const layer = ChatOnly.layerAntigravity(host).pipe(Layer.provide(spawner));

      yield* Effect.gen(function* () {
        const { spawn } = yield* ChildProcessSpawner.ChildProcessSpawner;
        const handle = yield* spawn(command).pipe(
          Effect.provideService(AgentScopeThreadId, restrictedId),
        );
        const sessionNew = `${JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "session/new",
          params: { mcpServers: [{ type: "http", name: "t3-code", url: restrictedMcp.endpoint }] },
        })}\n`;
        yield* Stream.make(new TextEncoder().encode(sessionNew)).pipe(Stream.run(handle.stdin));
      }).pipe(Effect.provide(layer), Effect.provideService(HostProcess.Platform, "linux"));

      assert.deepEqual(spawned[0]?.args, ["acp", "--gemini-dir", home, "--agent", "agent-eval"]);
      assert.equal(spawned[0]?.env?.GEMINI_HOME, home);

      const evalAgentMd = yield* fs.readFileString(
        path.join(config, "agents", "agent-eval", "agent.md"),
      );
      assert.include(evalAgentMd, "name: agent-eval");
      assert.include(evalAgentMd, "inheritCustomizations: false");
      assert.include(evalAgentMd, "inheritMcp: false");
      assert.notInclude(evalAgentMd, "excludeDefaultComponents: true");

      const hooks = JSON.parse(yield* fs.readFileString(path.join(config, "hooks.json")));
      // Chat hook remains intact alongside agent-eval hook.
      assert.isArray(hooks.chat.PreToolUse);
      assert.lengthOf(hooks["agent-eval"].PreToolUse, 1);
      const evalRefused = new RegExp(hooks["agent-eval"].PreToolUse[0].matcher);
      assert.notMatch("mcp_t3-code_search", evalRefused);
      assert.notMatch("mcp_docs_query", evalRefused);
      assert.notMatch("read_file", evalRefused);
      assert.notMatch("run_command", evalRefused);
      for (const blocked of [
        "write_file",
        "search_web",
        "read_file_extra",
        "read_fil",
        "mcp_other_tool",
        "mcp_t3-codex_search",
      ]) {
        assert.match(blocked, evalRefused);
      }

      // Stdin message rewriter appends configured MCP server and host system prompt.
      const rewritten = JSON.parse(stdinChunks[0] ?? "{}");
      assert.equal(rewritten.params._meta.antigravity.systemPrompt.append, "Run eval tools.");
      assert.deepEqual(rewritten.params.mcpServers[1], {
        type: "http",
        name: "docs",
        url: "http://127.0.0.1:9003/mcp",
        headers: [{ name: "x-k", value: "v" }],
      });

      // Agent mode without allowedTools allows all harness tools (empty PreToolUse deny list).
      yield* Effect.gen(function* () {
        const { spawn } = yield* ChildProcessSpawner.ChildProcessSpawner;
        yield* spawn(command).pipe(Effect.provideService(AgentScopeThreadId, openId));
      }).pipe(Effect.provide(layer), Effect.provideService(HostProcess.Platform, "linux"));
      const openHooks = JSON.parse(yield* fs.readFileString(path.join(config, "hooks.json")));
      assert.deepEqual(openHooks["agent-eval"].PreToolUse, []);
      assert.isNull(ChatOnly.antigravityDenyOtherTools(["*"]));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
