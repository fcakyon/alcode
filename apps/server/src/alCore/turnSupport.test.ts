import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { resolveAttachmentPath } from "../attachmentStore.ts";
import { type AlCoreEvent, AlCoreRequest } from "./protocol.ts";
import {
  buildDoneEvent,
  buildModelSelection,
  buildStatusEvent,
  cleanupAttachmentPaths,
  extractTurnUsage,
  handleProviderAdapterEvent,
  makeActiveTurnState,
  materializeChatImages,
  projectTurnItem,
  resolveChatRuntimePolicy,
  shouldAutoApproveRuntimeRequest,
} from "./turnSupport.ts";

const decodeRequest = Schema.decodeEffect(Schema.fromJsonString(AlCoreRequest));
const now = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");

const PNG_1X1_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const PNG_1X1_DATA_URL = `data:image/png;base64,${PNG_1X1_BASE64}`;

it.effect("decodes legacy and composable chat requests with backwards compatibility", () =>
  Effect.gen(function* () {
    const legacy = yield* decodeRequest(
      JSON.stringify({
        method: "chat",
        chat: "c1",
        provider: "claude",
        model: "claude-sonnet-4-6",
        system: "Be concise.",
        tools: [],
        text: "Hello",
      }),
    );
    assert.equal(legacy.method, "chat");
    if (legacy.method === "chat") {
      assert.isUndefined(legacy.effort);
      assert.isUndefined(legacy.images);
      assert.isUndefined(legacy.outputSchema);
      assert.isUndefined(legacy.cwd);
      assert.isUndefined(legacy.runtimeMode);
      assert.isUndefined(legacy.allowedTools);
      assert.isUndefined(legacy.mcpServers);
    }

    const extended = yield* decodeRequest(
      JSON.stringify({
        method: "chat",
        chat: "c2",
        provider: "chatgpt",
        model: "gpt-5.4",
        system: "Inspect workspace.",
        tools: [],
        text: "Inspect image and run tests.",
        images: [{ name: "sample.png", mimeType: "image/png", dataUrl: PNG_1X1_DATA_URL }],
        effort: "high",
        outputSchema: { type: "object", properties: { answer: { type: "string" } } },
        cwd: "/tmp/repo",
        runtimeMode: "full-access",
        allowedTools: ["Read", "Bash"],
        mcpServers: [
          {
            name: "docs",
            url: "http://127.0.0.1:9000/mcp",
            headers: { Authorization: "Bearer x" },
          },
          { name: "local", command: "node", args: ["server.js"], env: { FOO: "bar" } },
        ],
      }),
    );
    assert.equal(extended.method, "chat");
    if (extended.method === "chat") {
      assert.equal(extended.effort, "high");
      assert.equal(extended.cwd, "/tmp/repo");
      assert.equal(extended.runtimeMode, "full-access");
      assert.deepEqual(extended.allowedTools, ["Read", "Bash"]);
      assert.lengthOf(extended.images ?? [], 1);
      assert.lengthOf(extended.mcpServers ?? [], 2);
    }

    const invalidRuntimeMode = yield* Effect.exit(
      decodeRequest(
        JSON.stringify({
          method: "chat",
          chat: "c3",
          provider: "claude",
          model: "claude-sonnet-4-6",
          system: "",
          tools: [],
          text: "hi",
          runtimeMode: "invalid",
        }),
      ),
    );
    assert.isTrue(Exit.isFailure(invalidRuntimeMode));
  }),
);

