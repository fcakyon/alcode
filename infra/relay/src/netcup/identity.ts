// oxlint-disable effecttsgo/global-fetch -- This adapter calls the private PocketBase origin with redirects disabled.
import { readAkyonIdentity } from "@t3tools/shared/akyonIdentity";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { AccountDeletion } from "../accounts/AccountDeletion.ts";
import { AccountEmails, AccountEmailFailed } from "../accounts/AccountEmails.ts";
import { IdentityProvider, IdentityProviderError } from "../auth/IdentityProvider.ts";

const notice = Schema.encodeSync(Schema.fromJsonString(Schema.Struct({ email: Schema.String })));
const email = Schema.decodeUnknownSync(Schema.Struct({ email: Schema.NonEmptyString }));
const deletions = Schema.decodeUnknownSync(
  Schema.Array(Schema.Struct({ id: Schema.NonEmptyString, email: Schema.String })),
);

export function pocketBase(issuer: string, origin: string, internalKey: string) {
  const request = async (path: string, options: RequestInit) => {
    const result = await fetch(origin + path, {
      ...options,
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    if (!result.ok) {
      await result.body?.cancel();
      throw new Error("Connect identity request failed with status " + result.status);
    }
    return result;
  };
  const internal = (path: string, init?: RequestInit) =>
    request("/internal/" + path, {
      ...init,
      headers: { "X-Connect-Key": internalKey, "Content-Type": "application/json" },
    });
  const verify = (token: string, cli: boolean) =>
    Effect.tryPromise({
      try: async () => {
        const response = await request("/oauth/userinfo", {
          headers: { Authorization: "Bearer " + token },
        });
        const identity = readAkyonIdentity(await response.json(), issuer);
        if ((identity.client_id === "akyon-cli") !== cli)
          throw new Error("Unexpected Connect client.");
        return { sub: identity.sub, aud: identity.resource };
      },
      catch: () =>
        new IdentityProviderError({
          operation: cli ? "verify_oauth_token" : "verify_session_token",
          cause: "invalid_grant",
        }),
    });
  const layer = Layer.merge(
    Layer.succeed(IdentityProvider, {
      verifySessionToken: Effect.fn("IdentityProvider.verifySessionToken")((token) =>
        verify(token, false),
      ),
      verifyOAuthToken: Effect.fn("IdentityProvider.verifyOAuthToken")((token) =>
        verify(token, true),
      ),
      getUserEmails: Effect.fn("IdentityProvider.getUserEmails")((id) =>
        Effect.tryPromise({
          try: async () => {
            const response = await internal("users/" + encodeURIComponent(id));
            const user = email(await response.json());
            return { primaryEmail: user.email, verifiedEmails: [user.email] };
          },
          catch: () => new IdentityProviderError({ operation: "get_user", cause: "lookup_failed" }),
        }),
      ),
    }),
    Layer.succeed(AccountEmails, {
      sendDeletionNotice: Effect.fn("AccountEmails.sendDeletionNotice")(({ to }) =>
        Effect.tryPromise({
          try: async () => {
            await internal("notice", { method: "POST", body: notice({ email: to }) });
          },
          catch: () => new AccountEmailFailed({ cause: "notice_failed" }),
        }),
      ),
    }),
  );
  const syncDeletions = Effect.gen(function* () {
    const accounts = yield* AccountDeletion;
    const pending = yield* Effect.tryPromise({
      try: async () => deletions(await (await internal("deletions")).json()),
      catch: () => ({ _tag: "DeletionSyncFailed" as const }),
    });
    for (const { id, email } of pending) {
      yield* accounts.request({ userId: id, notifyEmail: email || undefined });
      yield* Effect.tryPromise({
        try: () => internal("deletions/" + encodeURIComponent(id), { method: "DELETE" }),
        catch: () => ({ _tag: "DeletionSyncFailed" as const }),
      });
    }
  }).pipe(
    Effect.catch(() =>
      Effect.logError("Account deletion sync failed. Retrying on the next sweep."),
    ),
  );
  return { layer, syncDeletions };
}
