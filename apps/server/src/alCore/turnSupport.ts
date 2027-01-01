import type { ProviderTurnId } from "@t3tools/contracts/baseSchemas";
import {
  ChatAttachmentId,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  type ChatImageAttachment,
} from "@t3tools/contracts/chatAttachment";
import type { SelectProviderOptionDescriptor } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2ProviderTurn,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider, ServerProviderModel } from "@t3tools/contracts/server";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import {
  getProviderOptionCurrentValue,
  selectableProviderOptionChoices,
} from "@t3tools/shared/model";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  createAttachmentId,
  removeAttachmentFiles,
  resolveAttachmentPath,
} from "../attachmentStore.ts";
import { parseBase64DataUrl } from "../imageMime.ts";
import type { ChatEvent } from "./events.ts";
import { newestModels } from "./models.ts";
import type {
  AlCoreEvent,
  AlCoreItem,
  AlCoreUsage,
  ChatImage,
  ChatRequest,
  CoreProvider,
} from "./protocol.ts";

const DEFAULT_EFFORT_OPTION_ID: Record<CoreProvider, string> = {
  claude: "effort",
  chatgpt: "reasoningEffort",
  antigravity: "thought_level",
  pi: "thinking",
  copilot: "reasoningEffort",
};

const KNOWN_EFFORT_OPTION_IDS: ReadonlySet<string> = new Set(
  Object.values(DEFAULT_EFFORT_OPTION_ID),
);

function findEffortDescriptor(
  model: ServerProviderModel,
): SelectProviderOptionDescriptor | undefined {
  const descriptors = model.capabilities?.optionDescriptors;
  if (descriptors === undefined) return undefined;
  return descriptors.find(
    (descriptor): descriptor is SelectProviderOptionDescriptor =>
      descriptor.type === "select" &&
      (descriptor.role === "reasoning" || KNOWN_EFFORT_OPTION_IDS.has(descriptor.id)),
  );
}

function extractModelEfforts(model: ServerProviderModel): {
  readonly efforts?: ReadonlyArray<string>;
  readonly defaultEffort?: string | null;
} {
  const descriptor = findEffortDescriptor(model);
  if (descriptor === undefined) return {};
  const efforts = selectableProviderOptionChoices(descriptor).map((option) => option.id);
  const current = getProviderOptionCurrentValue(descriptor);
  const defaultEffort = typeof current === "string" ? current : null;
  return { efforts, defaultEffort };
}

/** Copilot also names an account that may not use it, and reports that as an error. */
export const isConnected = (
  provider: CoreProvider,
  { auth, status }: Pick<ServerProvider, "auth" | "status">,
) => auth.status === "authenticated" && !(provider === "copilot" && status === "error");

/** Lists what is a plan, so a kind of sign-in added later is never taken for one. Pi can mix both. */
const isSubscription = ({ type, label }: ServerProvider["auth"]) =>
  type === undefined || type === "pi"
    ? null
    : type === "chatgpt" || type === "oauth-personal" || label?.endsWith(" Subscription") === true;

export function buildStatusEvent(
  provider: CoreProvider,
  snapshot: Pick<
    ServerProvider,
    "installed" | "version" | "auth" | "status" | "usageLimits" | "models"
  >,
): Extract<AlCoreEvent, { readonly event: "status" }> {
  return {
    event: "status",
    provider,
    installed: snapshot.installed,
    connected: isConnected(provider, snapshot),
    version: snapshot.version ?? null,
    plan: snapshot.auth.label ?? null,
    subscription: isSubscription(snapshot.auth),
    email: snapshot.auth.email ?? null,
    usage: (snapshot.usageLimits?.windows ?? []).map(({ label, usedPercent, resetsAt = null }) => ({
      label,
      usedPercent,
      resetsAt,
    })),
    models: newestModels(snapshot.models).map((model) => ({
      id: model.slug,
      // Pi lists one model under every provider that has it.
      name: model.subProvider ? `${model.name} (${model.subProvider})` : model.name,
      isDefault: model.isDefault === true,
      ...extractModelEfforts(model),
    })),
  };
}

