import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { createAkyonAccount, createAkyonSession } from "./akyonSession.ts";

const issuer = "https://connect.example.test";
const identity = {
  sub: "user-1",
  client_id: "akyon-web",
  resource: `${issuer}/connect`,
  scope: "openid profile email offline_access",
  email: "ada@example.test",
  email_verified: true,
  name: "Ada",
};
const grant = { access_token: "access-1", refresh_token: "refresh-1", expires_in: 3600 };

const device = (userCode: string) =>
  json({
    device_code: `device-${userCode}`,
    user_code: userCode,
    verification_uri_complete: `${issuer}/activate#user_code=${userCode}`,
    interval: 0,
    expires_in: 600,
  });

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

function setup(routes: Record<string, Array<Response | Error>>) {
  const calls: Array<{ path: string; body: URLSearchParams }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = url.slice(`${issuer}/oauth/`.length);
      const body = new URLSearchParams(typeof init?.body === "string" ? init.body : "");
      calls.push({ path, body });
      const response = routes[path]?.shift();
      if (!response) throw new Error(`Unexpected request to ${path}`);
      if (response instanceof Error) throw response;
      return response;
    }),
  );
  let saved: string | null = null;
  const open = (deviceLabel?: () => string | null | undefined) =>
    createAkyonSession({
      issuer,
      clientId: "akyon-web",
      ...(deviceLabel !== undefined ? { deviceLabel } : {}),
      storage: {
        read: async () => saved,
        write: async (value) => {
          saved = value;
        },
      },
    });
  return { session: open(), reopen: open, calls, saved: () => saved };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("createAkyonSession", () => {
  it("signs in with a device code and keeps only the refresh grant", async () => {
    const { session, saved } = setup({
      device_authorization: [device("ABCD-EFGH")],
      token: [json({ error: "authorization_pending" }, 400), json(grant)],
      userinfo: [json(identity)],
    });
    const open = vi.fn();

    const user = await session.signIn(open);

    expect(open).toHaveBeenCalledExactlyOnceWith(
      `${issuer}/activate#user_code=ABCD-EFGH`,
      "ABCD-EFGH",
    );
    expect(user).toEqual({ id: "user-1", email: "ada@example.test", name: "Ada" });
    expect(await session.token()).toBe("access-1");
    expect(saved()).toContain("refresh-1");
    expect(saved()).not.toContain("access-1");
  });

  it.each([
    { email_verified: false },
    { scope: "openid" },
    { resource: "https://other.test/connect" },
    { client_id: "akyon-cli" },
  ])("rejects a mismatched identity %j before saving a grant", async (claims) => {
    const { session, saved } = setup({
      device_authorization: [device("ABCDE-FGHIJ")],
      token: [json(grant)],
      userinfo: [json({ ...identity, ...claims })],
    });
    await expect(session.signIn(() => undefined)).rejects.toThrow();
    expect(saved()).toBeNull();
  });

  it("forgets a saved grant the issuer no longer accepts", async () => {
    const { session, reopen, saved } = setup({
      device_authorization: [device("ABCD-EFGH")],
      token: [json(grant), json({ error: "invalid_grant" }, 400)],
      userinfo: [json(identity)],
    });
    await session.signIn(() => undefined);

    expect(await reopen().restore()).toBeNull();
    expect(saved()).toBeNull();
  });

  it("keeps the rotated grant when the account request is lost", async () => {
    const { session, reopen, saved } = setup({
      device_authorization: [device("ABCD-EFGH")],
      token: [json(grant), json({ ...grant, refresh_token: "refresh-2" })],
      userinfo: [json(identity), new Error("The network connection was lost.")],
    });
    await session.signIn(() => undefined);

    await expect(reopen().restore()).rejects.toThrow();
    expect(saved()).toContain("refresh-2");
  });

  it("revokes the refresh grant and clears storage on sign-out", async () => {
    const { session, calls, saved } = setup({
      device_authorization: [device("ABCD-EFGH")],
      token: [json(grant)],
      userinfo: [json(identity)],
      revoke: [new Response(null, { status: 200 })],
    });
    await session.signIn(() => undefined);

    await session.signOut();

    expect(saved()).toBeNull();
    expect(calls.at(-1)?.path).toBe("revoke");
    expect(calls.at(-1)?.body.get("token")).toBe("refresh-1");
    expect(await session.token()).toBeNull();
  });

  it("reads no token once another tab saved a different account", async () => {
    const { session, reopen, saved } = setup({
      device_authorization: [device("ABCD-EFGH"), device("JKLM-NPQR")],
      token: [
        json({ ...grant, expires_in: 30 }),
        json({ ...grant, refresh_token: "refresh-2" }),
        json({ ...grant, access_token: "access-3", refresh_token: "refresh-3" }),
      ],
      userinfo: [
        json(identity),
        json({ ...identity, sub: "user-2" }),
        json({ ...identity, sub: "user-2" }),
      ],
    });
    await session.signIn(() => undefined);
    await reopen().signIn(() => undefined);

    expect(await session.token()).toBeNull();
    expect(saved()).toContain("refresh-2");
  });

  it("sends a normalized deviceLabel up to 80 code points when provided", async () => {
    const longLabel = "  " + "🚀".repeat(85) + "  ";
    const { reopen, calls } = setup({
      device_authorization: [device("ABCD-EFGH"), device("JKLM-NPQR"), device("STUV-WXYZ")],
      token: [json(grant), json(grant), json(grant)],
      userinfo: [json(identity), json(identity), json(identity)],
    });

    await reopen(() => longLabel).signIn(() => undefined);
    await reopen(() => "  Work\u202E iPhone  ").signIn(() => undefined);
    await reopen(() => " \t\uFEFF ").signIn(() => undefined);

    const authCalls = calls.filter((call) => call.path === "device_authorization");
    expect(authCalls[0]?.body.get("label")).toBe("🚀".repeat(80));
    expect(authCalls[1]?.body.get("label")).toBe("Work iPhone");
    expect(authCalls[2]?.body.has("label")).toBe(false);
  });
});

