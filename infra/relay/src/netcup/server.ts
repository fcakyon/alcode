// oxlint-disable effecttsgo/node-builtin-import -- The Netcup entry point owns the Node HTTP listener.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as Drizzle from "drizzle-orm/effect-postgres";
import { migrate } from "drizzle-orm/effect-postgres/migrator";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Relay from "../runtime.ts";
import * as Settings from "../Config.ts";
import { RelayDb } from "../db.ts";
import * as Activity from "../agentActivity/AgentActivityPublisher.ts";
import * as Connector from "../environments/EnvironmentConnector.ts";
import * as Hosts from "../environments/HostRequests.ts";
import * as Hooks from "../hooks/HookForwarder.ts";
import { MobileTelemetry } from "../mobileTelemetry/MobileTelemetry.ts";
import * as CloudflareApiPause from "../environments/CloudflareApiPause.ts";
import { layerCloudflareClients } from "../environments/ManagedEndpointProvider.ts";
import { makeClient } from "../environments/ManagedTunnelBinding.ts";
import { pocketBase } from "./identity.ts";
import * as Jobs from "./jobs.ts";
import * as Inbox from "./inbox.ts";
import { SharedCache } from "../SharedCache.ts";

function limiter(rule: { limit: number; periodSeconds: number }) {
  const counts = new Map<string, number>();
  let end = 0;
  return (key: string) =>
    Effect.map(Clock.currentTimeMillis, (now) => {
      if (now >= end) {
        counts.clear();
        end = now + 1000 * rule.periodSeconds;
      }
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return count <= rule.limit;
    });
}
const limits = Layer.mergeAll(
  Layer.succeed(Hosts.HostRequestRateLimiter, {
    allowCreate: limiter(Hosts.HOST_REQUEST_CREATE_RATE_LIMIT),
  }),
  Layer.succeed(Connector.ConnectProofRateLimiter, {
    allow: limiter(Connector.CONNECT_PROOF_RATE_LIMIT),
  }),
  Layer.succeed(Activity.AgentActivityPublishRateLimiter, {
    allow: limiter(Activity.AGENT_ACTIVITY_PUBLISH_RATE_LIMIT),
  }),
  Layer.succeed(Hooks.HookRateLimiter, {
    allowHook: limiter(Hooks.RELAY_HOOK_RATE_LIMIT),
    allowEndpoint: limiter(Hooks.RELAY_HOOK_ENDPOINT_RATE_LIMIT),
  }),
  Layer.succeed(MobileTelemetry, {
    handle: Effect.fn("MobileTelemetry.handle")(() =>
      Effect.succeed(HttpServerResponse.empty({ status: 404 })),
    ),
  }),
);

// Postgres runs beside this server, so every read misses and falls through to it.
const sharedCache = Layer.succeed(SharedCache, {
  get: Effect.fn("SharedCache.get")(() => Effect.undefined),
  put: Effect.fn("SharedCache.put")(() => Effect.void),
});