export function buildModelSelection(input: {
  readonly provider: CoreProvider;
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  readonly effort: string | undefined;
  readonly models: ReadonlyArray<ServerProviderModel>;
}): ModelSelection {
  const trimmedEffort = input.effort?.trim();
  if (trimmedEffort === undefined || trimmedEffort.length === 0) {
    return { instanceId: input.instanceId, model: input.model };
  }
  const matched = input.models.find(
    (candidate) =>
      candidate.slug === input.model || (candidate.aliases?.includes(input.model) ?? false),
  );
  const descriptor = matched === undefined ? undefined : findEffortDescriptor(matched);
  const optionId = descriptor?.id ?? DEFAULT_EFFORT_OPTION_ID[input.provider];
  return {
    instanceId: input.instanceId,
    model: input.model,
    options: [{ id: optionId, value: trimmedEffort }],
  };
}

export class AlCoreTurnError extends Schema.TaggedError<AlCoreTurnError>()("AlCoreTurnError", {
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}

export const resolveChatRuntimePolicy = Effect.fn("AlCore.resolveChatRuntimePolicy")(function* (
  request: Pick<ChatRequest, "cwd" | "runtimeMode">,
  chatDirectory: string,
): Effect.fn.Return<
  ProviderAdapter.ProviderAdapterRuntimePolicy & { readonly cwd: string },
  AlCoreTurnError,
  FileSystem.FileSystem | Path.Path
> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let cwd = chatDirectory;
  if (request.cwd !== undefined) {
    const resolved = path.resolve(request.cwd);
    const info = yield* fileSystem.stat(resolved).pipe(
      Effect.mapError(
        (cause) =>
          new AlCoreTurnError({
            detail: `cwd does not exist or is not a directory: ${request.cwd}`,
            cause,
          }),
      ),
    );
    if (info.type !== "Directory") {
      return yield* new AlCoreTurnError({ detail: `cwd is not a directory: ${request.cwd}` });
    }
    cwd = resolved;
  }
  return {
    runtimeMode: request.runtimeMode ?? "approval-required",
    interactionMode: "default",
    cwd,
  };
});

export function shouldAutoApproveRuntimeRequest(
  policy: Pick<ProviderAdapter.ProviderAdapterRuntimePolicy, "runtimeMode">,
  request: Pick<OrchestrationV2RuntimeRequest, "kind">,
): boolean {
  if (policy.runtimeMode !== "full-access") {
    return false;
  }
  return request.kind !== "user_input" && request.kind !== "auth_refresh";
}

export const cleanupAttachmentPaths = Effect.fn("AlCore.cleanupAttachmentPaths")(function* (
  paths: ReadonlyArray<string>,
) {
  if (paths.length === 0) return;
  const fileSystem = yield* FileSystem.FileSystem;
  yield* Effect.forEach(
    paths,
    (filePath) => removeAttachmentFiles(fileSystem, filePath).pipe(Effect.ignore),
    { concurrency: "unbounded", discard: true },
  );
});

