import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as CodexAdapterSupport from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as CodexFakeClient from "../orchestration-v2/Adapters/CodexFakeClient.ts";
import * as ChatOnly from "./chatOnly.ts";
import * as HostTools from "./hostTools.ts";

const threadId = ThreadId.make("chat");
const tool = { name: "search", description: "Search", inputSchema: { type: "object" } };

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

it.effect("starts every Antigravity chat behind the same refusal of all but the host's tools", () =>
  Effect.gen(function* () {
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
    const profile = yield* fs.makeTempDirectoryScoped();
    const host = yield* Effect.promise(() => HostTools.listen(() => {}));
    const servers = `${yield* fs.makeTempDirectoryScoped()}/mcp_config.json`;
    yield* fs.writeFileString(servers, "the user's own");
    yield* fs.makeDirectory(`${profile}/config`);
    yield* fs.symlink(servers, `${profile}/config/mcp_config.json`);

    // A resumed chat looks for its hooks where it started, so a restart must not move them.
    yield* Effect.gen(function* () {
      const { spawn } = yield* ChildProcessSpawner.ChildProcessSpawner;
      const command = ChildProcess.make("agy", ["acp", "--gemini-dir", profile]);
      yield* spawn(command);
      yield* spawn(command);
    }).pipe(Effect.provide(ChatOnly.layerAntigravity(host).pipe(Layer.provide(spawner))));
    assert.lengthOf(spawned, 2);
    assert.deepEqual(spawned[0], spawned[1]);
    const [, , home, ...agent] = spawned[0]!;
    assert.deepEqual(agent, ["--agent", "chat"]);

    const hooks = JSON.parse(yield* fs.readFileString(`${home}/config/hooks.json`));
    const refused = new RegExp(hooks.chat.PreToolUse[0].matcher);
    assert.notMatch("mcp_t3-code_search", refused);
    for (const name of ["search_web", "run_command", "mcp_other_search", "mcp_t3-codex_search"]) {
      assert.match(name, refused);
    }

    const settings = JSON.parse(yield* fs.readFileString(`${home}/antigravity-acp/settings.json`));
    assert.notProperty(settings, "permissions");
    const token = `${home}/antigravity-acp/antigravity-oauth-token`;
    assert.equal(yield* fs.readLink(token), "../../antigravity-acp/antigravity-oauth-token");
    assert.equal(yield* fs.readFileString(servers), "the user's own");
    assert.include(yield* fs.readFileString(`${profile}/config/mcp_config.json`), "{}");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
