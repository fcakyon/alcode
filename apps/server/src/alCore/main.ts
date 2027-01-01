/**
 * Runs Claude, ChatGPT, Antigravity, Pi and GitHub Copilot chats on the user's own CLI logins for a host application,
 * with no server, database or UI of its own. The host starts this process and exchanges one JSON
 * object per line: requests on stdin, events on stdout, logs on stderr. See protocol.ts.
 */
import * as NodeOS from "node:os";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The standalone entry point resolves paths before building its layers.
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import {
  mergeProviderInstanceEnvironment,
  withVendorCliInstallPath,
} from "@t3tools/provider-core/server/instanceEnvironment";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { CopilotDriver, type CopilotDriverEnv } from "@t3tools/provider-copilot/server/driver";
import { PiDriver, type PiDriverEnv } from "@t3tools/provider-pi/server/driver";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as HostPowerMonitor from "../background/HostPowerMonitor.ts";
import { resolveCliAuthConfig } from "../cli/config.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as CodexAdapterSupport from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as PortScanner from "../preview/PortScanner.ts";
import * as ProviderProcesses from "../process/providerProcesses.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as AntigravityInstallation from "../provider/AntigravityInstallation.ts";
import * as CodexInstallation from "../provider/CodexInstallation.ts";
import * as CodexManagedTokenBroker from "../provider/CodexManagedTokenBroker.ts";
import {
  AntigravityDriver,
  type AntigravityDriverEnv,
} from "../provider/Drivers/AntigravityDriver.ts";
import { ClaudeDriver, type ClaudeDriverEnv } from "../provider/Drivers/ClaudeDriver.ts";
import { CodexDriver, type CodexDriverEnv } from "../provider/Drivers/CodexDriver.ts";
import * as ModelManifest from "../provider/ModelManifest.ts";
import * as ProviderHostLive from "../provider/ProviderHostLive.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ResetCreditCoordinator from "../provider/resetCreditCoordinator.ts";
import * as VendorCliInstallation from "../provider/VendorCliInstallation.ts";
import * as SecretResolver from "../secrets/SecretResolver.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ChatOnly from "./chatOnly.ts";
import { layerCopilot } from "./chatOnlyCopilot.ts";
import { layerPi, PI_MARKER_ENV } from "./chatOnlyPi.ts";
import {
  type ActiveTurnState,
  buildDoneEvent,
  buildModelSelection,
  buildStatusEvent,
  cleanupAttachmentPaths,
  type DoneResult,
  handleProviderAdapterEvent,
  isConnected,
  makeActiveTurnState,
  materializeChatImages,
  resolveChatRuntimePolicy,
} from "./turnSupport.ts";
import { makeEvents } from "./events.ts";
import * as HostTools from "./hostTools.ts";
import { clearOldChats } from "./oldChats.ts";
import { AlCoreRequest, type ChatRequest, CoreProvider, PROTOCOL } from "./protocol.ts";

const PROVIDERS = {
  claude: { id: "claudeAgent", driver: ClaudeDriver },
  chatgpt: { id: "codex", driver: CodexDriver },
  antigravity: { id: "antigravity", driver: AntigravityDriver },
  pi: { id: "pi", driver: PiDriver },
  copilot: { id: "githubCopilot", driver: CopilotDriver },
} as const;
const FINISHED = ["succeeded", "failed", "cancelled"];
const OWNER = "host";
const decodeRequest = Schema.decodeEffect(Schema.fromJsonString(AlCoreRequest));
/** What a failed request is about, readable also when the request itself is not valid. */
const decodeNames = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Struct({
      method: Schema.optional(Schema.String),
      provider: Schema.optional(Schema.String),
      chat: Schema.optional(Schema.String),
    }),
  ),
);
declare const __ALCORE_VERSION__: string | undefined;
const VERSION = typeof __ALCORE_VERSION__ === "undefined" ? "0.0.0-dev" : __ALCORE_VERSION__;

interface Chat {
  readonly scope: Scope.Closeable;
  open: OpenChat | undefined;
  turns: number;
  /** From the host's message until its `done`. The provider names the turn some time after. */
  turn: ActiveTurnState | undefined;
  /** The last stop. It outlasts its turn's `done`, and the next turn must not run into it. */
  stopping: Fiber.Fiber<unknown> | undefined;
}

