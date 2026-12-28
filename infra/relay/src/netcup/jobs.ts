import * as Cloudflare from "@alchemy.run/cloudflare";
import { and, eq, lt, or, sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { causeErrorTag } from "@t3tools/shared/observability";
import * as Arr from "effect/Array";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ApnsDeliveries from "../agentActivity/ApnsDeliveries.ts";
import * as ApnsDeliveryQueue from "../agentActivity/ApnsDeliveryQueue.ts";
import { SignedApnsDeliveryJob } from "../agentActivity/apnsDeliveryJobs.ts";
import * as FcmDeliveryQueueConsumer from "../agentActivity/FcmDeliveryQueueConsumer.ts";
import * as FcmDeliveryQueueSender from "../agentActivity/FcmDeliveryQueueSender.ts";
import * as RelayDb from "../db.ts";
import * as ManagedEndpointReleaseQueue from "../environments/ManagedEndpointReleaseQueue.ts";

type QueueName = "apns" | "fcm" | "tunnel_release";

interface QueueConfig {
  readonly queue: QueueName;
  readonly batchSize: number;
  readonly maxRetries: number;
  readonly retryDelayMs: number;
  readonly leaseMs: number;
  readonly scrubPayloadOnDeadLetter: boolean;
}

const APNS_QUEUE: QueueConfig = {
  queue: "apns",
  batchSize: 10,
  maxRetries: 5,
  retryDelayMs: 30_000,
  leaseMs: 120_000,
  scrubPayloadOnDeadLetter: true,
};

const FCM_QUEUE: QueueConfig = {
  queue: "fcm",
  batchSize: 100,
  maxRetries: 5,
  retryDelayMs: 30_000,
  leaseMs: 120_000,
  scrubPayloadOnDeadLetter: true,
};

const TUNNEL_RELEASE_QUEUE: QueueConfig = {
  queue: "tunnel_release",
  batchSize: 20,
  maxRetries: ManagedEndpointReleaseQueue.RELEASE_MAX_RETRIES,
  retryDelayMs: 60_000,
  leaseMs: 300_000,
  scrubPayloadOnDeadLetter: false,
};

const IDLE_POLL_SLEEP = Duration.seconds(1);
const BUSY_POLL_SLEEP = Duration.millis(50);
// Dead-letter rows for push queues carry tokens and titles until scrubbed or pruned.
const DEAD_LETTER_RETENTION_MS = 24 * 60 * 60 * 1_000;
const DEAD_LETTER_PRUNE_INTERVAL_MS = 60 * 60 * 1_000;
const SEND_BATCH_CHUNK_SIZE = 100;
const UPDATE_CONCURRENCY = 10;

const netcupRelayJobs = pgTable(
  "netcup_relay_jobs",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    queue: text("queue").notNull(),
    dedupeKey: text("dedupe_key"),
    payload: jsonb("payload").notNull(),
    attempts: integer("attempts").notNull().default(0),
    availableAtMs: bigint("available_at_ms", { mode: "number" }).notNull(),
    lockedUntilMs: bigint("locked_until_ms", { mode: "number" }),
    deadLetteredAtMs: bigint("dead_lettered_at_ms", { mode: "number" }),
    lastError: text("last_error"),
    createdAtMs: bigint("created_at_ms", { mode: "number" }).notNull(),
    updatedAtMs: bigint("updated_at_ms", { mode: "number" }).notNull(),
  },
  (table) => [
    index("idx_netcup_relay_jobs_ready")
      .on(table.queue, table.availableAtMs, table.id)
      .where(sql`${table.deadLetteredAtMs} is null`),
    uniqueIndex("idx_netcup_relay_jobs_dedupe")
      .on(table.queue, table.dedupeKey)
      .where(sql`${table.dedupeKey} is not null and ${table.deadLetteredAtMs} is null`),
    index("idx_netcup_relay_jobs_dead_lettered")
      .on(table.deadLetteredAtMs)
      .where(sql`${table.deadLetteredAtMs} is not null`),
  ],
);

const ClaimedJobRow = Schema.Struct({
  id: Schema.NumberFromString,
  payload: Schema.Unknown,
  attempts: Schema.Number,
  available_at_ms: Schema.NumberFromString,
  created_at_ms: Schema.NumberFromString,
});

const decodeClaimedJobRows = Schema.decodeUnknownEffect(Schema.Array(ClaimedJobRow));
const decodeSignedApnsDeliveryJob = Schema.decodeUnknownOption(SignedApnsDeliveryJob);