describe("createAkyonAccount", () => {
  it("retries a failed restore on the next foreground, then signs out a revoked session", async () => {
    const { session, reopen } = setup({
      device_authorization: [device("ABCD-EFGH")],
      token: [
        json(grant),
        new Error("offline"),
        json({ ...grant, expires_in: 30 }),
        json({ error: "invalid_grant" }, 400),
      ],
      userinfo: [json(identity), json(identity)],
    });
    await session.signIn(() => undefined);
    const registry = AtomRegistry.make();
    let appState: (state: string) => void = () => undefined;
    const dropRelayState = vi.fn(async () => undefined);
    const reopened = reopen();
    const restore = vi.spyOn(reopened, "restore");
    const account = createAkyonAccount({
      session: reopened,
      registry,
      onAppState: (listener) => {
        appState = listener;
        return () => undefined;
      },
      unregisterPush: async () => undefined,
      dropRelayState,
    });

    await expect(account.restore()).rejects.toThrow("offline");
    expect(registry.get(account.userAtom)).toBeUndefined();
    appState("active");
    expect(restore).toHaveBeenCalledTimes(2);
    await account.restore();
    expect(registry.get(account.userAtom)?.id).toBe("user-1");

    expect(await account.token()).toBeNull();
    expect(registry.get(account.userAtom)).toBeNull();
    expect(dropRelayState).toHaveBeenCalledOnce();
  });

  it("unregisters push while the token works and drops relay state before revoking", async () => {
    const { session, calls } = setup({
      device_authorization: [device("ABCD-EFGH")],
      token: [json(grant)],
      userinfo: [json(identity)],
      revoke: [new Response(null, { status: 200 })],
    });
    const steps: Array<string> = [];
    const account = createAkyonAccount({
      session,
      registry: AtomRegistry.make(),
      onAppState: () => () => undefined,
      unregisterPush: async (token) => steps.push(`push ${await token()}`),
      onUser: (user) => steps.push(user ? "signed in" : "signed out"),
      dropRelayState: async () => {
        steps.push(`drop after ${calls.at(-1)?.path}`);
      },
    });
    await account.signIn(() => undefined, new AbortController().signal);

    await account.signOut();

    expect(steps).toEqual(["signed in", "push access-1", "signed out", "drop after userinfo"]);
    expect(calls.at(-1)?.path).toBe("revoke");
  });
});