export const materializeChatImages = Effect.fn("AlCore.materializeChatImages")(function* (input: {
  readonly chatId: string;
  readonly images: ReadonlyArray<ChatImage> | undefined;
  readonly attachmentsDir: string;
}): Effect.fn.Return<
  {
    readonly attachments: ReadonlyArray<ChatImageAttachment>;
    readonly paths: ReadonlyArray<string>;
  },
  AlCoreTurnError,
  FileSystem.FileSystem
> {
  if (input.images === undefined || input.images.length === 0) {
    return { attachments: [], paths: [] };
  }
  const prepared: Array<{
    readonly attachment: ChatImageAttachment;
    readonly filePath: string;
    readonly bytes: Uint8Array;
  }> = [];
  for (const image of input.images) {
    const parsed = parseBase64DataUrl(image.dataUrl);
    if (parsed === null) {
      return yield* new AlCoreTurnError({
        detail: `Invalid image dataUrl for "${image.name}".`,
      });
    }
    const declaredMime = image.mimeType.trim().toLowerCase();
    const mimeType = /^image\//i.test(declaredMime) ? declaredMime : parsed.mimeType;
    if (!/^image\//i.test(mimeType) || mimeType.length > 100) {
      return yield* new AlCoreTurnError({
        detail: `Unsupported image MIME type "${mimeType}".`,
      });
    }
    const bytes = Buffer.from(parsed.base64, "base64");
    if (bytes.byteLength > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
      return yield* new AlCoreTurnError({
        detail: `Image "${image.name}" exceeds maximum size of ${PROVIDER_SEND_TURN_MAX_IMAGE_BYTES} bytes.`,
      });
    }
    const id = createAttachmentId(input.chatId) ?? createAttachmentId("chat");
    if (id === null) {
      return yield* new AlCoreTurnError({ detail: "Failed to allocate attachment id." });
    }
    const name = image.name.trim().slice(0, 255) || "image";
    const attachment: ChatImageAttachment = {
      type: "image",
      id: ChatAttachmentId.make(id),
      name,
      mimeType,
      sizeBytes: bytes.byteLength,
    };
    const filePath = resolveAttachmentPath({
      attachmentsDir: input.attachmentsDir,
      attachment,
    });
    if (filePath === null) {
      return yield* new AlCoreTurnError({
        detail: `Failed to resolve attachment path for "${name}".`,
      });
    }
    prepared.push({ attachment, filePath, bytes });
  }

  const fileSystem = yield* FileSystem.FileSystem;
  yield* fileSystem.makeDirectory(input.attachmentsDir, { recursive: true }).pipe(
    Effect.mapError(
      (cause) =>
        new AlCoreTurnError({
          detail: `Failed to prepare attachmentsDir: ${String(cause)}`,
          cause,
        }),
    ),
  );

  const writtenPaths: Array<string> = [];
  yield* Effect.forEach(
    prepared,
    ({ attachment, filePath, bytes }) =>
      fileSystem.writeFile(filePath, bytes).pipe(
        Effect.tap(() => Effect.sync(() => void writtenPaths.push(filePath))),
        Effect.mapError(
          (cause) =>
            new AlCoreTurnError({
              detail: `Failed to write image attachment "${attachment.name}".`,
              cause,
            }),
        ),
      ),
    { concurrency: "unbounded", discard: true },
  ).pipe(Effect.onError(() => cleanupAttachmentPaths(writtenPaths)));

  return {
    attachments: prepared.map((entry) => entry.attachment),
    paths: prepared.map((entry) => entry.filePath),
  };
});

function toAlCoreUsage(input: {
  readonly inputTokens?: number | undefined;
  readonly cachedInputTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
  readonly reasoningOutputTokens?: number | undefined;
  readonly fallbackTotalTokens?: number | undefined;
}): AlCoreUsage | undefined {
  const totalTokens =
    input.inputTokens !== undefined && input.outputTokens !== undefined
      ? input.inputTokens + input.outputTokens
      : input.fallbackTotalTokens;
  const usage: AlCoreUsage = {
    ...(input.inputTokens === undefined ? {} : { inputTokens: input.inputTokens }),
    ...(input.cachedInputTokens === undefined
      ? {}
      : { cachedInputTokens: input.cachedInputTokens }),
    ...(input.outputTokens === undefined ? {} : { outputTokens: input.outputTokens }),
    ...(input.reasoningOutputTokens === undefined
      ? {}
      : { reasoningOutputTokens: input.reasoningOutputTokens }),
    ...(totalTokens === undefined ? {} : { totalTokens }),
  };
  return Object.keys(usage).length > 0 ? usage : undefined;
}

export function extractTurnUsage(
  providerTurn: Pick<OrchestrationV2ProviderTurn, "turnTokenUsage" | "tokenUsage">,
  previous?: { readonly usage?: AlCoreUsage | undefined; readonly fromTurnUsage: boolean },
): { readonly usage?: AlCoreUsage | undefined; readonly fromTurnUsage: boolean } {
  const turn = providerTurn.turnTokenUsage;
  if (turn !== undefined) {
    const next = toAlCoreUsage({
      inputTokens: turn.inputTokens,
      cachedInputTokens: turn.cachedInputTokens,
      outputTokens: turn.outputTokens,
      reasoningOutputTokens: turn.reasoningTokens,
    });
    if (next !== undefined) {
      return { usage: next, fromTurnUsage: true };
    }
  }
  // Do not let a context-window snapshot overwrite a finalized per-turn ledger.
  if (previous?.fromTurnUsage) {
    return previous;
  }
  const token = providerTurn.tokenUsage;
  if (token !== undefined) {
    const next = toAlCoreUsage({
      inputTokens: token.inputTokens,
      cachedInputTokens: token.cachedInputTokens,
      outputTokens: token.outputTokens,
      reasoningOutputTokens: token.reasoningOutputTokens,
      fallbackTotalTokens: token.usedTokens,
    });
    if (next !== undefined) {
      return { usage: next, fromTurnUsage: false };
    }
  }
  return previous ?? { fromTurnUsage: false };
}