interface ClaimedJob {
  readonly id: number;
  readonly payload: unknown;
  readonly attempts: number;
  readonly availableAtMs: number;
  readonly createdAtMs: number;
}

interface RetryItem {
  readonly row: ClaimedJob;
  readonly delayMs: number;
  readonly lastError: string;
}

interface DeadLetterItem {
  readonly row: ClaimedJob;
  readonly lastError: string;
}

interface BatchOutcomes {
  readonly acked: Array<ClaimedJob>;
  readonly retried: Array<RetryItem>;
  readonly deadLettered: Array<DeadLetterItem>;
}

// Unwrap Drizzle's query error so SQL parameter values (push tokens, titles) never leave the query boundary.
function safeCause(error: unknown): unknown {
  if (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    error._tag === "EffectDrizzleQueryError" &&
    "cause" in error &&
    error.cause !== undefined
  ) {
    return error.cause;
  }
  return error;
}

function toSendError(queue: QueueName, error: unknown): Cloudflare.Queues.SendError {
  return new Cloudflare.Queues.SendError({
    message: `Failed to enqueue ${queue} relay job.`,
    cause: safeCause(error),
  });
}

function tunnelReleaseDedupeKey(job: ManagedEndpointReleaseQueue.ReleaseJob): string {
  return `${job.userId.length}:${job.userId}:${job.environmentId.length}:${job.environmentId}:${job.tunnelId}`;
}

function apnsDeviceKey(payload: unknown): string {
  const decoded = decodeSignedApnsDeliveryJob(payload);
  return Option.isSome(decoded)
    ? `${decoded.value.payload.target.userId.length}:${decoded.value.payload.target.userId}:${decoded.value.payload.target.deviceId}`
    : "";
}

function retryDelayMsFor(config: QueueConfig, delaySeconds: number | undefined): number {
  return delaySeconds !== undefined && Number.isFinite(delaySeconds) && delaySeconds >= 0
    ? Math.ceil(delaySeconds) * 1_000
    : config.retryDelayMs;
}

const activeDedupeWhere = sql`${netcupRelayJobs.dedupeKey} is not null and ${netcupRelayJobs.deadLetteredAtMs} is null`;

const ensureSchema = Effect.fn("relay.netcup.jobs.ensure_schema")(function* (
  db: RelayDb.RelayDb["Service"],
) {
  // Advisory lock prevents concurrent CREATE TABLE IF NOT EXISTS races on Postgres catalog indexes.
  yield* db.$client.withTransaction(
    Effect.gen(function* () {
      yield* db.execute(sql`select pg_advisory_xact_lock(hashtext('netcup_relay_jobs_schema'))`);
      yield* db.execute(sql`
        create table if not exists netcup_relay_jobs (
          id bigserial primary key,
          queue text not null,
          dedupe_key text,
          payload jsonb not null,
          attempts integer not null default 0,
          available_at_ms bigint not null,
          locked_until_ms bigint,
          dead_lettered_at_ms bigint,
          last_error text,
          created_at_ms bigint not null,
          updated_at_ms bigint not null
        )
      `);
      yield* db.execute(sql`
        create index if not exists idx_netcup_relay_jobs_ready
        on netcup_relay_jobs (queue, available_at_ms, id)
        where dead_lettered_at_ms is null
      `);
      yield* db.execute(sql`
        create unique index if not exists idx_netcup_relay_jobs_dedupe
        on netcup_relay_jobs (queue, dedupe_key)
        where dedupe_key is not null and dead_lettered_at_ms is null
      `);
      yield* db.execute(sql`
        create index if not exists idx_netcup_relay_jobs_dead_lettered
        on netcup_relay_jobs (dead_lettered_at_ms)
        where dead_lettered_at_ms is not null
      `);
    }),
  );
});

const claimBatch = Effect.fn("relay.netcup.jobs.claim_batch")(function* (
  db: RelayDb.RelayDb["Service"],
  config: QueueConfig,
  nowMs: number,
) {
  const lockedUntilMs = nowMs + config.leaseMs;
  const rows = yield* db.execute(
    sql`
      with claimed as (
        select id
        from netcup_relay_jobs
        where queue = ${config.queue}
          and dead_lettered_at_ms is null
          and available_at_ms <= ${nowMs}
          and (locked_until_ms is null or locked_until_ms <= ${nowMs})
        order by available_at_ms asc, id asc
        limit ${config.batchSize}
        for update skip locked
      )
      update netcup_relay_jobs as jobs
      set
        attempts = jobs.attempts + 1,
        locked_until_ms = ${lockedUntilMs},
        updated_at_ms = ${nowMs}
      from claimed
      where jobs.id = claimed.id
      returning
        jobs.id::text as id,
        jobs.payload as payload,
        jobs.attempts as attempts,
        jobs.available_at_ms::text as available_at_ms,
        jobs.created_at_ms::text as created_at_ms
    `,
    "objects",
  );
  const decoded = yield* decodeClaimedJobRows(rows);
  // UPDATE ... FROM ... RETURNING does not preserve CTE ORDER BY order.
  return decoded
    .map((row): ClaimedJob => ({
      id: row.id,
      payload: row.payload,
      attempts: row.attempts,
      availableAtMs: row.available_at_ms,
      createdAtMs: row.created_at_ms,
    }))
    .toSorted((a, b) => a.availableAtMs - b.availableAtMs || a.id - b.id);
});