interface OpenChat {
  readonly session: ProviderAdapter.ProviderAdapterSessionRuntime;
  readonly thread: OrchestrationV2AppThread;
  readonly policy: ProviderAdapter.ProviderAdapterRuntimePolicy;
  providerThread: ProviderAdapter.ProviderAdapterTurnInput["providerThread"];
  /** Length already sent, by message. The adapters report each message whole every time. */
  readonly sent: Map<string, number>;
}

/** The CLIs run a message that starts with a slash as one of their own commands. */
const plainText = (text: string) => (/^\s*\//u.test(text) ? `Message:\n${text}` : text);

const messageOf = (cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause);
  return error instanceof Error ? error.message : String(error);
};
const events = makeEvents((line) => void process.stdout.write(`${line}\n`));
const { emit, emitChat } = events;

const program = Effect.fn("AlCore.program")(function* (
  tools: HostTools.HostTools,
  baseDir: string,
) {
  const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const installer = yield* VendorCliInstallation.VendorCliInstallation;
  const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const rootScope = yield* Effect.scope;
  const chats = new Map<string, Chat>();
  const chatDirectory = NodePath.join(baseDir, "chat");
  yield* fileSystem.makeDirectory(chatDirectory, { recursive: true });
  yield* fileSystem.makeDirectory(serverConfig.attachmentsDir, { recursive: true });

  const instanceOf = Effect.fn("AlCore.instanceOf")(function* (provider: CoreProvider) {
    const instance = yield* registry.getInstance(ProviderInstanceId.make(PROVIDERS[provider].id));
    return yield* Effect.fromNullishOr(instance);
  });

  const check = Effect.fn("AlCore.check")(function* (instance: ProviderInstance) {
    const snapshot = yield* instance.snapshot.refresh;
    if (!snapshot.installed || snapshot.auth.status !== "unknown" || !instance.refreshModels) {
      return snapshot;
    }
    // Antigravity reports its sign-in and models only in a session, and this opens one.
    yield* Effect.ignore(instance.refreshModels());
    return yield* instance.snapshot.getSnapshot;
  });

  const status = Effect.fn("AlCore.status")(function* (provider: CoreProvider) {
    const instance = yield* instanceOf(provider);
    let snapshot = yield* check(instance);
    if (provider === "antigravity" && instance.snapshot.refreshUsage) {
      // The others report their usage with the check itself.
      yield* Effect.ignore(instance.snapshot.refreshUsage());
      snapshot = yield* instance.snapshot.getSnapshot;
    }
    emit(buildStatusEvent(provider, snapshot));
  });

  const connect = Effect.fn("AlCore.connect")(function* (provider: CoreProvider) {
    const instance = yield* instanceOf(provider);
    let current = yield* check(instance);
    if (!current.installed) {
      if (provider === "pi" || provider === "copilot") {
        return yield* Effect.die(
          new Error(
            provider === "pi"
              ? current.message
              : "GitHub Copilot CLI is not installed. Run `npm install -g @github/copilot` in a terminal.",
          ),
        );
      }
      const cli = PROVIDERS[provider].id;
      emit({ event: "connection", provider, phase: "installing" });
      const env = yield* withVendorCliInstallPath(yield* mergeProviderInstanceEnvironment([]));
      const { operationId } = yield* installer.start({ driver: cli, env });
      const finished = yield* installer.changes(cli).pipe(
        Stream.filter((state) => state.operationId === operationId),
        Stream.takeUntil((state) => FINISHED.includes(state.phase)),
        Stream.runLast,
      );
      if (Option.isNone(finished) || finished.value.phase !== "succeeded") {
        return yield* Effect.die(
          new Error(Option.getOrUndefined(finished)?.message ?? "Installation stopped."),
        );
      }
      current = yield* check(instance);
    }
    if (current.auth.status !== "authenticated") {
      if (provider === "pi") {
        // The adapter names its own app, and the user knows only the host.
        return yield* Effect.die(new Error(current.message?.replaceAll("T3 Code", "this app")));
      }
      const auth = yield* Effect.fromNullishOr(instance.auth);
      // The browser is on this machine, so the page can answer the CLI. Antigravity's still shows a code.
      const { flowId } = yield* auth.start(OWNER, undefined, undefined, undefined, "server");
      const finished = yield* auth.subscribe(OWNER).pipe(
        Stream.filter((state) => state.flowId === flowId),
        Stream.takeUntil((state) => FINISHED.includes(state.phase)),
        // Copilot asks to keep the login in a plain file, and no host has a way to answer.
        Stream.tap((state) =>
          state.interaction?.type === "plaintextStorage"
            ? auth
                .cancel(OWNER, flowId!)
                .pipe(
                  Effect.andThen(
                    Effect.die(
                      new Error("This computer has no keychain to keep the GitHub login in."),
                    ),
                  ),
                )
            : Effect.void,
        ),
        Stream.tap((state) =>
          Effect.sync(() => {
            if (FINISHED.includes(state.phase)) return;
            emit({
              event: "connection",
              provider,
              phase: "signing-in",
              ...(state.authorizationUrl === null ? {} : { url: state.authorizationUrl }),
              ...(state.interaction?.type === "credentials" ? { needsCode: true } : {}),
              ...(state.message === null ? {} : { message: state.message }),
            });
          }),
        ),
        Stream.runLast,
      );
      current = yield* check(instance);
      if (current.auth.status !== "authenticated") {
        return yield* Effect.die(
          new Error(Option.getOrUndefined(finished)?.message ?? "Sign-in did not finish."),
        );
      }
    }
    if (!isConnected(provider, current)) return yield* Effect.die(new Error(current.message));
    emit({ event: "connection", provider, phase: "connected" });
  });

  const sendCode = Effect.fn("AlCore.sendCode")(function* (provider: CoreProvider, code: string) {
    const instance = yield* instanceOf(provider);
    const auth = yield* Effect.fromNullishOr(instance.auth);
    const state = Option.getOrUndefined(yield* Stream.runHead(auth.subscribe(OWNER)));
    const interaction = state?.interaction;
    if (!auth.respond || !state?.flowId || interaction?.type !== "credentials") {
      return yield* Effect.die(new Error(`No ${provider} sign-in is waiting for a code.`));
    }
    yield* auth.respond(OWNER, {
      instanceId: instance.instanceId,
      flowId: state.flowId,
      interactionId: interaction.id,
      response: {
        type: "credentials",
        values: Object.fromEntries(interaction.fields.map(({ name }) => [name, code])),
      },
    });
  });

  const endTurn = Effect.fn("AlCore.endTurn")(function* (
    chatId: string,
    chat: Chat,
    result: DoneResult,
  ) {
    const active = chat.turn;
    if (active === undefined) return;
    chat.turn = undefined;
    chat.open?.sent.clear();
    const telemetry = tools.consumeTurnTelemetry(chatId);
    active.durationMs ??= telemetry?.durationMs;
    active.costUsd ??= telemetry?.costUsd;
    const nowMs = yield* Clock.currentTimeMillis;
    emitChat(buildDoneEvent(chatId, active, result, nowMs));
    yield* cleanupAttachmentPaths(active.attachmentPaths).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
    );
  });

  /** Forgets the chat at once, so its id is free for a new one while the CLI shuts down. */
  const closeChat = (chatId: string, chat: Chat) =>
    Effect.suspend(() => {
      if (chats.get(chatId) !== chat) return Effect.void;
      chats.delete(chatId);
      const attachmentPaths = chat.turn?.attachmentPaths ?? [];
      chat.turn = undefined;
      tools.close(chatId);
      return Effect.all(
        [
          cleanupAttachmentPaths(attachmentPaths).pipe(
            Effect.provideService(FileSystem.FileSystem, fileSystem),
          ),
          mcpSessions.clear(ThreadId.make(chatId)),
        ],
        { concurrency: "unbounded", discard: true },
      ).pipe(Effect.andThen(Scope.close(chat.scope, Exit.void)));
    });

  const loseChat = (chatId: string, chat: Chat, cause: Cause.Cause<unknown>) => {
    // The chat is being closed already.
    if (Cause.hasInterruptsOnly(cause)) return Effect.void;
    return Effect.logError("Chat closed", cause).pipe(
      Effect.andThen(
        endTurn(chatId, chat, {
          status: "failed",
          error: { kind: "closed", message: messageOf(cause) },
        }),
      ),
      Effect.andThen(closeChat(chatId, chat)),
      // Closing interrupts the chat's own work, which may be what reports the loss.
      Effect.forkIn(rootScope),
    );
  };

  // The turn's own end is what answers the host, so a stop that comes too late needs no answer.
  const interrupt = (chatId: string, chat: Chat) =>
    chat.open === undefined || chat.turn?.id === undefined
      ? Effect.void
      : chat.open.session
          .interruptTurn({
            providerThread: chat.open.providerThread,
            providerTurnId: chat.turn.id,
          })
          .pipe(
            Effect.catchCause((cause) => Effect.logWarning("Turn was not stopped", cause)),
            Effect.timeoutOrElse({
              duration: "15 seconds",
              orElse: () =>
                loseChat(chatId, chat, Cause.die(new Error("The provider did not stop."))),
            }),
            Effect.forkIn(chat.scope),
            Effect.map((fiber) => {
              chat.stopping = fiber;
            }),
          );

  const onEvent = (
    chatId: string,
    chat: Chat,
    open: OpenChat,
    event: ProviderAdapter.ProviderAdapterEvent,
  ): Effect.Effect<unknown, ProviderAdapter.ProviderAdapterError> =>
    handleProviderAdapterEvent({
      chatId,
      turn: chat.turn,
      policy: open.policy,
      sent: open.sent,
      event,
      emit: emitChat,
      onProviderThread: (providerThread) => {
        open.providerThread = providerThread;
      },
      ...(open.session.onTurnItemDelivered === undefined
        ? {}
        : { onTurnItemDelivered: (item) => open.session.onTurnItemDelivered?.(item) }),
      onInterrupt: () => interrupt(chatId, chat),
      onRespondRuntimeRequest: (response) => open.session.respondToRuntimeRequest(response),
      onEndTurn: (result) => endTurn(chatId, chat, result),
    });

  const selectionFor = Effect.fn("AlCore.selectionFor")(function* (
    provider: CoreProvider,
    model: string,
    effort: string | undefined,
  ) {
    const instance = yield* instanceOf(provider);
    const snapshot = yield* instance.snapshot.getSnapshot;
    return {
      instance,
      selection: buildModelSelection({
        provider,
        instanceId: instance.instanceId,
        model,
        effort,
        models: snapshot.models,
      }),
    };
  });

  const openChat = Effect.fn("AlCore.openChat")(function* (
    request: ChatRequest,
    chat: Chat,
    resolved: Effect.Success<ReturnType<typeof selectionFor>>,
  ) {
    const {
      instance: { orchestrationAdapter: adapter, instanceId },
      selection,
    } = resolved;
    const policy = yield* resolveChatRuntimePolicy(request, chatDirectory);
    const chatId = request.chat;
    const threadId = ThreadId.make(chatId);
    const providerSessionId = ProviderSessionId.make(`session:${chatId}`);
    const now = yield* DateTime.now;
    yield* mcpSessions.set({
      environmentId: EnvironmentId.make("alcore"),
      threadId,
      providerSessionId,
      providerInstanceId: instanceId,
      ...tools.open(chatId, {
        ...request,
        ...(request.cwd !== undefined ? { cwd: policy.cwd } : {}),
      }),
      browserToolsAvailable: false,
    });
    const session = yield* adapter
      .openSession({
        threadId,
        providerSessionId,
        modelSelection: selection,
        runtimePolicy: policy,
      })
      .pipe(Scope.provide(chat.scope));
    const providerThread = yield* session.ensureThread({
      threadId,
      modelSelection: selection,
      runtimePolicy: policy,
      providerSessionId,
    });
    const open: OpenChat = {
      session,
      providerThread,
      policy,
      sent: new Map(),
      thread: {
        id: threadId,
        createdBy: "user",
        creationSource: "web",
        projectId: ProjectId.make("alcore"),
        title: "Chat",
        providerInstanceId: instanceId,
        modelSelection: selection,
        runtimeMode: policy.runtimeMode,
        interactionMode: policy.interactionMode,
        branch: null,
        worktreePath: null,
        activeProviderThreadId: providerThread.id,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      },
    };
    yield* session.events.pipe(
      Stream.runForEach((event) => onEvent(chatId, chat, open, event)),
      Effect.andThen(Effect.die(new Error("The provider ended the chat."))),
      Effect.catchCause((cause) => loseChat(chatId, chat, cause)),
      Effect.forkIn(chat.scope),
    );
    chat.open = open;
    return open;
  });

  const startTurn = Effect.fn("AlCore.startTurn")(function* (request: ChatRequest, chat: Chat) {
    const resolved = yield* selectionFor(request.provider, request.model, request.effort);
    const open = chat.open ?? (yield* openChat(request, chat, resolved));
    if (chat.stopping !== undefined) {
      yield* Fiber.await(chat.stopping);
      chat.stopping = undefined;
    }
    if (chat.turn?.stopped === true) {
      return yield* endTurn(request.chat, chat, { status: "interrupted" });
    }
    tools.setOutputSchema(request.chat, request.outputSchema);
    const { attachments, paths } = yield* materializeChatImages({
      chatId: request.chat,
      images: request.images,
      attachmentsDir: serverConfig.attachmentsDir,
    });
    if (chat.turn !== undefined) {
      chat.turn.attachmentPaths = paths;
    }
    const turn = ++chat.turns;
    const id = `${request.chat}:${turn}`;
    yield* open.session.startTurn({
      appThread: open.thread,
      threadId: open.thread.id,
      runId: RunId.make(`run:${id}`),
      runOrdinal: turn,
      providerTurnOrdinal: turn,
      attemptId: RunAttemptId.make(`attempt:${id}`),
      rootNodeId: NodeId.make(`node:${id}`),
      providerThread: open.providerThread,
      message: {
        messageId: MessageId.make(`message:${id}`),
        text: HostTools.hasBuiltInTools(request) ? request.text : plainText(request.text),
        attachments: [...attachments],
        createdBy: "user",
        creationSource: "web",
      },
      modelSelection: resolved.selection,
      runtimePolicy: open.policy,
    });
  });

  const handle = Effect.fn("AlCore.handle")(function* (request: AlCoreRequest) {
    switch (request.method) {
      case "status":
        return yield* status(request.provider);
      case "connect": {
        const { provider } = request;
        return yield* connect(provider).pipe(
          Effect.catchCause((cause) =>
            Effect.sync(() =>
              emit({
                event: "connection",
                provider,
                phase: "failed",
                message: messageOf(cause),
              }),
            ),
          ),
        );
      }
      case "connect.code":
        return yield* sendCode(request.provider, request.code);
      case "chat": {
        const chat: Chat = chats.get(request.chat) ?? {
          scope: yield* Scope.fork(rootScope),
          open: undefined,
          turns: 0,
          turn: undefined,
          stopping: undefined,
        };
        if (chat.turn !== undefined) {
          return yield* Effect.die(new Error(`Chat ${request.chat} is still answering.`));
        }
        chat.turn = makeActiveTurnState(yield* Clock.currentTimeMillis);
        tools.consumeTurnTelemetry(request.chat);
        chats.set(request.chat, chat);
        events.beginTurn(request.chat);
        // In the chat's scope, so closing the chat also ends an open still under way.
        yield* startTurn(request, chat).pipe(
          Effect.catchCause((cause) => loseChat(request.chat, chat, cause)),
          Effect.forkIn(chat.scope),
        );
        return;
      }
      case "tool.result":
        return tools.resolve(request.chat, request.call, request);
      case "stop": {
        const chat = chats.get(request.chat);
        if (chat?.turn === undefined) return;
        chat.turn.stopped = true;
        tools.cancel(request.chat);
        return yield* interrupt(request.chat, chat);
      }
      case "resume": {
        const answering = chats.get(request.chat)?.turn !== undefined;
        const isPending = (call: string) => tools.isPending(request.chat, call);
        return events.resume(request, answering, isPending)
          ? undefined
          : yield* Effect.die(new Error(`Chat ${request.chat} is not open.`));
      }
      case "close": {
        const chat = chats.get(request.chat);
        // Only here, so a host that was away when the CLI ended still learns how the turn did.
        events.close(request.chat);
        return chat === undefined ? undefined : yield* closeChat(request.chat, chat);
      }
    }
  });

  yield* clearOldChats(baseDir, serverConfig.stateDir).pipe(
    // An open chat may be old, and nothing on disk tells it from one that is over.
    Effect.when(Effect.sync(() => chats.size === 0)),
    Effect.repeat(Schedule.spaced("1 hour")),
    Effect.forkIn(rootScope),
  );
  emit({ event: "ready", protocol: PROTOCOL, version: VERSION });
  yield* Stream.fromAsyncIterable(
    NodeReadline.createInterface({ input: process.stdin, crlfDelay: Infinity }),
    (cause) => new Cause.UnknownError(cause),
  ).pipe(
    Stream.filter((line) => line.trim().length > 0),
    Stream.runForEach((line) =>
      decodeRequest(line).pipe(
        Effect.flatMap(handle),
        Effect.catchCause((cause) =>
          Effect.sync(() =>
            emit({
              event: "error",
              ...Option.getOrUndefined(decodeNames(line)),
              message: messageOf(cause),
            }),
          ),
        ),
        // A sign-in stays open for minutes while other requests go on.
        Effect.forkIn(rootScope, { startImmediately: true }),
      ),
    ),
  );
});

