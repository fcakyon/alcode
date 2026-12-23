import { assert, it } from "@effect/vitest";
import { ProviderInstanceId, ProviderSessionId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";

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
