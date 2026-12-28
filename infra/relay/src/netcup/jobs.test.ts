import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Queue from "effect/Queue";
import * as References from "effect/References";
import * as TestClock from "effect/testing/TestClock";

import { sanitizeAgentActivityAggregateState } from "../agentActivity/agentActivityPayloads.ts";
import { statusForPhase } from "../agentActivity/agentActivityAggregate.ts";

import * as ApnsDeliveryQueue from "../agentActivity/ApnsDeliveryQueue.ts";
import {
  expiresAtForJob,
  makeApnsDeliveryJobPayload,
  signApnsDeliveryJob,
} from "../agentActivity/apnsDeliveryJobs.ts";
import * as DeliveryAttempts from "../agentActivity/DeliveryAttempts.ts";
import * as FcmDeliveryQueueSender from "../agentActivity/FcmDeliveryQueueSender.ts";
import * as RelayDb from "../db.ts";
import * as ManagedEndpointReleaseQueue from "../environments/ManagedEndpointReleaseQueue.ts";
import * as RelaySchema from "../persistence/schema.ts";
import * as Boundaries from "../../testkit/story/Boundaries.ts";
import * as Crypto from "../../testkit/story/Crypto.ts";
import * as Story from "../../testkit/story/Story.ts";
import * as Jobs from "./jobs.ts";

const START_TIME = Date.parse("2026-12-20T12:00:00.000Z");

interface JobRow {
  readonly id: string;
  readonly queue: string;
  readonly dedupe_key: string | null;
  readonly payload: unknown;
  readonly attempts: number;
  readonly available_at_ms: string;
  readonly locked_until_ms: string | null;
  readonly dead_lettered_at_ms: string | null;
  readonly last_error: string | null;
}

const listJobs = (pg: Boundaries.RelayTestContext["pg"], queue?: string) =>
  Effect.promise(async () => {
    const result =
      queue === undefined
        ? await pg.query<JobRow>("select * from netcup_relay_jobs order by id asc")
        : await pg.query<JobRow>(
            "select * from netcup_relay_jobs where queue = $1 order by id asc",
            [queue],
          );
    return result.rows;
  });

const makeLogCapture = () => {
  const entries: Array<string> = [];
  const layer = Logger.layer([
    Logger.make(({ message, fiber }) => {
      const text = Array.isArray(message) ? message.map(String).join(" ") : String(message);
      const annotations = Object.entries(fiber.getRef(References.CurrentLogAnnotations))
        .map(([key, value]) => `${key}=${String(value)}`)
        .join(" ");
      entries.push(annotations ? `${text} ${annotations}` : text);
    }),
  ]);
  return { entries, layer };
};

const makeHarness = Effect.gen(function* () {
  yield* TestClock.setTime(START_TIME);
  const ctx = yield* Boundaries.makeRelayTestContext();
  const baseClock = yield* Clock.Clock;
  const parked = yield* Queue.unbounded<number>();
  const pending: Array<number> = [];

  const trackingClock: Clock.Clock = {
    currentTimeMillisUnsafe: () => baseClock.currentTimeMillisUnsafe(),
    currentTimeMillis: baseClock.currentTimeMillis,
    currentTimeNanosUnsafe: () => baseClock.currentTimeNanosUnsafe(),
    currentTimeNanos: baseClock.currentTimeNanos,
    monotonicTimeNanosUnsafe: () => baseClock.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: baseClock.monotonicTimeNanos,
    sleep: (duration) => {
      const millis = Duration.toMillis(duration);
      if (millis > 1_000) return baseClock.sleep(duration);
      const wakeAt = baseClock.currentTimeMillisUnsafe() + millis;
      pending.push(wakeAt);
      return Queue.offer(parked, wakeAt).pipe(Effect.andThen(baseClock.sleep(duration)));
    },
  };

  const layerDb = Layer.succeed(RelayDb.RelayDb, Context.get(ctx.runtimeContext, RelayDb.RelayDb));
  const sendersContext = yield* Layer.build(Jobs.layer.pipe(Layer.provide(layerDb)));
  const runContext = Context.merge(ctx.runtimeContext, sendersContext).pipe(
    Context.add(Clock.Clock, trackingClock),
  );
  const logs = makeLogCapture();

  const waitForLoops = (count: number) =>
    Effect.forEach(Array.from({ length: count }), () => Queue.take(parked), { discard: true });

  const startWorker = Effect.gen(function* () {
    const fiber = yield* Effect.forkScoped(
      Jobs.run.pipe(Effect.provide(runContext), Effect.provide(logs.layer)),
    );
    yield* waitForLoops(3);
    return fiber;
  });

  const advance = (duration: Duration.Input) =>
    Effect.gen(function* () {
      const target =
        baseClock.currentTimeMillisUnsafe() + Duration.toMillis(Duration.fromInputUnsafe(duration));
      while (true) {
        const nextDue = pending.length === 0 ? undefined : Math.min(...pending);
        if (nextDue === undefined || nextDue > target) {
          const remaining = target - baseClock.currentTimeMillisUnsafe();
          if (remaining > 0) yield* TestClock.adjust(Duration.millis(remaining));
          return;
        }
        const dueCount = pending.filter((wakeAt) => wakeAt <= nextDue).length;
        for (let i = pending.length - 1; i >= 0; i -= 1) {
          if (pending[i]! <= nextDue) pending.splice(i, 1);
        }
        const step = nextDue - baseClock.currentTimeMillisUnsafe();
        if (step > 0) yield* TestClock.adjust(Duration.millis(step));
        yield* waitForLoops(dueCount);
      }
    });

  return {
    ctx,
    logs,
    sendersContext,
    runContext,
    startWorker,
    advance,
    stopWorker: (fiber: Fiber.Fiber<void, unknown>) => Fiber.interrupt(fiber),
  };
});

