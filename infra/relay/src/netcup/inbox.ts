import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberSet from "effect/FiberSet";
import * as FileSystem from "effect/FileSystem";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as SqlClient from "effect/sql/SqlClient";

import { MANAGED_ENDPOINT_KEY_PATTERN } from "../deploymentConfig.ts";
import * as HookInbox from "../hooks/HookInbox.ts";
import { deliverHeldHook, RUN_FAILURE_RETRY_MS } from "../hooks/HookInboxObject.ts";
import * as HookInboxStore from "../hooks/HookInboxStore.ts";

const DEFAULT_INBOX_DIR = "/data";
const SQLITE_SUFFIX = ".sqlite";
const MAX_CONCURRENT_DELIVERIES = 8;
const MAX_OPEN_STORES = 64;

const inboxDirConfig = Config.String("CONNECT_INBOX_DIR").pipe(
  Config.map((value) => value.trim()),
  Config.option,
);

class InvalidEndpointKeyError extends Schema.TaggedError<InvalidEndpointKeyError>()(
  "InvalidEndpointKeyError",
  { endpointKey: Schema.String },
) {
  override get message(): string {
    return `Invalid hook inbox endpoint key '${this.endpointKey}'.`;
  }
}

class InboxClosedError extends Schema.TaggedError<InboxClosedError>()("InboxClosedError", {}) {
  override get message(): string {
    return "Hook inbox is closed.";
  }
}

class HookInboxScheduler extends Context.Service<
  HookInboxScheduler,
  { readonly run: Effect.Effect<never> }
>()("t3code-relay/netcup/inbox/HookInboxScheduler") {}

export type { HookInboxScheduler };

interface OpenStore {
  readonly scope: Scope.Closeable;
  readonly context: Context.Context<SqlClient.SqlClient>;
  inFlight: number;
  evicted: boolean;
  deleteOnIdle: boolean;
}

const endpointKeyFromFilename = (name: string): string | null => {
  if (!name.endsWith(SQLITE_SUFFIX)) return null;
  const stem = name.slice(0, -SQLITE_SUFFIX.length);
  return MANAGED_ENDPOINT_KEY_PATTERN.test(stem) ? stem : null;
};

const validateEndpointKey = (
  operation: HookInbox.HookInboxError["operation"],
  endpointKey: string,
) =>
  MANAGED_ENDPOINT_KEY_PATTERN.test(endpointKey)
    ? Effect.void
    : Effect.fail(
        new HookInbox.HookInboxError({
          operation,
          endpointKey,
          cause: new InvalidEndpointKeyError({ endpointKey }),
        }),
      );

// Read live env first so test mutations bypass Effect's cached default ConfigProvider snapshot.
const resolveInboxDir = Effect.gen(function* () {
  const fromLiveEnv = yield* inboxDirConfig
    .parse(ConfigProvider.fromEnv())
    .pipe(Effect.orElseSucceed(() => Option.none<string>()));
  if (Option.isSome(fromLiveEnv) && fromLiveEnv.value.length > 0) {
    return fromLiveEnv.value;
  }
  const fromContext = yield* inboxDirConfig.pipe(Effect.orElseSucceed(() => Option.none<string>()));
  if (Option.isSome(fromContext) && fromContext.value.length > 0) {
    return fromContext.value;
  }
  return DEFAULT_INBOX_DIR;
});