const commitOutcomes = Effect.fn("relay.netcup.jobs.commit_outcomes")(function* (
  db: RelayDb.RelayDb["Service"],
  config: QueueConfig,
  outcomes: BatchOutcomes,
) {
  if (outcomes.acked.length > 0) {
    // Fence mutations by (id, attempts) so an expired lease cannot clobber a newer claim.
    yield* db
      .delete(netcupRelayJobs)
      .where(
        or(
          ...outcomes.acked.map((row) =>
            and(eq(netcupRelayJobs.id, row.id), eq(netcupRelayJobs.attempts, row.attempts)),
          ),
        ),
      );
  }
  const commitNowMs = yield* Clock.currentTimeMillis;
  yield* Effect.forEach(
    outcomes.retried,
    Effect.fnUntraced(function* (item) {
      yield* db
        .update(netcupRelayJobs)
        .set({
          availableAtMs: commitNowMs + item.delayMs,
          lockedUntilMs: null,
          lastError: item.lastError,
          updatedAtMs: commitNowMs,
        })
        .where(
          and(eq(netcupRelayJobs.id, item.row.id), eq(netcupRelayJobs.attempts, item.row.attempts)),
        );
    }),
    { concurrency: UPDATE_CONCURRENCY, discard: true },
  );
  yield* Effect.forEach(
    outcomes.deadLettered,
    Effect.fnUntraced(function* (item) {
      yield* db
        .update(netcupRelayJobs)
        .set({
          ...(config.scrubPayloadOnDeadLetter ? { payload: {} } : {}),
          lockedUntilMs: null,
          deadLetteredAtMs: commitNowMs,
          lastError: item.lastError,
          updatedAtMs: commitNowMs,
        })
        .where(
          and(eq(netcupRelayJobs.id, item.row.id), eq(netcupRelayJobs.attempts, item.row.attempts)),
        );
      yield* Effect.logWarning("Dead-lettered Netcup relay job", {
        queue: config.queue,
        jobId: item.row.id,
        attempts: item.row.attempts,
        errorTag: item.lastError,
      });
    }),
    { concurrency: UPDATE_CONCURRENCY, discard: true },
  );
});

const pruneDeadLettered = Effect.fn("relay.netcup.jobs.prune_dead_lettered")(function* (
  db: RelayDb.RelayDb["Service"],
  nowMs: number,
) {
  const cutoffMs = nowMs - DEAD_LETTER_RETENTION_MS;
  yield* db.delete(netcupRelayJobs).where(lt(netcupRelayJobs.deadLetteredAtMs, cutoffMs));
});

const processApnsBatch = Effect.fn("relay.netcup.jobs.process_apns_batch")(function* (
  active: ReadonlyArray<ClaimedJob>,
  outcomes: BatchOutcomes,
) {
  const deliveries = yield* ApnsDeliveries.ApnsDeliveries;
  const groups = new Map<string, Array<ClaimedJob>>();
  for (const row of active) {
    const key = apnsDeviceKey(row.payload);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [row]);
    else group.push(row);
  }
  yield* Effect.forEach(
    [...groups.values()],
    (group) =>
      Effect.forEach(
        group,
        Effect.fnUntraced(function* (row) {
          const exit = yield* deliveries
            .processSignedJob(row.payload)
            .pipe(Effect.withSpan("relay.netcup.jobs.apns.process_message"), Effect.exit);
          if (Exit.isSuccess(exit)) {
            outcomes.acked.push(row);
            return;
          }
          if (Cause.hasInterrupts(exit.cause)) {
            return yield* Effect.interrupt;
          }
          const errorTag = causeErrorTag(exit.cause);
          yield* Effect.logWarning("APNs relay job failed", {
            queue: APNS_QUEUE.queue,
            jobId: row.id,
            attempts: row.attempts,
            errorTag,
          });
          if (errorTag === "ApnsDeliveryJobExpired" || row.attempts > APNS_QUEUE.maxRetries) {
            outcomes.deadLettered.push({ row, lastError: errorTag });
          } else {
            outcomes.retried.push({
              row,
              delayMs: APNS_QUEUE.retryDelayMs,
              lastError: errorTag,
            });
          }
        }),
        { discard: true },
      ),
    { concurrency: UPDATE_CONCURRENCY, discard: true },
  );
});

