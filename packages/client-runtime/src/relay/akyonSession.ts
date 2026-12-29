// oxlint-disable effecttsgo/global-fetch, effecttsgo/global-date -- Native and browser sign-in runs before the Effect relay runtime starts.
import { type AkyonSessionClient, readAkyonIdentity } from "@t3tools/shared/akyonIdentity";
import { CONNECT_OAUTH_SCOPES, normalizeConnectDeviceLabel } from "@t3tools/shared/connectAuth";
import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Schema from "effect/Schema";
import { signInWithDevice } from "pocketbase-auth/device";

export interface AkyonUser {
  readonly id: string;
  readonly email: string;
  readonly name: string;
}

const parseGrant = Schema.decodeUnknownSync(
  Schema.Struct({
    access_token: Schema.NonEmptyString,
    refresh_token: Schema.NonEmptyString,
    expires_in: Schema.Number,
  }),
);
const parseError = Schema.decodeUnknownSync(Schema.Struct({ error: Schema.String }));
const storedGrant = Schema.fromJsonString(
  Schema.Struct({
    issuer: Schema.String,
    clientId: Schema.String,
    refresh: Schema.NonEmptyString,
    subject: Schema.NonEmptyString,
  }),
);

export function createAkyonSession(options: {
  issuer: string;
  clientId: typeof AkyonSessionClient.Type;
  deviceLabel?: () => string | null | undefined;
  storage: { read(): Promise<string | null>; write(value: string | null): Promise<void> };
}) {
  const { storage, clientId, deviceLabel } = options;
  const origin = normalizeSecureRelayUrl(options.issuer);
  if (!origin) throw new Error("Invalid AlCode Connect origin.");
  const issuer = origin;
  const base = issuer + "/oauth/";
  const post = (path: string, params: Record<string, string>) =>
    fetch(base + path, {
      method: "POST",
      redirect: "error",
      credentials: "omit",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ...params, client_id: clientId }).toString(),
    });
  type Active = { user: AkyonUser; access: string; expires: number };
  let active: Active | null = null;
  let pending: Promise<Active | null> | undefined;
  let generation = 0;
  const read = async () => {
    const raw = await storage.read();
    if (!raw) return null;
    const saved = Schema.decodeSync(storedGrant)(raw);
    return saved.issuer === issuer && saved.clientId === clientId ? saved : null;
  };
  const parseUser = (body: unknown, subject?: string): AkyonUser => {
    const claims = readAkyonIdentity(body, issuer);
    if (claims.client_id !== clientId || (subject && claims.sub !== subject))
      throw new Error("Unexpected AlCode Connect account.");
    return { id: claims.sub, email: claims.email, name: claims.name ?? claims.email };
  };
  async function save(refresh: string, subject: string, epoch: number) {
    if (epoch !== generation) throw new Error("Sign-in cancelled.");
    await storage.write(Schema.encodeSync(storedGrant)({ issuer, clientId, refresh, subject }));
    if (epoch !== generation) throw new Error("Sign-in cancelled.");
  }
  async function refresh(epoch: number) {
    const saved = await read();
    if (!saved || epoch !== generation) return null;
    // Browser tabs share the grant. Tokens name no account, so never hand out another account's.
    if (active && active.user.id !== saved.subject) return null;
    const response = await post("token", {
      grant_type: "refresh_token",
      refresh_token: saved.refresh,
    });
    const body: unknown = await response.json();
    if (!response.ok) {
      if (response.status !== 400 || parseError(body).error !== "invalid_grant")
        throw new Error("Could not refresh AlCode Connect.");
      if (epoch === generation) {
        active = null;
        await storage.write(null);
      }
      return null;
    }
    const grant = parseGrant(body);
    const expires = Date.now() + grant.expires_in * 1000;
    // The issuer already replaced the saved token, so keep the new one even if the next request is lost.
    await save(grant.refresh_token, saved.subject, epoch);
    const account = await fetch(base + "userinfo", {
      redirect: "error",
      credentials: "omit",
      headers: { Authorization: "Bearer " + grant.access_token },
    });
    if (!account.ok) throw new Error("Could not verify your AlCode Connect account.");
    const user = parseUser(await account.json(), saved.subject);
    if (epoch !== generation) throw new Error("Sign-in cancelled.");
    active = { user, access: grant.access_token, expires };
    return active;
  }
  const current = () => {
    if (active && active.expires > Date.now() + 60000) return Promise.resolve(active);
    return (pending ??= refresh(generation).finally(() => {
      pending = undefined;
    }));
  };
  return {
    restore: async () => (await current())?.user ?? null,
    token: async () => (await current())?.access ?? null,
    async signIn(open: (url: string, code: string) => void | Promise<void>, signal?: AbortSignal) {
      const epoch = ++generation;
      const label = normalizeConnectDeviceLabel(deviceLabel?.());
      // The token can arrive minutes before the account request succeeds, so its lifetime counts from here.
      const started = Date.now();
      const tokens = await signInWithDevice({
        issuer,
        clientId,
        scope: CONNECT_OAUTH_SCOPES.join(" "),
        userInfo: true,
        onCode: ({ verificationUriComplete, userCode }) => open(verificationUriComplete, userCode),
        ...(label ? { label } : {}),
        ...(signal ? { signal } : {}),
      });
      const grant = parseGrant(tokens);
      const user = parseUser(tokens.userinfo);
      await save(grant.refresh_token, user.id, epoch);
      active = { user, access: grant.access_token, expires: started + grant.expires_in * 1000 };
      return user;
    },
    async signOut() {
      generation++;
      active = null;
      const saved = await read();
      await storage.write(null);
      if (saved) await post("revoke", { token: saved.refresh }).catch(() => undefined);
    },
  };
}