it.effect("builds status event with version, efforts, and defaultEffort per provider", () =>
  Effect.sync(() => {
    const claudeModel: ServerProviderModel = {
      slug: "claude-opus-4-7",
      name: "Claude Opus 4.7",
      isCustom: false,
      isDefault: true,
      capabilities: {
        optionDescriptors: [
          {
            id: "effort",
            label: "Effort",
            type: "select",
            options: [
              { id: "low", label: "Low" },
              { id: "medium", label: "Medium", isDefault: true },
              { id: "high", label: "High" },
              { id: "max", label: "Max" },
              { id: "ultrathink", label: "Ultrathink" },
            ],
            promptInjectedValues: ["ultrathink"],
          },
        ],
      },
    };
    const plainModel: ServerProviderModel = {
      slug: "claude-haiku-4-5",
      name: "Claude Haiku 4.5",
      isCustom: false,
      capabilities: null,
    };

    const status = buildStatusEvent("claude", {
      installed: true,
      version: "2.1.100",
      status: "ready",
      auth: { status: "authenticated", label: "Max", email: "user@example.com" },
      usageLimits: {
        checkedAt: "2026-01-01T00:00:00.000Z",
        windows: [{ id: "5h", kind: "session", label: "5h", usedPercent: 12 }],
      },
      models: [claudeModel, plainModel],
    });
    assert.equal(status.version, "2.1.100");
    assert.deepEqual(status.models[0], {
      id: "claude-opus-4-7",
      name: "Claude Opus 4.7",
      isDefault: true,
      efforts: ["low", "medium", "high", "max"],
      defaultEffort: "medium",
    });
    assert.deepEqual(status.models[1], {
      id: "claude-haiku-4-5",
      name: "Claude Haiku 4.5",
      isDefault: false,
    });

    const account = {
      installed: true,
      version: null,
      auth: { status: "authenticated" },
      models: [{ ...plainModel, subProvider: "anthropic" }],
    } as const;
    const pi = buildStatusEvent("pi", { ...account, status: "ready" });
    assert.isTrue(pi.connected);
    assert.equal(pi.models[0]?.name, "Claude Haiku 4.5 (anthropic)");
    assert.isNull(pi.subscription);
    const subscription = (type: string, label: string) =>
      buildStatusEvent("claude", {
        ...account,
        status: "ready",
        auth: { status: "authenticated", type, label },
      }).subscription;
    assert.isTrue(subscription("max", "Claude Max Subscription"));
    assert.isTrue(subscription("chatgpt", "ChatGPT Plus Subscription"));
    assert.isTrue(subscription("oauth-personal", "Google account"));
    assert.isFalse(subscription("apiKey", "Claude API Key"));
    assert.isFalse(subscription("bedrock", "Amazon Bedrock"));
    // Copilot names an account that has no Copilot plan too.
    assert.isFalse(buildStatusEvent("copilot", { ...account, status: "error" }).connected);

    const codexStatus = buildStatusEvent("chatgpt", {
      installed: true,
      status: "ready",
      version: null,
      auth: { status: "authenticated" },
      models: [
        {
          slug: "gpt-5.4",
          name: "GPT-5.4",
          isCustom: false,
          capabilities: {
            optionDescriptors: [
              {
                id: "reasoningEffort",
                label: "Reasoning",
                type: "select",
                currentValue: "medium",
                options: [
                  { id: "low", label: "Low" },
                  { id: "medium", label: "Medium" },
                  { id: "high", label: "High" },
                ],
              },
            ],
          },
        },
      ],
    });
    assert.isNull(codexStatus.version);
    assert.deepEqual(codexStatus.models[0]?.efforts, ["low", "medium", "high"]);
    assert.equal(codexStatus.models[0]?.defaultEffort, "medium");
  }),
);

it.effect("maps request.effort onto provider-specific ModelSelection options", () =>
  Effect.sync(() => {
    const claudeSelection = buildModelSelection({
      provider: "claude",
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-opus-4-7",
      effort: "high",
      models: [],
    });
    assert.deepEqual(claudeSelection.options, [{ id: "effort", value: "high" }]);

    const codexSelection = buildModelSelection({
      provider: "chatgpt",
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
      effort: "xhigh",
      models: [],
    });
    assert.deepEqual(codexSelection.options, [{ id: "reasoningEffort", value: "xhigh" }]);

    const agyModels: ReadonlyArray<ServerProviderModel> = [
      {
        slug: "gemini-3-pro",
        name: "Gemini 3 Pro",
        isCustom: false,
        capabilities: {
          optionDescriptors: [
            {
              id: "thought_level",
              label: "Thinking",
              type: "select",
              role: "reasoning",
              options: [
                { id: "low", label: "Low" },
                { id: "high", label: "High", isDefault: true },
              ],
            },
          ],
        },
      },
    ];
    const agySelection = buildModelSelection({
      provider: "antigravity",
      instanceId: ProviderInstanceId.make("antigravity"),
      model: "gemini-3-pro",
      effort: "low",
      models: agyModels,
    });
    assert.deepEqual(agySelection.options, [{ id: "thought_level", value: "low" }]);

    const noEffort = buildModelSelection({
      provider: "claude",
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-opus-4-7",
      effort: undefined,
      models: [],
    });
    assert.isUndefined(noEffort.options);
  }),
);

