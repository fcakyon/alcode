// oxlint-disable effecttsgo/global-fetch, effecttsgo/global-timers, effecttsgo/global-date -- Native and browser sign-in runs before the Effect relay runtime starts.
import { type AkyonSessionClient, readAkyonIdentity } from "@t3tools/shared/akyonIdentity";
import { CONNECT_OAUTH_SCOPES, normalizeConnectDeviceLabel } from "@t3tools/shared/connectAuth";
import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";
import * as Schema from "effect/Schema";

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
const parseDevice = Schema.decodeUnknownSync(
  Schema.Struct({
    device_code: Schema.NonEmptyString,
    user_code: Schema.NonEmptyString,
    interval: Schema.Number,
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

function delay(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(new Error("Sign-in cancelled."));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
  });
}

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
  const post = (path: string, params: Record<string, string>, signal?: AbortSignal) =>
    fetch(base + path, {
      method: "POST",
      redirect: "error",
      credentials: "omit",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ...params, client_id: clientId }).toString(),
      ...(signal ? { signal } : {}),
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
  async function accept(body: unknown, epoch: number, subject?: string, signal?: AbortSignal) {
    const grant = parseGrant(body);
    const expires = Date.now() + grant.expires_in * 1000;
    const response = await fetch(base + "userinfo", {
      redirect: "error",
      credentials: "omit",
      headers: { Authorization: "Bearer " + grant.access_token },
      ...(signal ? { signal } : {}),
    });
    if (!response.ok) throw new Error("Could not verify your AlCode Connect account.");
    const claims = readAkyonIdentity(await response.json(), issuer);
    if (claims.client_id !== clientId || (subject && claims.sub !== subject))
      throw new Error("Unexpected AlCode Connect account.");
    const user = { id: claims.sub, email: claims.email, name: claims.name ?? claims.email };
    if (epoch !== generation || signal?.aborted) throw new Error("Sign-in cancelled.");
    await storage.write(
      Schema.encodeSync(storedGrant)({
        issuer,
        clientId,
        refresh: grant.refresh_token,
        subject: user.id,
      }),
    );
    if (epoch !== generation) throw new Error("Sign-in cancelled.");
    active = { user, access: grant.access_token, expires };
    return active;
  }
  async function refresh(epoch: number) {
    const saved = await read();
    if (!saved || epoch !== generation) return null;
    const response = await post("token", {
      grant_type: "refresh_token",
      refresh_token: saved.refresh,
    });
    const body: unknown = await response.json();
    if (response.ok) return accept(body, epoch, saved.subject);
    if (response.status === 400 && parseError(body).error === "invalid_grant") {
      if (epoch === generation) {
        active = null;
        await storage.write(null);
      }
      return null;
    }
    throw new Error("Could not refresh AlCode Connect.");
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
      const request = await post(
        "device_authorization",
        { scope: CONNECT_OAUTH_SCOPES.join(" "), ...(label ? { label } : {}) },
        signal,
      ).catch(() => null);
      if (!request?.ok) throw new Error("Could not start AlCode Connect sign-in.");
      const device = parseDevice(await request.json());
      const deadline = Date.now() + device.expires_in * 1000;
      let interval = device.interval * 1000;
      await open(
        issuer + "/activate#user_code=" + encodeURIComponent(device.user_code),
        device.user_code,
      );
      while (Date.now() < deadline && epoch === generation) {
        await delay(interval, signal);
        if (epoch !== generation || Date.now() >= deadline) break;
        const response = await post(
          "token",
          {
            grant_type: "urn:ietf:params:oauth:grant-type:device_code",
            device_code: device.device_code,
          },
          signal,
        ).catch(() => null);
        // iOS drops requests while the browser is in front, so a lost poll is not a failure.
        if (!response || response.status >= 500) continue;
        const body: unknown = await response.json();
        if (response.ok) return (await accept(body, epoch, undefined, signal)).user;
        const { error } = parseError(body);
        if (error === "slow_down") interval += 5000;
        else if (error !== "authorization_pending")
          throw new Error("Sign-in was denied or expired.");
      }
      throw new Error("Sign-in cancelled or expired.");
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
