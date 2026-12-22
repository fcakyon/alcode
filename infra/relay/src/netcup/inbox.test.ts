import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { RELAY_HOOK_DELIVERY_HEADER } from "@t3tools/shared/relayJwt";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { makeTestHost, TEST_RELAY_ISSUER } from "../../testkit/story/Crypto.ts";
import * as CloudMintSigner from "../auth/CloudMintSigner.ts";
import { signDeliveryProof } from "../hooks/deliveryProof.ts";
import { layerWebcrypto } from "../runtime.ts";
import * as HookInbox from "../hooks/HookInbox.ts";
import type { HeldHook } from "../hooks/HookInboxStore.ts";
import * as Inbox from "./inbox.ts";

const makeMint = () => {
  const host = makeTestHost();
  return CloudMintSigner.make({
    cloudMintPrivateKey: Redacted.make(host.privateKeyPem),
    cloudMintPublicKey: host.publicKeyPem,
  }).pipe(Effect.provide(layerWebcrypto));
};
const mint = makeMint();
const runInbox = Inbox.run.pipe(Effect.provideServiceEffect(CloudMintSigner.CloudMintSigner, mint));

const KEY_A = "0123456789abcdef";
const KEY_B = "fedcba9876543210";
const BASE_URL = "https://env-a.example.test/";
const BASE_URL_B = "https://env-b.example.test/";

const keyForIndex = (index: number) => index.toString(16).padStart(16, "0");

const makeHook = (id: string, overrides: Partial<HeldHook> = {}) =>
  Effect.map(Clock.currentTimeMillis, (now): HeldHook => ({
    id,
    receivedAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
    method: "POST",
    rawHookId: "hook-1",
    rawToken: "tok%2Fen",
    hookKey: "hook-1",
    query: "a=1&b=2",
    headers: { "content-type": "application/octet-stream", "x-sig": `sig-${id}` },
    body: new Uint8Array([0, 255, 10, 13]),
    ...overrides,
  }));

const setInboxDirEnv = (dir: string | undefined) => {
  const previous = process.env.CONNECT_INBOX_DIR;
  if (dir === undefined) delete process.env.CONNECT_INBOX_DIR;
  else process.env.CONNECT_INBOX_DIR = dir;
  return previous;
};

const withTempInboxDir = <A, E, R>(use: (dir: string) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-netcup-inbox-" });
    const previous = setInboxDirEnv(dir);
    return yield* use(dir).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          setInboxDirEnv(previous);
        }),
      ),
    );
  });

const readBytes = (request: Parameters<Parameters<typeof HttpClient.make>[0]>[0]) =>
  Effect.sync(() => {
    if (request.body._tag === "Uint8Array") return request.body.body;
    return new Uint8Array(0);
  });

const expectResponse = (
  request: Parameters<Parameters<typeof HttpClient.make>[0]>[0],
  status: number,
) => Effect.succeed(HttpClientResponse.fromWeb(request, new Response("", { status })));

