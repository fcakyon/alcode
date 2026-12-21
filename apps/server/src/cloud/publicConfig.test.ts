import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";

import { cloudCliOAuthConfig } from "./publicConfig.ts";

const provideEnv = (env: Readonly<Record<string, string>>) =>
  Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env })));

it.effect("derives pbauth endpoints from the relay origin", () =>
  Effect.gen(function* () {
    const config = yield* cloudCliOAuthConfig.pipe(
      provideEnv({ T3CODE_RELAY_URL: "https://connect.example.test/" }),
    );

    assert.deepEqual(config, {
      tokenEndpoint: "https://connect.example.test/oauth/token",
      deviceAuthorizationEndpoint: "https://connect.example.test/oauth/device_authorization",
      clientId: "akyon-cli",
      loopbackPort: 34338,
      redirectUri: "http://127.0.0.1:34338/callback",
      scopes: ["openid", "profile", "email", "offline_access"],
    });
  }),
);
