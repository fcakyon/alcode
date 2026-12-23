import {
  hasRelayRoute,
  RelayConnectionRegistration,
  RelayConnectionTarget,
} from "@t3tools/client-runtime/connection";
import {
  type AkyonUser,
  createAkyonSession,
  createManagedRelayQueryManager,
  deregisterManagedRelayEnvironment,
  ManagedRelay,
  managedRelaySessionAtom,
  readManagedRelaySnapshotState,
  setManagedRelaySession,
} from "@t3tools/client-runtime/relay";
import { createRelayEnvironmentDiscoveryAtoms } from "@t3tools/client-runtime/state/relay";
import {
  createRuntimeCommand,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { RelayHostRequest } from "@t3tools/contracts/relay";
import { useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import {
  setPushRegistrationSession,
  unregisterPushDevice,
} from "../features/notifications/pushRegistration.ts";
import { RELAY_URL } from "../cloud/config.ts";
import { connectionAtomRuntime, relayAtomRuntime } from "../connection/runtime.ts";
import { onAppStateChange } from "../platform/deviceSignals.ts";
import { t3Platform } from "../platform/native.ts";
import { markStartupPhase } from "../platform/startupTrace.ts";
import { environmentCatalog } from "./environments.ts";
import { appAtomRegistry } from "./registry.ts";
import { forgetRelayAccount, rememberRelayAccount } from "./relaySessionRestore.ts";

export interface CloudAccount {
  readonly userId: string;
  readonly email: string | null;
  readonly name: string;
}

/** The signed-in Akyon Connect account, or `null`. Read with `useAtomValue`. */
export const cloudAccountAtom = Atom.make<CloudAccount | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:cloud-account"),
);

export const relayEnvironmentDiscovery =
  createRelayEnvironmentDiscoveryAtoms(connectionAtomRuntime);

/** Environments on the account that this device has not added yet. */
export const availableRelayEnvironmentsAtom = Atom.make((get) => {
  const discovery = get(relayEnvironmentDiscovery.stateValueAtom);
  const catalog = get(environmentCatalog.catalogValueAtom);
  const registered = new Set<string>();
  for (const [environmentId, entry] of catalog.entries) {
    if (hasRelayRoute(entry)) registered.add(environmentId);
  }
  return [...discovery.environments.values()].filter(
    (entry) => !registered.has(entry.environment.environmentId),
  );
}).pipe(Atom.withLabel("nitro:available-relay-environments"));

/** False until the stored session is restored. */
export const cloudAccountLoadedAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:cloud-account-loaded"),
);

/** The account's registered servers, for the T3 Connect profile page. */
export const managedRelayQueries = createManagedRelayQueryManager(relayAtomRuntime, {
  onHostLinked: (registry) =>
    void runAtomCommand(registry, relayEnvironmentDiscovery.refreshAfterMutation, undefined),
});

export const deregisterRelayEnvironment = createRuntimeCommand(connectionAtomRuntime, {
  label: "nitro:cloud:deregister-environment",
  concurrency: {
    mode: "serial",
    key: (input: { readonly accountId: string; readonly environmentId: EnvironmentId }) =>
      input.accountId,
  },
  execute: (input, registry) => deregisterManagedRelayEnvironment(registry, input),
});

export const decideManagedRelayHostRequestCommand = createRuntimeCommand(relayAtomRuntime, {
  label: "nitro:managed-relay:decide-host-request",
  concurrency: { mode: "serial", key: (input: { readonly accountId: string }) => input.accountId },
  execute: (input: Parameters<typeof managedRelayQueries.decideHostRequest>[1], registry) =>
    managedRelayQueries.decideHostRequest(registry, input),
});

const EMPTY_HOST_REQUESTS_ATOM = Atom.make(
  AsyncResult.success<ReadonlyArray<RelayHostRequest>>([]),
).pipe(Atom.keepAlive, Atom.withLabel("nitro:managed-relay:host-requests:none"));

/** Pending and approved machine requests. Polls while a component reads it. */
export function useManagedRelayHostRequests() {
  const accountId = useAtomValue(managedRelaySessionAtom)?.accountId ?? null;
  const result = useAtomValue(
    accountId === null ? EMPTY_HOST_REQUESTS_ATOM : managedRelayQueries.hostRequestsAtom(accountId),
  );
  return {
    ...readManagedRelaySnapshotState(result),
    accountId,
    refresh: () => {
      if (accountId !== null) managedRelayQueries.refreshHostRequests(appAtomRegistry, accountId);
    },
  };
}

const SESSION_KEY = "t3code.akyon.session";