const bumpGeneration = (generations: Map<string, number>, key: string) => {
  const next = (generations.get(key) ?? 0) + 1;
  generations.set(key, next);
  return next;
};

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const inboxDir = yield* resolveInboxDir;

  const openStores = new Map<string, OpenStore>();
  const lifecycleLock = yield* KeyedLock.make<string>();
  const scheduled = new Map<string, number>();
  const running = new Set<string>();
  const clearGenerations = new Map<string, number>();
  const holdGenerations = new Map<string, number>();
  const wakeSignal = yield* Latch.make(false);
  let closed = false;

  const dbPath = (endpointKey: string) => path.join(inboxDir, `${endpointKey}${SQLITE_SUFFIX}`);

  const removeDatabaseFiles = Effect.fnUntraced(function* (filename: string) {
    yield* Effect.forEach(
      [filename, `${filename}-wal`, `${filename}-shm`],
      (file) => fs.remove(file, { force: true }).pipe(Effect.ignore),
      { discard: true },
    );
  });

  const scheduleBySync = (endpointKey: string, at: number) => {
    const current = scheduled.get(endpointKey);
    if (current === undefined || current > at) {
      scheduled.set(endpointKey, at);
      wakeSignal.openUnsafe();
    }
  };

  // Lifecycle locks serialize open, close, and unlink per key without blocking HTTP delivery.
  const openStoreLocked = Effect.fnUntraced(function* (endpointKey: string, filename: string) {
    const scope = yield* Scope.make();
    const context = yield* Layer.buildWithScope(NodeSqliteClient.layer({ filename }), scope).pipe(
      Effect.tap((built) =>
        Effect.gen(function* () {
          const sql = Context.get(built, SqlClient.SqlClient);
          yield* sql`PRAGMA journal_mode = WAL`;
          yield* sql`PRAGMA busy_timeout = 5000`;
          yield* HookInboxStore.migrate;
        }).pipe(Effect.provide(built)),
      ),
      Effect.onError(() => Scope.close(scope, Exit.void)),
    );
    const entry: OpenStore = {
      scope,
      context,
      inFlight: 1,
      evicted: false,
      deleteOnIdle: false,
    };
    openStores.set(endpointKey, entry);
    return entry;
  });

  const collectIdleEvictions = (keepKey: string) => {
    const evictKeys: Array<string> = [];
    let excess = openStores.size - MAX_OPEN_STORES;
    if (excess <= 0) return evictKeys;
    for (const [key, candidate] of openStores) {
      if (excess <= 0) break;
      if (key === keepKey || candidate.inFlight > 0 || candidate.evicted) continue;
      candidate.evicted = true;
      evictKeys.push(key);
      excess -= 1;
    }
    return evictKeys;
  };

  const evictIdleStore = Effect.fnUntraced(function* (victimKey: string) {
    yield* lifecycleLock.withLock(
      victimKey,
      Effect.suspend(() => {
        const victim = openStores.get(victimKey);
        if (victim === undefined || !victim.evicted || victim.inFlight > 0) return Effect.void;
        openStores.delete(victimKey);
        return Scope.close(victim.scope, Exit.void);
      }),
    );
  });

  const acquireStore = Effect.fnUntraced(function* (
    endpointKey: string,
    options: { readonly create: boolean },
  ) {
    const result = yield* lifecycleLock.withLock(
      endpointKey,
      Effect.gen(function* () {
        if (closed) return yield* new InboxClosedError();
        const existing = openStores.get(endpointKey);
        if (existing !== undefined) {
          openStores.delete(endpointKey);
          openStores.set(endpointKey, existing);
          existing.evicted = false;
          if (options.create) existing.deleteOnIdle = false;
          existing.inFlight += 1;
          return { entry: existing, evictKeys: [] as Array<string> };
        }
        const filename = dbPath(endpointKey);
        if (!options.create && !(yield* fs.exists(filename))) {
          return { entry: null, evictKeys: [] as Array<string> };
        }
        if (options.create) {
          yield* fs.makeDirectory(inboxDir, { recursive: true });
        }
        const entry = yield* openStoreLocked(endpointKey, filename);
        return { entry, evictKeys: collectIdleEvictions(endpointKey) };
      }),
    );
    yield* Effect.forEach(result.evictKeys, evictIdleStore, { discard: true });
    return result.entry;
  });

  const releaseStore = Effect.fnUntraced(function* (
    endpointKey: string,
    entry: OpenStore,
    deleteIfIdle: boolean,
  ) {
    yield* lifecycleLock.withLock(
      endpointKey,
      Effect.gen(function* () {
        entry.inFlight -= 1;
        if (deleteIfIdle) entry.deleteOnIdle = true;
        if (entry.inFlight > 0) return;
        if (entry.deleteOnIdle) {
          if (openStores.get(endpointKey) === entry) openStores.delete(endpointKey);
          yield* Scope.close(entry.scope, Exit.void);
          yield* removeDatabaseFiles(dbPath(endpointKey));
          return;
        }
        if (entry.evicted || closed || openStores.size > MAX_OPEN_STORES) {
          if (openStores.get(endpointKey) === entry) openStores.delete(endpointKey);
          yield* Scope.close(entry.scope, Exit.void);
        }
      }),
    );
  });

  const withStore = <A, E, R>(
    endpointKey: string,
    options: { readonly create: boolean },
    use: (context: Context.Context<SqlClient.SqlClient>) => Effect.Effect<A, E, R>,
    shouldDeleteOnSuccess?: () => boolean,
  ) =>
    Effect.acquireUseRelease(
      acquireStore(endpointKey, options),
      (entry) => (entry === null ? Effect.succeedNone : Effect.asSome(use(entry.context))),
      (entry, exit) =>
        entry === null
          ? Effect.void
          : releaseStore(
              endpointKey,
              entry,
              Exit.isSuccess(exit) && (shouldDeleteOnSuccess?.() ?? false),
            ),
    );

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      closed = true;
      wakeSignal.openUnsafe();
      const keys = Array.from(openStores.keys());
      yield* Effect.forEach(
        keys,
        (key) =>
          lifecycleLock.withLock(
            key,
            Effect.suspend(() => {
              const entry = openStores.get(key);
              if (entry === undefined) return Effect.void;
              openStores.delete(key);
              return Scope.close(entry.scope, Exit.void);
            }),
          ),
        { concurrency: 4, discard: true },
      );
    }),
  );

  const inbox = HookInbox.HookInbox.of({
    hold: Effect.fn("relay.inbox.hold")(function* ({ endpointKey, baseUrl, hook }) {
      yield* Effect.annotateCurrentSpan({ "relay.hook.endpoint_key": endpointKey });
      yield* validateEndpointKey("hold", endpointKey);
      bumpGeneration(holdGenerations, endpointKey);
      const storedDueAt = yield* withStore(endpointKey, { create: true }, (context) =>
        HookInboxStore.hold(hook, baseUrl).pipe(Effect.provide(context)),
      ).pipe(
        Effect.mapError(
          (cause) => new HookInbox.HookInboxError({ operation: "hold", endpointKey, cause }),
        ),
      );
      const dueAt = Option.getOrNull(storedDueAt);
      yield* Effect.annotateCurrentSpan({ "relay.inbox.stored": dueAt !== null });
      if (dueAt === null) return false;
      scheduleBySync(endpointKey, dueAt);
      return true;
    }),
    wake: Effect.fn("relay.inbox.wake")(function* ({ endpointKey, baseUrl }) {
      yield* Effect.annotateCurrentSpan({ "relay.hook.endpoint_key": endpointKey });
      yield* validateEndpointKey("wake", endpointKey);
      const woke = yield* withStore(endpointKey, { create: false }, (context) =>
        HookInboxStore.wake(baseUrl).pipe(Effect.provide(context)),
      ).pipe(
        Effect.mapError(
          (cause) => new HookInbox.HookInboxError({ operation: "wake", endpointKey, cause }),
        ),
      );
      const pending = Option.getOrElse(woke, () => false);
      yield* Effect.annotateCurrentSpan({ "relay.inbox.pending": pending });
      if (pending) scheduleBySync(endpointKey, yield* Clock.currentTimeMillis);
      return pending;
    }),
    clear: Effect.fn("relay.inbox.clear")(function* ({ endpointKey }) {
      yield* Effect.annotateCurrentSpan({ "relay.hook.endpoint_key": endpointKey });
      yield* validateEndpointKey("clear", endpointKey);
      const genBeforeClear = holdGenerations.get(endpointKey) ?? 0;
      bumpGeneration(clearGenerations, endpointKey);
      scheduled.delete(endpointKey);
      yield* withStore(
        endpointKey,
        { create: false },
        (context) => HookInboxStore.clear.pipe(Effect.provide(context)),
        () => (holdGenerations.get(endpointKey) ?? 0) === genBeforeClear,
      ).pipe(
        Effect.mapError(
          (cause) => new HookInbox.HookInboxError({ operation: "clear", endpointKey, cause }),
        ),
      );
    }),
  });

  const runScheduler: Effect.Effect<never> = Effect.scoped(
    Effect.gen(function* () {
      const providedHttpClient = yield* Effect.serviceOption(HttpClient.HttpClient);
      const deliver = (baseUrl: string, hook: HookInboxStore.HeldHook) =>
        Option.isSome(providedHttpClient)
          ? deliverHeldHook(baseUrl, hook).pipe(
              Effect.provideService(HttpClient.HttpClient, providedHttpClient.value),
            )
          : deliverHeldHook(baseUrl, hook).pipe(Effect.provide(FetchHttpClient.layer));

      // Registered before FiberSet so active fibers are interrupted before running is cleared.
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          running.clear();
          wakeSignal.openUnsafe();
        }),
      );
      const fibers = yield* FiberSet.make<void, never>();

      const inspectStoredEndpoint = Effect.fnUntraced(function* (endpointKey: string) {
        if (scheduled.has(endpointKey) || running.has(endpointKey)) return;
        const clearGen = clearGenerations.get(endpointKey) ?? 0;
        const hasPending = yield* withStore(endpointKey, { create: false }, (context) =>
          HookInboxStore.hasPending.pipe(Effect.provide(context)),
        );
        if (
          Option.isSome(hasPending) &&
          hasPending.value &&
          (clearGenerations.get(endpointKey) ?? 0) === clearGen &&
          !scheduled.has(endpointKey) &&
          !running.has(endpointKey)
        ) {
          scheduleBySync(endpointKey, yield* Clock.currentTimeMillis);
        }
      });

      const bootstrap = Effect.fn("relay.inbox.bootstrap")(function* () {
        if (!(yield* fs.exists(inboxDir))) return;
        const entries = yield* fs.readDirectoryEntries(inboxDir);
        const keys: Array<string> = [];
        for (const entry of entries) {
          const key = endpointKeyFromFilename(entry.name);
          if (key === null) continue;
          if (entry.type === "File") {
            keys.push(key);
            continue;
          }
          if (entry.type === "Unknown") {
            const info = yield* fs.stat(path.join(inboxDir, entry.name)).pipe(Effect.option);
            if (Option.isSome(info) && info.value.type === "File") keys.push(key);
          }
        }
        yield* Effect.forEach(
          keys,
          (key) =>
            inspectStoredEndpoint(key).pipe(
              Effect.catchCause((cause) =>
                Cause.hasInterrupts(cause)
                  ? Effect.interrupt
                  : Effect.logWarning("Failed to recover held webhook inbox", {
                      endpointKey: key,
                      cause,
                    }),
              ),
            ),
          { concurrency: MAX_CONCURRENT_DELIVERIES, discard: true },
        );
      });

      const runEndpoint = (endpointKey: string) => {
        const clearGen = clearGenerations.get(endpointKey) ?? 0;
        return withStore(endpointKey, { create: false }, (context) =>
          HookInboxStore.deliverDue(deliver).pipe(Effect.provide(context)),
        ).pipe(
          Effect.flatMap((result) => {
            const nextAt = Option.getOrNull(result);
            if (nextAt !== null && (clearGenerations.get(endpointKey) ?? 0) === clearGen) {
              scheduleBySync(endpointKey, nextAt);
            }
            return Effect.void;
          }),
          Effect.catchCause((cause) =>
            Cause.hasInterrupts(cause)
              ? Effect.interrupt
              : Effect.logWarning("Held webhook delivery run failed", { endpointKey, cause }).pipe(
                  Effect.andThen(
                    Effect.annotateCurrentSpan({ "relay.inbox.run_result": "failed" }),
                  ),
                  Effect.andThen(Clock.currentTimeMillis),
                  Effect.flatMap((now) => {
                    if ((clearGenerations.get(endpointKey) ?? 0) === clearGen) {
                      scheduleBySync(endpointKey, now + RUN_FAILURE_RETRY_MS);
                    }
                    return Effect.void;
                  }),
                ),
          ),
          Effect.withSpan("relay.inbox.deliver", {
            root: true,
            attributes: { "relay.hook.endpoint_key": endpointKey },
          }),
          Effect.ensuring(
            Effect.sync(() => {
              running.delete(endpointKey);
              wakeSignal.openUnsafe();
            }),
          ),
        );
      };

      yield* bootstrap().pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterrupts(cause)
            ? Effect.interrupt
            : Effect.logWarning("Failed to scan held webhook inbox directory", { cause }),
        ),
      );

      while (true) {
        yield* wakeSignal.close;
        const now = yield* Clock.currentTimeMillis;
        const capacity = MAX_CONCURRENT_DELIVERIES - running.size;
        const toDispatch: Array<string> = [];
        let earliestAt: number | null = null;
        for (const [key, dueAt] of scheduled) {
          if (running.has(key)) continue;
          if (dueAt <= now) {
            if (toDispatch.length < capacity) toDispatch.push(key);
            continue;
          }
          if (earliestAt === null || dueAt < earliestAt) earliestAt = dueAt;
        }
        if (toDispatch.length > 0) {
          for (const key of toDispatch) {
            scheduled.delete(key);
            running.add(key);
            yield* FiberSet.run(fibers, runEndpoint(key), { startImmediately: false });
          }
          continue;
        }
        if (running.size >= MAX_CONCURRENT_DELIVERIES || earliestAt === null) {
          yield* wakeSignal.await;
          continue;
        }
        const delayMs = earliestAt - now;
        if (delayMs > 0) {
          yield* wakeSignal.await.pipe(Effect.timeoutOption(Duration.millis(delayMs)));
        }
      }
    }),
  );

  return Context.make(HookInbox.HookInbox, inbox).pipe(
    Context.add(HookInboxScheduler, HookInboxScheduler.of({ run: runScheduler })),
  );
});

export const layer: Layer.Layer<HookInbox.HookInbox | HookInboxScheduler> = Layer.effectContext(
  make,
).pipe(Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)));

export const run: Effect.Effect<never, never, HookInboxScheduler> = Effect.flatMap(
  HookInboxScheduler,
  (scheduler) => scheduler.run,
);