export function projectTurnItem(turnItem: OrchestrationV2TurnItem): AlCoreItem | undefined {
  if (
    "streaming" in turnItem &&
    turnItem.streaming &&
    (turnItem.status === "running" || turnItem.status === "pending")
  ) {
    return undefined;
  }
  const title = turnItem.title ?? undefined;
  const base = {
    id: turnItem.id,
    type: turnItem.type,
    status: turnItem.status,
    ...(title === undefined ? {} : { title }),
  };

  switch (turnItem.type) {
    case "assistant_message":
    case "reasoning":
      return { ...base, text: turnItem.text };
    case "command_execution":
      return {
        ...base,
        ...(turnItem.description === undefined ? {} : { title: turnItem.description }),
        input: turnItem.input,
        ...(turnItem.output === undefined ? {} : { output: turnItem.output }),
      };
    case "dynamic_tool":
      return {
        ...base,
        ...(turnItem.toolName === null ? {} : { name: turnItem.toolName }),
        input: turnItem.input,
        ...(turnItem.output === undefined ? {} : { output: turnItem.output }),
      };
    case "file_change":
      return {
        ...base,
        name: turnItem.fileName,
        ...(turnItem.operation === undefined ? {} : { input: turnItem.operation }),
        ...(turnItem.diffStr === undefined ? {} : { output: turnItem.diffStr }),
      };
    case "file_search":
      return {
        ...base,
        ...(turnItem.pattern === undefined ? {} : { input: turnItem.pattern }),
        ...(turnItem.results === undefined ? {} : { output: turnItem.results }),
      };
    case "web_search":
      return {
        ...base,
        ...(turnItem.patterns === undefined ? {} : { input: turnItem.patterns }),
        ...(turnItem.results === undefined ? {} : { output: turnItem.results }),
      };
    case "subagent":
      return {
        ...base,
        input: turnItem.prompt,
        ...(turnItem.result === null ? {} : { output: turnItem.result }),
      };
    case "proposed_plan":
      return { ...base, text: turnItem.markdown };
    case "todo_list":
      return { ...base, output: turnItem.steps };
    case "error":
      return { ...base, text: turnItem.failure.message };
    default:
      return undefined;
  }
}

export interface ActiveTurnState {
  id: ProviderTurnId | undefined;
  stopped: boolean;
  readonly startedAtMs: number;
  model: string | undefined;
  usage: AlCoreUsage | undefined;
  fromTurnUsage: boolean;
  durationMs: number | undefined;
  costUsd: number | undefined;
  attachmentPaths: ReadonlyArray<string>;
}

export function makeActiveTurnState(startedAtMs: number): ActiveTurnState {
  return {
    id: undefined,
    stopped: false,
    startedAtMs,
    model: undefined,
    usage: undefined,
    fromTurnUsage: false,
    durationMs: undefined,
    costUsd: undefined,
    attachmentPaths: [],
  };
}

export type DoneResult = Omit<Extract<AlCoreEvent, { readonly event: "done" }>, "event" | "chat">;

export function nonNegativeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function readNonNegativeNumber(record: object, key: string): number | undefined {
  return nonNegativeNumber((record as Record<string, unknown>)[key]);
}

export function buildDoneEvent(
  chatId: string,
  active: ActiveTurnState,
  result: DoneResult,
  nowMs: number,
): Extract<AlCoreEvent, { readonly event: "done" }> {
  const durationMs =
    result.durationMs ?? active.durationMs ?? Math.max(0, Math.round(nowMs - active.startedAtMs));
  const costUsd = result.costUsd ?? active.costUsd;
  return {
    event: "done",
    chat: chatId,
    ...result,
    ...(result.model === undefined && active.model !== undefined ? { model: active.model } : {}),
    ...(result.usage === undefined && active.usage !== undefined ? { usage: active.usage } : {}),
    durationMs,
    ...(costUsd === undefined ? {} : { costUsd }),
  };
}