const layer = (tools: HostTools.HostTools, baseDir: string) => {
  const platform = Layer.mergeAll(
    NodeServices.layer,
    NodeCrypto.layer,
    FetchHttpClient.layer,
    NetService.layer,
  );
  const config = Layer.effect(
    ServerConfig.ServerConfig,
    resolveCliAuthConfig({ baseDir: Option.some(baseDir) }, Option.none(), { quietLogs: true }),
  );
  const settings = ServerSettings.layer.pipe(
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provideMerge(ManagedPolicy.layer),
    Layer.provideMerge(SqlitePersistence.layerConfig),
  );
  const services = Layer.mergeAll(
    PortScanner.layer,
    ProviderProcesses.layer,
    ProviderInstallationGate.layer,
    ProviderContinuationRequests.layer,
    ProviderLatestVersions.layer,
    ResetCreditCoordinator.layer,
    ServerEnvironment.layerIdentity,
    IdAllocator.layer,
    McpProviderSessions.layer,
    VendorCliInstallation.layer,
    ModelManifest.layerModelCatalog.pipe(Layer.provideMerge(ModelManifest.layer)),
    Layer.succeed(
      ProviderEventLoggers.ProviderEventLoggers,
      ProviderEventLoggers.NoOpProviderEventLoggers,
    ),
  );
  return Layer.unwrap(
    Effect.gen(function* () {
      const shimDirectory = yield* ChatOnly.prepareAntigravityNode(baseDir);
      const env = yield* HostProcess.Environment;
      // Windows spells it `Path`, and only `process.env` itself reads names without regard to case.
      const currentPath = (yield* HostProcess.isWindows)
        ? Object.entries(env).findLast(([key]) => key.toUpperCase() === "PATH")?.[1]
        : env.PATH;
      const antigravityEnvironment =
        shimDirectory === undefined
          ? []
          : [
              {
                name: "PATH",
                value: [currentPath, shimDirectory].filter(Boolean).join(NodePath.delimiter),
                sensitive: false,
              },
            ];
      const environments: Partial<Record<string, typeof antigravityEnvironment>> = {
        antigravity: antigravityEnvironment,
        pi: [{ name: PI_MARKER_ENV, value: "1", sensitive: false }],
        githubCopilot: [
          { name: "COPILOT_HOME", value: NodePath.join(baseDir, "copilot"), sensitive: false },
        ],
      };
      return ProviderInstanceRegistry.layer<
        ClaudeDriverEnv | CodexDriverEnv | AntigravityDriverEnv | PiDriverEnv | CopilotDriverEnv
      >({
        drivers: Object.values(PROVIDERS).map(({ driver }) => driver),
        configMap: Object.fromEntries(
          Object.values(PROVIDERS).map(({ id, driver }) => [
            id,
            {
              driver: driver.driverKind,
              enabled: true,
              environment: environments[id] ?? [],
              // Adding a plan to the host is the user's consent, and Antigravity reads its email and
              // usage only with it.
              ...(driver === AntigravityDriver ? { usageAccess: "allowed" as const } : {}),
            },
          ]),
        ),
      });
    }),
  ).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        ChatOnly.layerClaude(tools),
        ChatOnly.layerCodex(tools).pipe(
          Layer.provide(CodexAdapterSupport.layerAppServerClientFactory),
        ),
        ChatOnly.layerAntigravity(tools).pipe(Layer.provide(layerPi(tools, baseDir))),
        layerCopilot(tools),
      ),
    ),
    Layer.provideMerge(CodexManagedTokenBroker.layer),
    Layer.provideMerge(CodexInstallation.CodexInstallation.layer),
    Layer.provideMerge(AntigravityInstallation.AntigravityInstallation.layer),
    Layer.provideMerge(ProviderHostLive.layer),
    Layer.provideMerge(SecretResolver.layer),
    Layer.provideMerge(services),
    Layer.provideMerge(
      BackgroundPolicy.layer.pipe(
        Layer.provide(Layer.effect(HostPowerMonitor.HostPowerMonitor, HostPowerMonitor.make())),
      ),
    ),
    Layer.provideMerge(ProcessRunner.layer),
    Layer.provideMerge(settings),
    Layer.provideMerge(config),
    Layer.provideMerge(platform),
    Layer.provideMerge(Logger.layer([Logger.withConsoleError(Logger.formatLogFmt)])),
  );
};

const baseDir = NodePath.resolve(process.argv[2] ?? NodePath.join(NodeOS.homedir(), ".alcore"));
const tools = await HostTools.listen((call) => emitChat({ event: "tool", ...call }));
await Effect.runPromise(
  program(tools, baseDir).pipe(Effect.scoped, Effect.provide(layer(tools, baseDir))),
);
process.exit(0);