describe("netcup/inbox", () => {
  it.effect("rejects invalid endpoint keys on hold, wake, and clear without creating files", () =>
    withTempInboxDir((dir) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const inbox = yield* HookInbox.HookInbox;
        const hook = yield* makeHook("invalid-key-hook");
        const invalidKeys = ["", "../escape", "0123456789ABCDEF", "short", `${KEY_A}.sqlite`];
        for (const endpointKey of invalidKeys) {
          const holdExit = yield* Effect.exit(inbox.hold({ endpointKey, baseUrl: BASE_URL, hook }));
          expect(Exit.isFailure(holdExit)).toBe(true);
          const wakeExit = yield* Effect.exit(inbox.wake({ endpointKey, baseUrl: BASE_URL }));
          expect(Exit.isFailure(wakeExit)).toBe(true);
          const clearExit = yield* Effect.exit(inbox.clear({ endpointKey }));
          expect(Exit.isFailure(clearExit)).toBe(true);
        }
        expect(yield* fs.readDirectory(dir)).toEqual([]);
      }).pipe(Effect.provide(Inbox.layer)),
    ).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "delivers FIFO byte-for-byte, backs off on 530, skips busy 429 hook, and clears pending state",
    () =>
      withTempInboxDir(() =>
        Effect.gen(function* () {
          const delivered = yield* Queue.unbounded<{
            readonly deliveryId: string;
            readonly url: string;
            readonly sig: string | undefined;
            readonly body: ReadonlyArray<number>;
            readonly status: number;
          }>();
          let stage: "offline" | "busy" | "online" = "offline";
          const httpClient = HttpClient.make((request) =>
            Effect.gen(function* () {
              const deliveryId = request.headers["x-t3-relay-delivery-id"] ?? "";
              const body = yield* readBytes(request);
              const isStuck = request.url.includes("/api/hooks/stuck/");
              const status = stage === "offline" ? 530 : stage === "busy" && isStuck ? 429 : 200;
              yield* Queue.offer(delivered, {
                deliveryId,
                url: request.url,
                sig: request.headers["x-sig"],
                body: Array.from(body),
                status,
              });
              return yield* expectResponse(request, status);
            }),
          );

          const inbox = yield* HookInbox.HookInbox;
          const schedulerFiber = yield* Effect.forkScoped(
            runInbox.pipe(Effect.provideService(HttpClient.HttpClient, httpClient)),
          );

          const stuck = yield* makeHook("stuck-1", { rawHookId: "stuck", hookKey: "stuck" });
          const other = yield* makeHook("other-1", { rawHookId: "other", hookKey: "other" });
          expect(yield* inbox.hold({ endpointKey: KEY_A, baseUrl: BASE_URL, hook: stuck })).toBe(
            true,
          );
          expect(yield* inbox.hold({ endpointKey: KEY_A, baseUrl: BASE_URL, hook: other })).toBe(
            true,
          );

          yield* TestClock.adjust("10 seconds");
          const first = yield* Queue.take(delivered);
          expect(first).toEqual({
            deliveryId: "stuck-1",
            url: `${BASE_URL}api/hooks/stuck/tok%2Fen?a=1&b=2`,
            sig: "sig-stuck-1",
            body: [0, 255, 10, 13],
            status: 530,
          });

          stage = "busy";
          yield* TestClock.adjust("10 seconds");
          const busyAttempt = yield* Queue.take(delivered);
          const passedOther = yield* Queue.take(delivered);
          expect(busyAttempt.deliveryId).toBe("stuck-1");
          expect(busyAttempt.status).toBe(429);
          expect(passedOther).toEqual({
            deliveryId: "other-1",
            url: `${BASE_URL}api/hooks/other/tok%2Fen?a=1&b=2`,
            sig: "sig-other-1",
            body: [0, 255, 10, 13],
            status: 200,
          });

          stage = "online";
          yield* TestClock.adjust("30 seconds");
          const retryBusy = yield* Queue.take(delivered);
          expect(retryBusy.deliveryId).toBe("stuck-1");
          expect(retryBusy.status).toBe(200);

          expect(yield* inbox.wake({ endpointKey: KEY_A, baseUrl: BASE_URL })).toBe(false);
          yield* Fiber.interrupt(schedulerFiber);
        }).pipe(Effect.provide(Inbox.layer)),
      ).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("recovers persisted webhooks on boot and ignores non-matching directory entries", () =>
    withTempInboxDir((dir) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const held = yield* makeHook("boot-hook-1");
        const claims = {
          issuer: TEST_RELAY_ISSUER,
          environmentId: "env-a",
          deliveryId: held.id,
          receivedAt: held.receivedAt,
          hookId: held.rawHookId,
          jti: "boot-proof",
        };
        const proof = yield* signDeliveryProof(yield* makeMint(), claims);
        const hook = { ...held, headers: { ...held.headers, [RELAY_HOOK_DELIVERY_HEADER]: proof } };

        const firstScope = yield* Scope.make();
        const firstContext = yield* Layer.buildWithScope(Inbox.layer, firstScope);
        yield* HookInbox.HookInbox.pipe(
          Effect.flatMap((inbox) => inbox.hold({ endpointKey: KEY_A, baseUrl: BASE_URL, hook })),
          Effect.provide(firstContext),
        );
        yield* Scope.close(firstScope, Exit.void);

        yield* fs.writeFileString(path.join(dir, "jobs.sqlite"), "not-an-inbox");
        yield* fs.writeFileString(path.join(dir, "INVALID.sqlite"), "not-an-inbox");
        yield* fs.makeDirectory(path.join(dir, "nested"));

        const delivered = yield* Queue.unbounded<Readonly<Record<string, string>>>();
        const httpClient = HttpClient.make((request) =>
          Queue.offer(delivered, request.headers).pipe(
            Effect.andThen(expectResponse(request, 200)),
          ),
        );

        const secondScope = yield* Scope.make();
        const secondContext = yield* Layer.buildWithScope(Inbox.layer, secondScope);
        const schedulerFiber = yield* Effect.forkScoped(
          runInbox.pipe(
            Effect.provide(secondContext),
            Effect.provideService(HttpClient.HttpClient, httpClient),
          ),
        );

        const headers = yield* Queue.take(delivered);
        expect(headers["x-t3-relay-delivery-id"]).toBe(held.id);
        expect(headers[RELAY_HOOK_DELIVERY_HEADER]).toBe(
          yield* signDeliveryProof(yield* mint, claims),
        );
        yield* Fiber.interrupt(schedulerFiber);
        yield* Scope.close(secondScope, Exit.void);
      }),
    ).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "reruns immediately with the updated baseUrl when wake arrives during a failing send",
    () =>
      withTempInboxDir(() =>
        Effect.gen(function* () {
          const firstStarted = yield* Deferred.make<void>();
          const releaseFirst = yield* Deferred.make<void>();
          const calls = yield* Queue.unbounded<{
            readonly url: string;
            readonly attempt: number;
          }>();
          let attempt = 0;
          const httpClient = HttpClient.make((request) =>
            Effect.gen(function* () {
              attempt += 1;
              const current = attempt;
              yield* Queue.offer(calls, { url: request.url, attempt: current });
              if (current === 1) {
                yield* Deferred.succeed(firstStarted, undefined);
                yield* Deferred.await(releaseFirst);
                return yield* expectResponse(request, 530);
              }
              return yield* expectResponse(request, 200);
            }),
          );

          const inbox = yield* HookInbox.HookInbox;
          const schedulerFiber = yield* Effect.forkScoped(
            runInbox.pipe(Effect.provideService(HttpClient.HttpClient, httpClient)),
          );

          expect(
            yield* inbox.hold({
              endpointKey: KEY_A,
              baseUrl: BASE_URL,
              hook: yield* makeHook("wake-race-1"),
            }),
          ).toBe(true);
          expect(yield* inbox.wake({ endpointKey: KEY_A, baseUrl: BASE_URL })).toBe(true);

          yield* Deferred.await(firstStarted);
          const firstCall = yield* Queue.take(calls);
          expect(firstCall.url.startsWith(BASE_URL)).toBe(true);

          expect(yield* inbox.wake({ endpointKey: KEY_A, baseUrl: BASE_URL_B })).toBe(true);
          yield* Deferred.succeed(releaseFirst, undefined);

          const secondCall = yield* Queue.take(calls);
          expect(secondCall.url.startsWith(BASE_URL_B)).toBe(true);
          yield* Fiber.interrupt(schedulerFiber);
        }).pipe(Effect.provide(Inbox.layer)),
      ).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "avoids creating files on empty wake or clear and isolates in-flight clear to one endpoint",
    () =>
      withTempInboxDir((dir) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const inbox = yield* HookInbox.HookInbox;

          expect(yield* inbox.wake({ endpointKey: KEY_A, baseUrl: BASE_URL })).toBe(false);
          yield* inbox.clear({ endpointKey: KEY_A });
          expect(yield* fs.readDirectory(dir)).toEqual([]);

          const aStarted = yield* Deferred.make<void>();
          const releaseA = yield* Deferred.make<void>();
          const delivered = yield* Queue.unbounded<string>();
          const httpClient = HttpClient.make((request) =>
            Effect.gen(function* () {
              const id = request.headers["x-t3-relay-delivery-id"] ?? "";
              yield* Queue.offer(delivered, id);
              if (id === "a-1") {
                yield* Deferred.succeed(aStarted, undefined);
                yield* Deferred.await(releaseA);
              }
              return yield* expectResponse(request, 200);
            }),
          );

          const schedulerFiber = yield* Effect.forkScoped(
            runInbox.pipe(Effect.provideService(HttpClient.HttpClient, httpClient)),
          );

          expect(
            yield* inbox.hold({
              endpointKey: KEY_A,
              baseUrl: BASE_URL,
              hook: yield* makeHook("a-1"),
            }),
          ).toBe(true);
          expect(
            yield* inbox.hold({
              endpointKey: KEY_A,
              baseUrl: BASE_URL,
              hook: yield* makeHook("a-2"),
            }),
          ).toBe(true);
          expect(
            yield* inbox.hold({
              endpointKey: KEY_B,
              baseUrl: BASE_URL_B,
              hook: yield* makeHook("b-1"),
            }),
          ).toBe(true);

          expect(yield* inbox.wake({ endpointKey: KEY_A, baseUrl: BASE_URL })).toBe(true);
          yield* Deferred.await(aStarted);
          expect(yield* Queue.take(delivered)).toBe("a-1");

          yield* inbox.clear({ endpointKey: KEY_A });
          expect(yield* inbox.wake({ endpointKey: KEY_B, baseUrl: BASE_URL_B })).toBe(true);
          expect(yield* Queue.take(delivered)).toBe("b-1");

          const keyAPath = path.join(dir, `${KEY_A}.sqlite`);
          const removed = yield* Deferred.make<void>();
          const watchFiber = yield* fs.watch(dir).pipe(
            Stream.runForEach(() =>
              fs
                .exists(keyAPath)
                .pipe(
                  Effect.flatMap((exists) =>
                    exists ? Effect.void : Deferred.succeed(removed, undefined),
                  ),
                ),
            ),
            Effect.forkScoped({ startImmediately: true }),
          );
          yield* Deferred.succeed(releaseA, undefined);
          if (!(yield* fs.exists(keyAPath))) yield* Deferred.succeed(removed, undefined);
          yield* Deferred.await(removed);
          yield* Fiber.interrupt(watchFiber);
          expect(yield* Queue.size(delivered)).toBe(0);
          yield* Fiber.interrupt(schedulerFiber);
        }).pipe(Effect.provide(Inbox.layer)),
      ).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("caps concurrent endpoint deliveries at eight", () =>
    withTempInboxDir(() =>
      Effect.gen(function* () {
        const totalEndpoints = 12;
        const maxConcurrency = 8;
        let inFlight = 0;
        let maxInFlight = 0;
        let completed = 0;
        const reachedCap = yield* Deferred.make<void>();
        const releaseGate = yield* Deferred.make<void>();
        const allDone = yield* Deferred.make<void>();

        const httpClient = HttpClient.make((request) =>
          Effect.acquireUseRelease(
            Effect.sync(() => {
              inFlight += 1;
              if (inFlight > maxInFlight) maxInFlight = inFlight;
              return inFlight;
            }).pipe(
              Effect.tap((count) =>
                count === maxConcurrency ? Deferred.succeed(reachedCap, undefined) : Effect.void,
              ),
            ),
            () => Deferred.await(releaseGate).pipe(Effect.andThen(expectResponse(request, 200))),
            () =>
              Effect.sync(() => {
                inFlight -= 1;
                completed += 1;
                return completed;
              }).pipe(
                Effect.flatMap((count) =>
                  count === totalEndpoints ? Deferred.succeed(allDone, undefined) : Effect.void,
                ),
              ),
          ),
        );

        const inbox = yield* HookInbox.HookInbox;
        const schedulerFiber = yield* Effect.forkScoped(
          runInbox.pipe(Effect.provideService(HttpClient.HttpClient, httpClient)),
        );

        for (let index = 0; index < totalEndpoints; index++) {
          const endpointKey = keyForIndex(index);
          expect(
            yield* inbox.hold({
              endpointKey,
              baseUrl: BASE_URL,
              hook: yield* makeHook(`hook-${index}`),
            }),
          ).toBe(true);
          expect(yield* inbox.wake({ endpointKey, baseUrl: BASE_URL })).toBe(true);
        }

        yield* Deferred.await(reachedCap);
        expect(maxInFlight).toBe(maxConcurrency);
        yield* Deferred.succeed(releaseGate, undefined);
        yield* Deferred.await(allDone);
        expect(maxInFlight).toBe(maxConcurrency);
        yield* Fiber.interrupt(schedulerFiber);
      }).pipe(Effect.provide(Inbox.layer)),
    ).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