export function handleProviderAdapterEvent(input: {
  readonly chatId: string;
  readonly turn: ActiveTurnState | undefined;
  readonly policy: Pick<ProviderAdapter.ProviderAdapterRuntimePolicy, "runtimeMode">;
  readonly sent: Map<string, number>;
  readonly event: ProviderAdapter.ProviderAdapterEvent;
  readonly emit: (event: ChatEvent) => void;
  readonly onProviderThread: (
    providerThread: ProviderAdapter.ProviderAdapterTurnInput["providerThread"],
  ) => void;
  readonly onTurnItemDelivered?: (turnItem: OrchestrationV2TurnItem) => void;
  readonly onInterrupt: () => Effect.Effect<unknown, ProviderAdapter.ProviderAdapterError>;
  readonly onRespondRuntimeRequest: (
    request: ProviderAdapter.ProviderAdapterRuntimeRequestResponseInput,
  ) => Effect.Effect<unknown, ProviderAdapter.ProviderAdapterError>;
  readonly onEndTurn: (
    result: DoneResult,
  ) => Effect.Effect<unknown, ProviderAdapter.ProviderAdapterError>;
}): Effect.Effect<unknown, ProviderAdapter.ProviderAdapterError> {
  const { chatId, turn, event } = input;
  switch (event.type) {
    case "provider_thread.updated":
      input.onProviderThread(event.providerThread);
      return Effect.void;
    case "provider_turn.updated": {
      if (turn === undefined) return Effect.void;
      const matchesTurn = turn.id === undefined || turn.id === event.providerTurn.id;
      if (matchesTurn) {
        if (event.providerTurn.model !== undefined) {
          turn.model = event.providerTurn.model;
        }
        const nextUsage = extractTurnUsage(event.providerTurn, turn);
        turn.usage = nextUsage.usage;
        turn.fromTurnUsage = nextUsage.fromTurnUsage;
        const reportedDurationMs = readNonNegativeNumber(event.providerTurn, "durationMs");
        if (reportedDurationMs !== undefined) {
          turn.durationMs = Math.round(reportedDurationMs);
        }
        const reportedCostUsd = readNonNegativeNumber(event.providerTurn, "costUsd");
        if (reportedCostUsd !== undefined) {
          turn.costUsd = reportedCostUsd;
        }
      }
      if (turn.id === event.providerTurn.id || event.providerTurn.status !== "running") {
        return Effect.void;
      }
      turn.id = event.providerTurn.id;
      return turn.stopped ? input.onInterrupt() : Effect.void;
    }
    case "turn_item.updated": {
      input.onTurnItemDelivered?.(event.turnItem);
      if (event.turnItem.type === "assistant_message") {
        const { id, text } = event.turnItem;
        const before = input.sent.get(id) ?? 0;
        if (text.length > before) {
          input.sent.set(id, text.length);
          input.emit({ event: "text", chat: chatId, message: id, delta: text.slice(before) });
        }
      }
      const projected = projectTurnItem(event.turnItem);
      if (projected !== undefined) {
        input.emit({ event: "item", chat: chatId, item: projected });
      }
      return Effect.void;
    }
    case "runtime_request.updated":
      // Host tools never ask, so this is a built-in tool or a question outside the chat.
      return event.runtimeRequest.status === "pending"
        ? input.onRespondRuntimeRequest({
            requestId: event.runtimeRequest.id,
            decision: shouldAutoApproveRuntimeRequest(input.policy, event.runtimeRequest)
              ? "accept"
              : "decline",
          })
        : Effect.void;
    case "turn.terminal": {
      const durationMs = readNonNegativeNumber(event, "durationMs");
      const costUsd = readNonNegativeNumber(event, "costUsd");
      return input.onEndTurn({
        status: event.status,
        ...(durationMs === undefined ? {} : { durationMs: Math.round(durationMs) }),
        ...(costUsd === undefined ? {} : { costUsd }),
        ...(event.status === "failed"
          ? { error: { kind: event.failure.class, message: event.failure.message } }
          : {}),
      });
    }
    default:
      return Effect.void;
  }
}