const start = Effect.gen(function* () {
  const issuer = yield* Config.NonEmptyString("PUBLIC_URL");
  const auth = pocketBase(
    issuer,
    yield* Config.NonEmptyString("CONNECT_AUTH_URL"),
    yield* Config.NonEmptyString("CONNECT_INTERNAL_KEY"),
  );
  const db = yield* Drizzle.makeWithDefaults();
  yield* migrate(db, { migrationsFolder: "./migrations/postgres" });
  const enabled = yield* Config.Boolean("APNS_ENABLED").pipe(Config.withDefault(false));
  const fcm = yield* Config.String("FCM_SERVICE_ACCOUNT").pipe(Config.withDefault(""));
  const config = Settings.layer({
    relayIssuer: issuer,
    clerkJwtAudience: issuer + "/connect",
    clerkPublishableKey: "",
    clerkSecretKey: Redacted.make(""),
    cloudMintPrivateKey: yield* Config.Redacted("CLOUD_MINT_PRIVATE_KEY"),
    cloudMintPublicKey: yield* Config.NonEmptyString("CLOUD_MINT_PUBLIC_KEY"),
    apnsDeliveryJobSigningSecret: yield* Config.Redacted("APNS_JOB_SECRET"),
    apns: enabled
      ? {
          environment: yield* Config.schema(Settings.ApnsEnvironment, "APNS_ENVIRONMENT"),
          teamId: yield* Config.NonEmptyString("APNS_TEAM_ID"),
          keyId: yield* Config.NonEmptyString("APNS_KEY_ID"),
          privateKey: yield* Config.Redacted("APNS_PRIVATE_KEY"),
          bundleId: yield* Config.NonEmptyString("APNS_BUNDLE_ID"),
        }
      : null,
    ...(fcm ? { fcmServiceAccount: Redacted.make(fcm) } : {}),
    managedEndpointBaseDomain: yield* Config.NonEmptyString("TUNNEL_DOMAIN"),
    // A restart invalidates cached tunnel tokens. Cloudflare supplies them again on first use.
    managedEndpointConnectorTokenKey: Redacted.make(NodeCrypto.randomBytes(32).toString("base64")),
    managedEndpointNamespace: "akyon",
    managedEndpointCleanupMode: yield* Settings.managedEndpointCleanupModeConfig,
  });
  const token = {
    value: Effect.succeed(yield* Config.Redacted("CLOUDFLARE_API_TOKEN")),
    accountId: Effect.succeed(yield* Config.NonEmptyString("CLOUDFLARE_ACCOUNT_ID")),
  };
  const provider = layerCloudflareClients(
    makeClient(Cloudflare.Tunnel.makeTunnelAuth(token)),
    Cloudflare.DNS.dnsReadWriteClient(
      Cloudflare.DNS.makeDnsAuth(token),
      Effect.succeed(yield* Config.NonEmptyString("CLOUDFLARE_ZONE_ID")),
    ),
    {
      Type: "Node",
      id: "connect",
      env: {},
      get: () => Effect.undefined,
      set: (id) => Effect.succeed(id),
    },
  ).pipe(Layer.provide(CloudflareApiPause.layer), Layer.provide(Relay.layerWebcrypto));
  const services = Relay.layerRelayRuntime.pipe(
    Layer.provideMerge(Layer.mergeAll(provider, Jobs.layer, Inbox.layer, auth.layer, sharedCache)),
    Layer.provideMerge(Layer.succeed(RelayDb, db)),
    Layer.provideMerge(config),
    Layer.provideMerge(NodeHttpClient.layerUndiciOptions({ allowH2: true })),
  );
  const context = yield* Layer.build(services);
  const app = Relay.layerRelayHttpApp.pipe(
    Layer.provide(limits),
    Layer.provide(Layer.succeedContext(context)),
  );
  const handler = yield* Relay.makeRelayHttpEffect(app);
  const maintenance = Effect.all(
    [
      Relay.runRelayCronPrune,
      Relay.runRelayCronIdleLiveActivities,
      auth.syncDeletions.pipe(Effect.andThen(Relay.runRelayCronAccountDeletions)),
    ],
    { discard: true },
  );
  // TLS terminates before Caddy. Use the public scheme for DPoP, independent of forwarding headers.
  const protocol = new URL(issuer).protocol === "https:" ? "https" : "http";
  yield* HttpServer.serveEffect(
    Effect.provide(handler, context).pipe(
      Effect.updateService(HttpServerRequest.HttpServerRequest, (request) =>
        request.modify({ protocol }),
      ),
    ),
  );
  yield* Effect.all(
    [
      Jobs.run,
      Inbox.run,
      Relay.runRelayCronTunnelReaper.pipe(Effect.andThen(Effect.sleep("1 minute")), Effect.forever),
      maintenance.pipe(Effect.andThen(Effect.sleep("5 minutes")), Effect.forever),
    ],
    { concurrency: "unbounded", discard: true },
  ).pipe(Effect.provide(context));
});
start.pipe(
  Effect.scoped,
  Effect.provide(
    Layer.merge(
      PgClient.layerConfig({
        host: Config.NonEmptyString("PGHOST"),
        database: Config.NonEmptyString("PGDATABASE"),
        username: Config.NonEmptyString("PGUSER"),
        password: Config.Redacted("PGPASSWORD"),
        port: Config.Int("PGPORT").pipe(Config.withDefault(5432)),
      }),
      NodeHttpServer.layerConfig(NodeHttp.createServer, {
        port: Config.Int("PORT").pipe(Config.withDefault(8081)),
      }),
    ),
  ),
  NodeRuntime.runMain,
);