describe("Netcup PostgreSQL relay queues", () => {
  it.effect(
    "deduplicates APNs enqueues, retries in-flight claims with 30s backoff, scrubs expired jobs, and logs no plaintext",
    () =>
      Effect.gen(function* () {
        const { ctx, logs, sendersContext, startWorker, advance, stopWorker } = yield* makeHarness;
        const apnsSender = Context.get(sendersContext, ApnsDeliveryQueue.ApnsDeliveryQueueSender);
        const nowIso = DateTime.formatIso(DateTime.makeUnsafe(START_TIME));
        const secretToken = "apns-secret-token-xyz";
        const secretTitle = "Private APNs Headline";

        yield* Effect.promise(() =>
          ctx.db.insert(RelaySchema.relayMobileDevices).values({
            userId: "user-apns",
            deviceId: "ios-1",
            label: "Test Phone",
            platform: "ios",
            iosMajorVersion: 18,
            bundleId: "com.t3tools.t3code",
            apsEnvironment: "production",
            pushToken: secretToken,
            preferencesJson: Story.ALL_ENABLED_PREFERENCES,
            createdAt: nowIso,
            updatedAt: nowIso,
          }),
        );
        yield* Effect.promise(() =>
          ctx.db.insert(RelaySchema.relayLiveActivities).values({
            userId: "user-apns",
            deviceId: "ios-1",
            activityPushToken: secretToken,
            createdAt: nowIso,
            updatedAt: nowIso,
          }),
        );

        const state = Crypto.makeActivityState(EnvironmentId.make("env-apns"), "thread-1", {
          phase: "waiting_for_approval",
          headline: secretTitle,
          updatedAt: nowIso,
        });
        yield* Effect.promise(() =>
          ctx.db.insert(RelaySchema.relayEnvironmentLinks).values({
            userId: "user-apns",
            environmentId: "env-apns",
            environmentPublicKey: "pk-apns",
            endpointHttpBaseUrl: "https://host.example.test",
            endpointWsBaseUrl: "wss://host.example.test",
            endpointProviderKind: "manual",
            createdAt: nowIso,
            updatedAt: nowIso,
          }),
        );
        yield* Effect.promise(() =>
          ctx.db.insert(RelaySchema.relayAgentActivityRows).values({
            environmentId: "env-apns",
            environmentPublicKey: "pk-apns",
            threadId: "thread-1",
            stateJson: state,
            createdAt: nowIso,
            updatedAt: nowIso,
          }),
        );

        const signed = yield* ctx.run(
          signApnsDeliveryJob({
            secret: ctx.config.apnsDeliveryJobSigningSecret,
            payload: makeApnsDeliveryJobPayload({
              jobId: "apns-job-1",
              kind: "live_activity_update",
              userId: "user-apns",
              deviceId: "ios-1",
              token: secretToken,
              bundleId: "com.t3tools.t3code",
              apsEnvironment: "production",
              aggregate: sanitizeAgentActivityAggregateState({
                title: secretTitle,
                subtitle: "Approval required",
                activeCount: 1,
                updatedAt: nowIso,
                activities: [
                  {
                    environmentId: state.environmentId,
                    threadId: state.threadId,
                    projectTitle: state.projectTitle,
                    threadTitle: state.threadTitle,
                    modelTitle: state.modelTitle,
                    phase: state.phase,
                    status: statusForPhase(state.phase),
                    updatedAt: state.updatedAt,
                    deepLink: state.deepLink,
                  },
                ],
              }),
              // Updates without an alert skip the claim this test holds.
              alert: { title: secretTitle, body: "Approval required" },
              createdAt: nowIso,
              expiresAt: expiresAtForJob(START_TIME),
            }),
          }),
        );

        yield* apnsSender.send(signed);
        yield* apnsSender.send(signed);
        const queued = yield* listJobs(ctx.pg, "apns");
        expect(queued).toHaveLength(1);
        expect(queued[0]?.dedupe_key).toBe("apns-job-1");

        const claimResult = yield* ctx.run(
          Effect.flatMap(DeliveryAttempts.DeliveryAttempts, (attempts) =>
            attempts.claimSourceJob({
              sourceJobId: "apns-job-1",
              kind: "live_activity_update",
              userId: "user-apns",
              deviceId: "ios-1",
              environmentId: null,
              threadId: null,
              token: secretToken,
            }),
          ),
        );
        expect(claimResult).toBe("claimed");

        const worker = yield* startWorker;
        const retried = yield* listJobs(ctx.pg, "apns");
        expect(retried).toHaveLength(1);
        expect(retried[0]?.attempts).toBe(1);
        expect(retried[0]?.last_error).toBe("ApnsDeliveryJobClaimInFlight");
        expect(Number(retried[0]?.available_at_ms)).toBe(START_TIME + 30_000);
        expect(ctx.http.apnsRequests).toHaveLength(0);

        yield* advance("15 seconds");
        expect((yield* listJobs(ctx.pg, "apns"))[0]?.attempts).toBe(1);
        expect(ctx.http.apnsRequests).toHaveLength(0);

        yield* Effect.promise(() =>
          ctx.pg.query("delete from relay_delivery_attempts where source_job_id = 'apns-job-1'"),
        );
        yield* advance("16 seconds");
        expect(yield* listJobs(ctx.pg, "apns")).toHaveLength(0);
        expect(ctx.http.apnsRequests).toHaveLength(1);

        const expiredSigned = yield* ctx.run(
          signApnsDeliveryJob({
            secret: ctx.config.apnsDeliveryJobSigningSecret,
            payload: makeApnsDeliveryJobPayload({
              jobId: "apns-job-expired",
              kind: "push_notification",
              userId: "user-apns",
              deviceId: "ios-1",
              token: secretToken,
              aggregate: null,
              notification: {
                title: secretTitle,
                body: "Expired secret body",
                environmentId: "env-apns",
                threadId: "thread-1",
                deepLink: "/threads/thread-1",
              },
              createdAt: DateTime.formatIso(DateTime.makeUnsafe(START_TIME - 60_000)),
              expiresAt: DateTime.formatIso(DateTime.makeUnsafe(START_TIME - 1_000)),
            }),
          }),
        );
        yield* apnsSender.send(expiredSigned);
        yield* advance("1 second");
        const dead = yield* listJobs(ctx.pg, "apns");
        expect(dead).toHaveLength(1);
        expect(dead[0]?.last_error).toBe("ApnsDeliveryJobExpired");
        expect(dead[0]?.dead_lettered_at_ms).not.toBeNull();
        expect(dead[0]?.payload).toEqual({});

        const combinedLogs = logs.entries.join("\n");
        expect(combinedLogs).not.toContain(secretToken);
        expect(combinedLogs).not.toContain(secretTitle);
        expect(combinedLogs).not.toContain(signed.signature);
        expect(combinedLogs).not.toContain("Expired secret body");

        yield* stopWorker(worker);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "coalesces FCM batches, retries failures with 30s backoff, dead-letters after max retries, prunes expired dead letters, and logs no plaintext",
    () =>
      Effect.gen(function* () {
        const { ctx, logs, sendersContext, startWorker, advance, stopWorker } = yield* makeHarness;
        const fcmSender = Context.get(
          sendersContext,
          FcmDeliveryQueueSender.FcmDeliveryQueueSender,
        );
        const nowIso = DateTime.formatIso(DateTime.makeUnsafe(START_TIME));
        const secretToken = "fcm-secret-token-abc";
        const secretHeadline = "Private FCM Headline";

        yield* Effect.promise(() =>
          ctx.db.insert(RelaySchema.relayMobileDevices).values({
            userId: "user-fcm",
            deviceId: "android-1",
            label: "Pixel",
            platform: "android",
            androidApiLevel: 35,
            appVersion: "2.4.0",
            pushToken: secretToken,
            preferencesJson: Story.ALL_ENABLED_PREFERENCES,
            createdAt: nowIso,
            updatedAt: nowIso,
          }),
        );
        yield* Effect.promise(() =>
          ctx.db.insert(RelaySchema.relayEnvironmentLinks).values({
            userId: "user-fcm",
            environmentId: "env-fcm",
            environmentPublicKey: "pk-fcm",
            endpointHttpBaseUrl: "https://host.example.test",
            endpointWsBaseUrl: "wss://host.example.test",
            endpointProviderKind: "manual",
            createdAt: nowIso,
            updatedAt: nowIso,
          }),
        );
        const completedState = Crypto.makeActivityState(EnvironmentId.make("env-fcm"), "thread-1", {
          phase: "completed",
          headline: secretHeadline,
          updatedAt: DateTime.formatIso(DateTime.makeUnsafe(START_TIME + 1_000)),
        });
        yield* Effect.promise(() =>
          ctx.db.insert(RelaySchema.relayAgentActivityRows).values({
            environmentId: "env-fcm",
            environmentPublicKey: "pk-fcm",
            threadId: "thread-1",
            stateJson: completedState,
            createdAt: nowIso,
            updatedAt: completedState.updatedAt,
          }),
        );

        const runningState = Crypto.makeActivityState(EnvironmentId.make("env-fcm"), "thread-1", {
          phase: "running",
          headline: "Step 1",
          updatedAt: nowIso,
        });
        yield* fcmSender.send({
          userId: "user-fcm",
          deviceId: "android-1",
          token: secretToken,
          state: runningState,
          queuedAt: START_TIME,
        });
        yield* fcmSender.send({
          userId: "user-fcm",
          deviceId: "android-1",
          token: secretToken,
          state: completedState,
          queuedAt: START_TIME + 1_000,
        });

        const worker = yield* startWorker;
        expect(yield* listJobs(ctx.pg, "fcm")).toHaveLength(0);
        expect(ctx.http.fcmRequests).toHaveLength(1);

        ctx.http.setFcmResponder(() => new Response("server error", { status: 500 }));
        const failingState = Crypto.makeActivityState(EnvironmentId.make("env-fcm"), "thread-2", {
          phase: "waiting_for_approval",
          headline: secretHeadline,
          updatedAt: DateTime.formatIso(DateTime.makeUnsafe(START_TIME + 2_000)),
        });
        yield* Effect.promise(() =>
          ctx.db.insert(RelaySchema.relayAgentActivityRows).values({
            environmentId: "env-fcm",
            environmentPublicKey: "pk-fcm",
            threadId: "thread-2",
            stateJson: failingState,
            createdAt: nowIso,
            updatedAt: failingState.updatedAt,
          }),
        );
        yield* fcmSender.send({
          userId: "user-fcm",
          deviceId: "android-1",
          token: secretToken,
          state: failingState,
          queuedAt: START_TIME,
        });

        yield* advance("1 second");
        expect((yield* listJobs(ctx.pg, "fcm"))[0]?.attempts).toBe(1);
        for (let attempt = 2; attempt <= 6; attempt += 1) {
          yield* advance("30 seconds");
          const rows = yield* listJobs(ctx.pg, "fcm");
          expect(rows[0]?.attempts).toBe(attempt);
          if (attempt < 6) {
            expect(rows[0]?.dead_lettered_at_ms).toBeNull();
          }
        }
        const dead = yield* listJobs(ctx.pg, "fcm");
        expect(dead).toHaveLength(1);
        expect(dead[0]?.dead_lettered_at_ms).not.toBeNull();
        expect(dead[0]?.payload).toEqual({});
        expect(ctx.http.fcmRequests).toHaveLength(7);

        yield* advance("30 seconds");
        expect(ctx.http.fcmRequests).toHaveLength(7);

        const combinedLogs = logs.entries.join("\n");
        expect(combinedLogs).not.toContain(secretToken);
        expect(combinedLogs).not.toContain(secretHeadline);

        yield* stopWorker(worker);

        yield* Effect.promise(() =>
          ctx.pg.query(
            `insert into netcup_relay_jobs (queue, payload, attempts, available_at_ms, dead_lettered_at_ms, last_error, created_at_ms, updated_at_ms)
             values
               ('fcm', '{}'::jsonb, 6, $1, $2, 'OldDead', $1, $2),
               ('fcm', '{}'::jsonb, 6, $1, $3, 'RecentDead', $1, $3)`,
            [START_TIME, START_TIME - 25 * 60 * 60 * 1_000, START_TIME - 23 * 60 * 60 * 1_000],
          ),
        );
        const pruneWorker = yield* startWorker;
        const surviving = yield* listJobs(ctx.pg, "fcm");
        expect(surviving.map((row) => row.last_error)).toEqual(["ConsumerRetry", "RecentDead"]);
        yield* stopWorker(pruneWorker);
      }).pipe(Effect.scoped),
  );

  it.effect("deduplicates tunnel release jobs and honors Cloudflare 429 retry delaySeconds", () =>
    Effect.gen(function* () {
      const { ctx, sendersContext, startWorker, advance, stopWorker } = yield* makeHarness;
      const releaseSender = Context.get(
        sendersContext,
        ManagedEndpointReleaseQueue.ManagedEndpointReleaseQueueSender,
      );
      const nowIso = DateTime.formatIso(DateTime.makeUnsafe(START_TIME));

      ctx.cloudflare.tunnels.set("tun-429", {
        id: "tun-429",
        name: "t3coderelay-managedendpoint-dev-test-1111111111111111",
        status: "down",
        createdAt: "2026-12-20T10:00:00.000Z",
        connsInactiveAt: "2026-12-20T10:00:00.000Z",
        deletedAt: null,
        connections: 0,
        token: "tok-429",
        ingress: [],
      });
      yield* Effect.promise(() =>
        ctx.db.insert(RelaySchema.relayManagedEndpointAllocations).values({
          userId: "user-1",
          environmentId: "env-1",
          hostname: "env-1.tunnels.example.test",
          tunnelId: "tun-429",
          tunnelName: "t3coderelay-managedendpoint-dev-test-1111111111111111",
          readyAt: "2026-12-20T10:00:00.000Z",
          recoveryEnabledAt: "2026-12-20T10:00:00.000Z",
          recoveryEnvironmentPublicKey: "pk-1",
          generation: 1,
          createdAt: nowIso,
          updatedAt: nowIso,
        }),
      );

      const job: ManagedEndpointReleaseQueue.ReleaseJob = {
        userId: "user-1",
        environmentId: "env-1",
        tunnelId: "tun-429",
        status: "down",
        inactiveBefore: "2026-12-20T11:55:00.000Z",
        legacy: false,
      };
      yield* releaseSender.sendBatch([job, job]);
      yield* releaseSender.sendBatch([job]);
      expect(yield* listJobs(ctx.pg, "tunnel_release")).toHaveLength(1);

      ctx.cloudflare.onTunnelOp = (op) =>
        op === "tunnel.delete"
          ? Effect.fail({
              _tag: "ManagedEndpointTunnelClientError" as const,
              operation: "delete" as const,
              tunnelId: "tun-429",
              cause: { _tag: "TooManyRequests", status: 429 },
            } as never)
          : undefined;

      const worker = yield* startWorker;
      const retried = yield* listJobs(ctx.pg, "tunnel_release");
      expect(retried).toHaveLength(1);
      expect(retried[0]?.attempts).toBe(1);
      expect(Number(retried[0]?.available_at_ms)).toBe(START_TIME + 120_000);

      yield* advance("60 seconds");
      expect((yield* listJobs(ctx.pg, "tunnel_release"))[0]?.attempts).toBe(1);

      ctx.cloudflare.onTunnelOp = undefined;
      yield* advance("61 seconds");
      expect(yield* listJobs(ctx.pg, "tunnel_release")).toHaveLength(0);
      expect(ctx.cloudflare.tunnels.get("tun-429")?.deletedAt).not.toBeNull();

      yield* stopWorker(worker);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "skips active leases, reclaims expired leases, and dead-letters exhausted leases without deleting",
    () =>
      Effect.gen(function* () {
        const { ctx, sendersContext, startWorker, advance, stopWorker } = yield* makeHarness;
        const releaseSender = Context.get(
          sendersContext,
          ManagedEndpointReleaseQueue.ManagedEndpointReleaseQueueSender,
        );
        const nowIso = DateTime.formatIso(DateTime.makeUnsafe(START_TIME));

        for (const [id, suffix] of [
          ["tun-locked", "2222222222222222"],
          ["tun-free", "3333333333333333"],
          ["tun-exhausted", "4444444444444444"],
        ] as const) {
          const name = `t3coderelay-managedendpoint-dev-test-${suffix}`;
          ctx.cloudflare.tunnels.set(id, {
            id,
            name,
            status: "down",
            createdAt: "2026-12-20T10:00:00.000Z",
            connsInactiveAt: "2026-12-20T10:00:00.000Z",
            deletedAt: null,
            connections: 0,
            token: `tok-${id}`,
            ingress: [],
          });
          yield* Effect.promise(() =>
            ctx.db.insert(RelaySchema.relayManagedEndpointAllocations).values({
              userId: "user-1",
              environmentId: id,
              hostname: `${id}.tunnels.example.test`,
              tunnelId: id,
              tunnelName: name,
              readyAt: "2026-12-20T10:00:00.000Z",
              recoveryEnabledAt: "2026-12-20T10:00:00.000Z",
              recoveryEnvironmentPublicKey: `pk-${id}`,
              generation: 1,
              createdAt: nowIso,
              updatedAt: nowIso,
            }),
          );
        }

        yield* releaseSender.sendBatch([
          {
            userId: "user-1",
            environmentId: "tun-locked",
            tunnelId: "tun-locked",
            status: "down",
            inactiveBefore: "2026-12-20T11:55:00.000Z",
            legacy: false,
          },
          {
            userId: "user-1",
            environmentId: "tun-free",
            tunnelId: "tun-free",
            status: "down",
            inactiveBefore: "2026-12-20T11:55:00.000Z",
            legacy: false,
          },
          {
            userId: "user-1",
            environmentId: "tun-exhausted",
            tunnelId: "tun-exhausted",
            status: "down",
            inactiveBefore: "2026-12-20T11:55:00.000Z",
            legacy: false,
          },
        ]);

        yield* Effect.promise(() =>
          ctx.pg.query(
            "update netcup_relay_jobs set locked_until_ms = $1 where dedupe_key like '%tun-locked'",
            [START_TIME + 120_000],
          ),
        );
        yield* Effect.promise(() =>
          ctx.pg.query(
            "update netcup_relay_jobs set attempts = 6, locked_until_ms = $1 where dedupe_key like '%tun-exhausted'",
            [START_TIME - 1_000],
          ),
        );

        const worker = yield* startWorker;
        expect(ctx.cloudflare.tunnels.get("tun-free")?.deletedAt).not.toBeNull();
        expect(ctx.cloudflare.tunnels.get("tun-locked")?.deletedAt).toBeNull();
        expect(ctx.cloudflare.tunnels.get("tun-exhausted")?.deletedAt).toBeNull();

        const afterFirstTick = yield* listJobs(ctx.pg, "tunnel_release");
        const lockedRow = afterFirstTick.find((row) => row.dedupe_key?.endsWith("tun-locked"));
        const exhaustedRow = afterFirstTick.find((row) =>
          row.dedupe_key?.endsWith("tun-exhausted"),
        );
        expect(lockedRow?.attempts).toBe(0);
        expect(exhaustedRow?.last_error).toBe("ClaimLeaseExhausted");
        expect(exhaustedRow?.dead_lettered_at_ms).not.toBeNull();

        yield* advance("121 seconds");
        expect(ctx.cloudflare.tunnels.get("tun-locked")?.deletedAt).not.toBeNull();
        expect(ctx.cloudflare.tunnels.get("tun-exhausted")?.deletedAt).toBeNull();

        const finalRows = yield* listJobs(ctx.pg, "tunnel_release");
        expect(finalRows).toHaveLength(1);
        expect(finalRows[0]?.last_error).toBe("ClaimLeaseExhausted");

        yield* stopWorker(worker);
      }).pipe(Effect.scoped),
  );
});