const runMessageBatch = Effect.fn("relay.netcup.jobs.run_message_batch")(function* <A, E, R>(
  config: QueueConfig,
  active: ReadonlyArray<ClaimedJob>,
  outcomes: BatchOutcomes,
  consumer: (stream: Stream.Stream<Cloudflare.Queues.Message<unknown>>) => Effect.Effect<A, E, R>,
) {
  const entries = active.map((row) => ({
    row,
    decision: null as "ack" | "retry" | null,
    retryDelaySeconds: undefined as number | undefined,
  }));
  const messages: Array<Cloudflare.Queues.Message<unknown>> = entries.map((entry) => ({
    id: String(entry.row.id),
    timestamp: DateTime.toDateUtc(DateTime.makeUnsafe(entry.row.createdAtMs)),
    body: entry.row.payload,
    attempts: entry.row.attempts,
    ack: () => {
      if (entry.decision === null) entry.decision = "ack";
    },
    retry: (options) => {
      if (entry.decision === null) {
        entry.decision = "retry";
        entry.retryDelaySeconds = options?.delaySeconds;
      }
    },
  }));
  const exit = yield* consumer(Stream.fromIterable(messages)).pipe(Effect.exit);
  if (Exit.isFailure(exit)) {
    if (Cause.hasInterrupts(exit.cause)) {
      return yield* Effect.interrupt;
    }
    const errorTag = causeErrorTag(exit.cause);
    yield* Effect.logWarning("Netcup relay job batch failed", {
      queue: config.queue,
      batchSize: entries.length,
      errorTag,
    });
    for (const entry of entries) {
      if (entry.decision === "ack") {
        outcomes.acked.push(entry.row);
      } else if (entry.row.attempts > config.maxRetries) {
        outcomes.deadLettered.push({ row: entry.row, lastError: errorTag });
      } else {
        outcomes.retried.push({
          row: entry.row,
          delayMs: retryDelayMsFor(config, entry.retryDelaySeconds),
          lastError: errorTag,
        });
      }
    }
    return;
  }
  for (const entry of entries) {
    if (entry.decision === "retry") {
      if (entry.row.attempts > config.maxRetries) {
        outcomes.deadLettered.push({ row: entry.row, lastError: "ConsumerRetry" });
      } else {
        outcomes.retried.push({
          row: entry.row,
          delayMs: retryDelayMsFor(config, entry.retryDelaySeconds),
          lastError: "ConsumerRetry",
        });
      }
    } else {
      outcomes.acked.push(entry.row);
    }
  }
});

const runQueueRound = Effect.fn("relay.netcup.jobs.round")(function* <R>(
  db: RelayDb.RelayDb["Service"],
  config: QueueConfig,
  processActive: (
    active: ReadonlyArray<ClaimedJob>,
    outcomes: BatchOutcomes,
  ) => Effect.Effect<void, never, R>,
) {
  const nowMs = yield* Clock.currentTimeMillis;
  const claimed = yield* claimBatch(db, config, nowMs);
  if (claimed.length === 0) return 0;
  const outcomes: BatchOutcomes = { acked: [], retried: [], deadLettered: [] };
  const active: Array<ClaimedJob> = [];
  for (const row of claimed) {
    if (row.attempts > config.maxRetries + 1) {
      outcomes.deadLettered.push({ row, lastError: "ClaimLeaseExhausted" });
    } else {
      active.push(row);
    }
  }
  if (active.length > 0) {
    yield* processActive(active, outcomes);
  }
  yield* commitOutcomes(db, config, outcomes);
  return claimed.length;
});