function readDeviceName(): string | undefined {
  try {
    return t3Platform().getAppBuild().deviceName;
  } catch {
    return undefined;
  }
}

const session = createAkyonSession({
  issuer: RELAY_URL,
  clientId: "akyon-mobile",
  deviceLabel: readDeviceName,
  storage: {
    read: async () => t3Platform().getSecureItem(SESSION_KEY) ?? null,
    write: async (value) =>
      value === null
        ? t3Platform().removeSecureItem(SESSION_KEY)
        : t3Platform().setSecureItem(SESSION_KEY, value),
  },
});

let started: Promise<void> | undefined;
let retryOnActiveInstalled = false;

function ensureRetryOnActive(): void {
  if (retryOnActiveInstalled) return;
  retryOnActiveInstalled = true;
  onAppStateChange((state) => {
    if (state === "active" && !appAtomRegistry.get(cloudAccountLoadedAtom)) {
      void startCloudAccount().catch(() => undefined);
    }
  });
}

/** A revoked session reads no token, which signs this device out. */
const readRelayToken = async () => {
  markStartupPhase("Relay token started");
  try {
    const token = await session.token();
    if (token === null && appAtomRegistry.get(cloudAccountAtom) !== null) {
      deactivate();
      void dropRelayState().catch(() => undefined);
    }
    return token;
  } finally {
    markStartupPhase("Relay token finished");
  }
};

function activate(user: AkyonUser): void {
  // The same account keeps the session restored at launch, so its connects stay authorized.
  setManagedRelaySession(appAtomRegistry, { accountId: user.id, readClerkToken: readRelayToken });
  rememberRelayAccount(user.id, readRelayToken);
  const managedSession = appAtomRegistry.get(managedRelaySessionAtom);
  setPushRegistrationSession(
    managedSession && {
      accountId: managedSession.accountId,
      readClerkToken: () => Effect.runPromise(managedSession.readClerkToken()),
    },
  );
  appAtomRegistry.set(cloudAccountAtom, { userId: user.id, email: user.email, name: user.name });
}

function deactivate(): void {
  forgetRelayAccount();
  setPushRegistrationSession(null);
  setManagedRelaySession(appAtomRegistry, null);
  appAtomRegistry.set(cloudAccountAtom, null);
}

/** Restores the stored session. Call once at app start; later calls share it. */
export function startCloudAccount(): Promise<void> {
  ensureRetryOnActive();
  if (started) return started;
  markStartupPhase("Account restore started");
  started = session
    .restore()
    .then((user) => {
      if (user === null) deactivate();
      else activate(user);
      appAtomRegistry.set(cloudAccountLoadedAtom, true);
    })
    .catch((error: unknown) => {
      // Offline or a locked Keychain: stays loading and retries on the next foreground.
      started = undefined;
      throw error;
    })
    .finally(() => markStartupPhase("Account restore finished"));
  return started;
}

/** Shows `code` through `open` and resolves once the browser approves it. */
export async function signInToConnect(
  open: (url: string, code: string) => void | Promise<void>,
  signal: AbortSignal,
): Promise<string> {
  const user = await session.signIn(open, signal);
  activate(user);
  appAtomRegistry.set(cloudAccountLoadedAtom, true);
  return user.id;
}

const resetRelayTokenCache = createRuntimeCommand(connectionAtomRuntime, {
  label: "nitro:cloud:reset-relay-token-cache",
  execute: (_input: void) =>
    ManagedRelay.ManagedRelayClient.pipe(Effect.flatMap((client) => client.resetTokenCache)),
});

async function dropRelayState(): Promise<void> {
  for (const command of [environmentCatalog.removeRelayEnvironments, resetRelayTokenCache]) {
    const result = await runAtomCommand(appAtomRegistry, command, undefined);
    if (result._tag !== "Success") throw squashAtomCommandFailure(result);
  }
}

/** Drops relay environments and relay tokens locally, then revokes the session. */
export async function signOutOfConnect(): Promise<void> {
  // Before the session ends, so the relay stops pushing to this device.
  await unregisterPushDevice(readRelayToken).catch(() => undefined);
  deactivate();
  await dropRelayState();
  await session.signOut();
}

/** Adds a discovered relay environment to this device's catalog. */
export async function connectRelayEnvironment(
  environmentId: EnvironmentId,
  label: string,
): Promise<void> {
  const result = await runAtomCommand(
    appAtomRegistry,
    environmentCatalog.register,
    new RelayConnectionRegistration({
      target: new RelayConnectionTarget({ environmentId, label }),
    }),
  );
  if (result._tag !== "Success") throw squashAtomCommandFailure(result);
}