/** The signed-in state of an app. The user is `undefined` until the stored session is restored. */
export function createAkyonAccount(options: {
  session: ReturnType<typeof createAkyonSession> | null;
  registry: AtomRegistry.AtomRegistry;
  onAppState(listener: (state: string) => void): () => void;
  unregisterPush(token: () => Promise<string | null>): Promise<unknown>;
  /** Runs before `userAtom` publishes a restored, signed-in or signed-out user. */
  onUser?(user: AkyonUser | null): void;
  dropRelayState?(): Promise<void>;
}) {
  const { session, registry, dropRelayState } = options;
  const userAtom = Atom.make<AkyonUser | null | undefined>(session ? undefined : null).pipe(
    Atom.keepAlive,
  );
  const publish = (user: AkyonUser | null) => {
    if (user === null && registry.get(userAtom) === null) return;
    options.onUser?.(user);
    registry.set(userAtom, user);
  };
  /** A revoked session reads no token, which signs this device out. */
  const token = async () => {
    const value = (await session?.token()) ?? null;
    if (value === null && registry.get(userAtom)) {
      publish(null);
      void dropRelayState?.().catch(() => undefined);
    }
    return value;
  };
  let restoring: Promise<void> | undefined;
  /** A failed restore (offline, locked Keychain) stays loading and retries on the next foreground. */
  const restore = (): Promise<void> => {
    if (!session || registry.get(userAtom) !== undefined) return Promise.resolve();
    return (restoring ??= session
      .restore()
      .then(publish)
      .catch((error: unknown) => {
        restoring = undefined;
        const stop = options.onAppState((state) => {
          if (state !== "active") return;
          stop();
          void restore().catch(() => undefined);
        });
        throw error;
      }));
  };
  return {
    userAtom,
    token,
    restore,
    async signIn(open: (url: string, code: string) => void | Promise<void>, signal: AbortSignal) {
      if (!session) throw new Error("This build has no AlCode Connect issuer.");
      const user = await session.signIn(open, signal);
      publish(user);
      return user;
    },
    async signOut() {
      if (!session) return;
      // While the token still works, so the relay stops pushing to this device.
      await options.unregisterPush(token);
      publish(null);
      await dropRelayState?.();
      await session.signOut();
    },
  };
}