it.effect("materializes base64 image attachments and cleans them up", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const attachmentsDir = yield* fs.makeTempDirectoryScoped();

    const { attachments, paths } = yield* materializeChatImages({
      chatId: "vision-1",
      attachmentsDir,
      images: [{ name: "img.png", mimeType: "image/png", dataUrl: PNG_1X1_DATA_URL }],
    });
    assert.lengthOf(attachments, 1);
    assert.lengthOf(paths, 1);
    const attachment = attachments[0]!;
    assert.equal(attachment.type, "image");
    assert.equal(attachment.name, "img.png");
    assert.equal(attachment.mimeType, "image/png");
    assert.equal(attachment.sizeBytes, Buffer.from(PNG_1X1_BASE64, "base64").byteLength);

    const resolved = resolveAttachmentPath({ attachmentsDir, attachment });
    assert.equal(resolved, paths[0]);
    const written = yield* fs.readFile(paths[0]!);
    assert.deepEqual(Buffer.from(written), Buffer.from(PNG_1X1_BASE64, "base64"));

    yield* cleanupAttachmentPaths(paths);
    assert.isFalse(yield* fs.exists(paths[0]!));

    // Invalid second image rolls back the first image.
    const failed = yield* Effect.exit(
      materializeChatImages({
        chatId: "vision-2",
        attachmentsDir,
        images: [
          { name: "ok.png", mimeType: "image/png", dataUrl: PNG_1X1_DATA_URL },
          { name: "bad.png", mimeType: "image/png", dataUrl: "not-a-data-url" },
        ],
      }),
    );
    assert.isTrue(Exit.isFailure(failed));
    assert.deepEqual(yield* fs.readDirectory(attachmentsDir), []);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("validates cwd whenever provided and enforces runtimeMode approval rules", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const chatDir = yield* fs.makeTempDirectoryScoped();
    const repoDir = yield* fs.makeTempDirectoryScoped();
    const regularFile = path.join(repoDir, "file.txt");
    yield* fs.writeFileString(regularFile, "hello");

    // Default policy uses chatDirectory and approval-required.
    const defaultPolicy = yield* resolveChatRuntimePolicy({}, chatDir);
    assert.equal(defaultPolicy.cwd, chatDir);
    assert.equal(defaultPolicy.runtimeMode, "approval-required");

    // Explicit cwd and runtimeMode are validated and applied directly.
    const workspacePolicy = yield* resolveChatRuntimePolicy(
      { cwd: repoDir, runtimeMode: "full-access" },
      chatDir,
    );
    assert.equal(workspacePolicy.cwd, path.resolve(repoDir));
    assert.equal(workspacePolicy.runtimeMode, "full-access");

    // Missing directory and regular file are always rejected.
    const missingExit = yield* Effect.exit(
      resolveChatRuntimePolicy({ cwd: path.join(repoDir, "missing") }, chatDir),
    );
    assert.isTrue(Exit.isFailure(missingExit));

    const fileExit = yield* Effect.exit(resolveChatRuntimePolicy({ cwd: regularFile }, chatDir));
    assert.isTrue(Exit.isFailure(fileExit));

    // Auto-approval only in full-access, never for user_input, auth_refresh, or other modes.
    assert.isTrue(
      shouldAutoApproveRuntimeRequest({ runtimeMode: "full-access" }, { kind: "command" }),
    );
    assert.isFalse(
      shouldAutoApproveRuntimeRequest({ runtimeMode: "full-access" }, { kind: "user_input" }),
    );
    assert.isFalse(
      shouldAutoApproveRuntimeRequest({ runtimeMode: "full-access" }, { kind: "auth_refresh" }),
    );
    assert.isFalse(
      shouldAutoApproveRuntimeRequest({ runtimeMode: "approval-required" }, { kind: "command" }),
    );
    assert.isFalse(
      shouldAutoApproveRuntimeRequest({ runtimeMode: "auto-accept-edits" }, { kind: "command" }),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "captures executed model, usage, durationMs, costUsd, item traces, and approval decisions",
  () =>
    Effect.gen(function* () {
      const emitted: Array<AlCoreEvent> = [];
      const responses: Array<ProviderAdapter.ProviderAdapterRuntimeRequestResponseInput> = [];
      const driver = ProviderDriverKind.make("claudeAgent");
      const threadId = ThreadId.make("turn-1");
      const providerThreadId = ProviderThreadId.make("pt-1");
      const providerTurnId = ProviderTurnId.make("turn-1");
      const nodeId = NodeId.make("node-1");
      const turn = makeActiveTurnState(1_000);
      const sent = new Map<string, number>();

      const dispatch = (event: ProviderAdapter.ProviderAdapterEvent) =>
        handleProviderAdapterEvent({
          chatId: "turn-1",
          turn,
          policy: { runtimeMode: "full-access" },
          sent,
          event,
          emit: (e) => emitted.push(e),
          onProviderThread: () => {},
          onInterrupt: () => Effect.void,
          onRespondRuntimeRequest: (req) => Effect.sync(() => void responses.push(req)),
          onEndTurn: (result) =>
            Effect.sync(() => void emitted.push(buildDoneEvent("turn-1", turn, result, 1_450))),
        });

      // 1. Running turn update assigns turn id and initial context tokenUsage.
      yield* dispatch({
        type: "provider_turn.updated",
        driver,
        providerTurn: {
          id: providerTurnId,
          providerThreadId,
          nodeId,
          runAttemptId: null,
          nativeTurnRef: null,
          ordinal: 1,
          status: "running",
          startedAt: now,
          completedAt: null,
          tokenUsage: {
            usedTokens: 500,
            inputTokens: 400,
            outputTokens: 100,
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        },
      });
      assert.equal(turn.id, providerTurnId);

      const baseItem = {
        threadId,
        runId: RunId.make("run-1"),
        nodeId,
        providerThreadId,
        providerTurnId,
        nativeItemRef: null,
        parentItemId: null,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      };

      // 2. Command execution emits item without internal savedOutputPath/threadId metadata.
      yield* dispatch({
        type: "turn_item.updated",
        driver,
        turnItem: {
          ...baseItem,
          id: TurnItemId.make("cmd-1"),
          ordinal: 1,
          status: "completed",
          title: "Run tests",
          type: "command_execution",
          input: "npm test",
          description: "Run unit tests",
          output: "all passed",
          savedOutputPath: "/tmp/secret-internal-path.log",
          exitCode: 0,
        },
      });

      // 3. Dynamic tool call emits item with tool name, input, output.
      yield* dispatch({
        type: "turn_item.updated",
        driver,
        turnItem: {
          ...baseItem,
          id: TurnItemId.make("tool-1"),
          ordinal: 2,
          status: "completed",
          title: "Read file",
          type: "dynamic_tool",
          toolName: "Read",
          input: { path: "README.md" },
          output: "# Hello",
        },
      });

      // 4. Sensitive secret_request item is filtered out and never emitted.
      assert.isUndefined(
        projectTurnItem({
          ...baseItem,
          id: TurnItemId.make("sec-1"),
          ordinal: 3,
          status: "pending",
          title: "API Key",
          type: "secret_request",
          label: "API Key",
          reason: "Needs secret",
          secretName: "API_KEY",
          delivery: "file",
          secretStatus: "pending",
        } as never),
      );

      // 5. Streaming assistant_message emits text deltas without duplicate streaming item events,
      //    then emits a settled item once streaming completes.
      yield* dispatch({
        type: "turn_item.updated",
        driver,
        turnItem: {
          ...baseItem,
          id: TurnItemId.make("msg-1"),
          ordinal: 4,
          status: "running",
          title: null,
          type: "assistant_message",
          messageId: MessageId.make("m-1"),
          text: "Hello ",
          streaming: true,
        },
      });
      yield* dispatch({
        type: "turn_item.updated",
        driver,
        turnItem: {
          ...baseItem,
          id: TurnItemId.make("msg-1"),
          ordinal: 4,
          status: "completed",
          title: null,
          type: "assistant_message",
          messageId: MessageId.make("m-1"),
          text: "Hello world",
          streaming: false,
        },
      });

      // 6. Pending command approval auto-approved in full-access mode.
      yield* dispatch({
        type: "runtime_request.updated",
        driver,
        runtimeRequest: {
          id: RuntimeRequestId.make("req-1"),
          nodeId,
          providerTurnId,
          nativeRequestRef: null,
          kind: "command",
          status: "pending",
          responseCapability: {
            type: "live",
            providerSessionId: ProviderSessionId.make("s-1"),
          },
          createdAt: now,
          resolvedAt: null,
        },
      });
      assert.deepEqual(responses, [
        { requestId: RuntimeRequestId.make("req-1"), decision: "accept" },
      ]);

      // 7. Settled provider_turn.updated reports executed model and finalized turnTokenUsage.
      yield* dispatch({
        type: "provider_turn.updated",
        driver,
        providerTurn: {
          id: providerTurnId,
          providerThreadId,
          nodeId,
          runAttemptId: null,
          nativeTurnRef: null,
          ordinal: 1,
          status: "completed",
          startedAt: now,
          completedAt: now,
          model: "claude-opus-4-7-20260401",
          turnTokenUsage: {
            usageScope: "main_agent",
            usageStatus: "complete",
            hasSubagents: false,
            inputTokens: 1200,
            cachedInputTokens: 300,
            outputTokens: 250,
            reasoningTokens: 50,
          },
        },
      });

      // 8. turn.terminal emits done with captured model, usage, and wall-clock durationMs fallback.
      yield* dispatch({
        type: "turn.terminal",
        driver,
        providerThreadId,
        providerTurnId,
        runOrdinal: 1,
        status: "completed",
        failure: null,
        threadDisposition: "reusable",
      });

      const textEvents = emitted.filter((e) => e.event === "text");
      assert.deepEqual(
        textEvents.map((e) => e.delta),
        ["Hello ", "world"],
      );

      const itemEvents = emitted.filter((e) => e.event === "item");
      assert.deepEqual(
        itemEvents.map((e) => e.item),
        [
          {
            id: "cmd-1",
            type: "command_execution",
            status: "completed",
            title: "Run unit tests",
            input: "npm test",
            output: "all passed",
          },
          {
            id: "tool-1",
            type: "dynamic_tool",
            status: "completed",
            name: "Read",
            title: "Read file",
            input: { path: "README.md" },
            output: "# Hello",
          },
          {
            id: "msg-1",
            type: "assistant_message",
            status: "completed",
            text: "Hello world",
          },
        ],
      );
      // Ensure sensitive internal metadata was not leaked onto any item.
      for (const itemEvent of itemEvents) {
        assert.notProperty(itemEvent.item, "savedOutputPath");
        assert.notProperty(itemEvent.item, "threadId");
        assert.notProperty(itemEvent.item, "nativeItemRef");
      }

      const doneEvent = emitted.find((e) => e.event === "done");
      assert.deepEqual(doneEvent, {
        event: "done",
        chat: "turn-1",
        status: "completed",
        model: "claude-opus-4-7-20260401",
        usage: {
          inputTokens: 1200,
          cachedInputTokens: 300,
          outputTokens: 250,
          reasoningOutputTokens: 50,
          totalTokens: 1450,
        },
        durationMs: 450,
      });

      // Adapter or SDK telemetry overrides wall-clock durationMs and attaches costUsd.
      const telemetryTurn = makeActiveTurnState(2_000);
      telemetryTurn.durationMs = 310;
      telemetryTurn.costUsd = 0.0125;
      assert.deepEqual(buildDoneEvent("turn-2", telemetryTurn, { status: "completed" }, 2_900), {
        event: "done",
        chat: "turn-2",
        status: "completed",
        durationMs: 310,
        costUsd: 0.0125,
      });

      // Adapter-provided durationMs and costUsd on provider_turn.updated flow into done,
      // and non-full-access runtimeModes decline pending tool requests.
      const declinedResponses: Array<ProviderAdapter.ProviderAdapterRuntimeRequestResponseInput> =
        [];
      const adapterTelemetryEmitted: Array<AlCoreEvent> = [];
      const adapterTurn = makeActiveTurnState(3_000);
      for (const runtimeMode of ["approval-required", "auto-accept-edits"] as const) {
        yield* handleProviderAdapterEvent({
          chatId: "turn-adapter",
          turn: adapterTurn,
          policy: { runtimeMode },
          sent: new Map(),
          event: {
            type: "runtime_request.updated",
            driver,
            runtimeRequest: {
              id: RuntimeRequestId.make(`req-${runtimeMode}`),
              nodeId,
              providerTurnId,
              nativeRequestRef: null,
              kind: "command",
              status: "pending",
              responseCapability: {
                type: "live",
                providerSessionId: ProviderSessionId.make("s-1"),
              },
              createdAt: now,
              resolvedAt: null,
            },
          },
          emit: () => {},
          onProviderThread: () => {},
          onInterrupt: () => Effect.void,
          onRespondRuntimeRequest: (req) => Effect.sync(() => void declinedResponses.push(req)),
          onEndTurn: () => Effect.void,
        });
      }
      assert.deepEqual(declinedResponses, [
        { requestId: RuntimeRequestId.make("req-approval-required"), decision: "decline" },
        { requestId: RuntimeRequestId.make("req-auto-accept-edits"), decision: "decline" },
      ]);

      yield* handleProviderAdapterEvent({
        chatId: "turn-adapter",
        turn: adapterTurn,
        policy: { runtimeMode: "approval-required" },
        sent: new Map(),
        event: {
          type: "provider_turn.updated",
          driver,
          providerTurn: {
            id: providerTurnId,
            providerThreadId,
            nodeId,
            runAttemptId: null,
            nativeTurnRef: null,
            ordinal: 1,
            status: "completed",
            startedAt: now,
            completedAt: now,
            durationMs: 275,
            costUsd: 0.008,
          } as never,
        },
        emit: (e) => adapterTelemetryEmitted.push(e),
        onProviderThread: () => {},
        onInterrupt: () => Effect.void,
        onRespondRuntimeRequest: () => Effect.void,
        onEndTurn: () => Effect.void,
      });
      yield* handleProviderAdapterEvent({
        chatId: "turn-adapter",
        turn: adapterTurn,
        policy: { runtimeMode: "approval-required" },
        sent: new Map(),
        event: {
          type: "turn.terminal",
          driver,
          providerThreadId,
          providerTurnId,
          runOrdinal: 1,
          status: "completed",
          failure: null,
          threadDisposition: "reusable",
        },
        emit: (e) => adapterTelemetryEmitted.push(e),
        onProviderThread: () => {},
        onInterrupt: () => Effect.void,
        onRespondRuntimeRequest: () => Effect.void,
        onEndTurn: (result) =>
          Effect.sync(
            () =>
              void adapterTelemetryEmitted.push(
                buildDoneEvent("turn-adapter", adapterTurn, result, 4_000),
              ),
          ),
      });
      assert.deepEqual(adapterTelemetryEmitted.at(-1), {
        event: "done",
        chat: "turn-adapter",
        status: "completed",
        durationMs: 275,
        costUsd: 0.008,
      });

      // Clock skew never produces a negative durationMs.
      assert.equal(
        buildDoneEvent("turn-3", makeActiveTurnState(5_000), { status: "completed" }, 4_500)
          .durationMs,
        0,
      );

      // Context-window tokenUsage must not overwrite finalized turnTokenUsage.
      const preserved = extractTurnUsage(
        {
          tokenUsage: {
            usedTokens: 9999,
            inputTokens: 9000,
            outputTokens: 999,
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        },
        { usage: doneEvent?.usage, fromTurnUsage: true },
      );
      assert.deepEqual(preserved.usage, doneEvent?.usage);
    }),
);