const loopQueue = <R>(
  db: RelayDb.RelayDb["Service"],
  config: QueueConfig,
  processActive: (
    active: ReadonlyArray<ClaimedJob>,
    outcomes: BatchOutcomes,
  ) => Effect.Effect<void, never, R>,
  options?: { readonly pruneDeadLetters?: boolean },
) =>
  Effect.suspend(() => {
    let nextPruneAtMs = 0;
    return Effect.gen(function* () {
      if (options?.pruneDeadLetters) {
        const nowMs = yield* Clock.currentTimeMillis;
        if (nowMs >= nextPruneAtMs) {
          yield* pruneDeadLettered(db, nowMs).pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterrupts(cause)
                ? Effect.interrupt
                : Effect.logWarning("Failed to prune dead-lettered Netcup relay jobs", {
                    queue: config.queue,
                    errorTag: causeErrorTag(cause),
                  }),
            ),
          );
          nextPruneAtMs = nowMs + DEAD_LETTER_PRUNE_INTERVAL_MS;
        }
      }
      const processed = yield* runQueueRound(db, config, processActive).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterrupts(cause)
            ? Effect.interrupt
            : Effect.logWarning("Netcup relay job worker round failed", {
                queue: config.queue,
                errorTag: causeErrorTag(cause),
              }).pipe(Effect.as(0)),
        ),
      );
      yield* Effect.sleep(processed > 0 ? BUSY_POLL_SLEEP : IDLE_POLL_SLEEP);
    }).pipe(Effect.forever);
  });

export const layer = Layer.effectContext(
  Effect.gen(function* () {
    const db = yield* RelayDb.RelayDb;
    const initSemaphore = yield* Semaphore.make(1);
    let schemaReady = false;

    const ensureReady = Effect.fnUntraced(function* () {
      if (schemaReady) return;
      yield* initSemaphore.withPermits(1)(
        Effect.gen(function* () {
          if (schemaReady) return;
          yield* ensureSchema(db);
          schemaReady = true;
        }),
      );
    });

    const enqueue = Effect.fnUntraced(
      function* (
        queue: QueueName,
        entries: ReadonlyArray<{ dedupeKey: string | null; payload: unknown }>,
      ) {
        if (entries.length === 0) return;
        yield* ensureReady();
        const nowMs = yield* Clock.currentTimeMillis;
        for (const chunk of Arr.chunksOf(entries, SEND_BATCH_CHUNK_SIZE)) {
          yield* db
            .insert(netcupRelayJobs)
            .values(
              chunk.map((entry) => ({
                ...entry,
                queue,
                availableAtMs: nowMs,
                createdAtMs: nowMs,
                updatedAtMs: nowMs,
              })),
            )
            .onConflictDoNothing({
              target: [netcupRelayJobs.queue, netcupRelayJobs.dedupeKey],
              where: activeDedupeWhere,
            });
        }
      },
      (effect, queue) => Effect.mapError(effect, (error) => toSendError(queue, error)),
    );

    const apnsSender = ApnsDeliveryQueue.ApnsDeliveryQueueSender.of({
      send: Effect.fn("relay.netcup.jobs.apns.send")((body) =>
        enqueue("apns", [{ dedupeKey: body.payload.jobId, payload: body }]),
      ),
    });

    const fcmSender = FcmDeliveryQueueSender.FcmDeliveryQueueSender.of({
      send: Effect.fn("relay.netcup.jobs.fcm.send")((body) =>
        enqueue("fcm", [{ dedupeKey: null, payload: body }]),
      ),
    });

    const tunnelReleaseSender = ManagedEndpointReleaseQueue.ManagedEndpointReleaseQueueSender.of({
      sendBatch: Effect.fn("relay.netcup.jobs.tunnel_release.send_batch")((jobs) =>
        enqueue(
          "tunnel_release",
          jobs.map((job) => ({
            dedupeKey: tunnelReleaseDedupeKey(job),
            payload: job,
          })),
        ),
      ),
    });

    return Context.make(ApnsDeliveryQueue.ApnsDeliveryQueueSender, apnsSender).pipe(
      Context.add(FcmDeliveryQueueSender.FcmDeliveryQueueSender, fcmSender),
      Context.add(
        ManagedEndpointReleaseQueue.ManagedEndpointReleaseQueueSender,
        tunnelReleaseSender,
      ),
    );
  }),
);

export const run = Effect.gen(function* () {
  const db = yield* RelayDb.RelayDb;
  yield* ensureSchema(db);
  yield* Effect.all(
    [
      loopQueue(db, APNS_QUEUE, processApnsBatch),
      loopQueue(db, FCM_QUEUE, (active, outcomes) =>
        runMessageBatch(FCM_QUEUE, active, outcomes, FcmDeliveryQueueConsumer.processBatch),
      ),
      loopQueue(
        db,
        TUNNEL_RELEASE_QUEUE,
        (active, outcomes) =>
          runMessageBatch(
            TUNNEL_RELEASE_QUEUE,
            active,
            outcomes,
            ManagedEndpointReleaseQueue.processBatch,
          ),
        { pruneDeadLetters: true },
      ),
    ],
    { concurrency: "unbounded", discard: true },
  );
});
