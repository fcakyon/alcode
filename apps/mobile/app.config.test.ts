import { HOSTED_APP_URLS } from "@t3tools/shared/connectAuth";
import { afterEach, expect, it, vi } from "vite-plus/test";

import appleAppSiteAssociation from "../web/public/.well-known/apple-app-site-association.json";
import assetLinks from "../web/public/.well-known/assetlinks.json";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({ APP_VARIANT: process.env.APP_VARIANT }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod"])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, ""],
  ["production", ""],
  ["development", ".dev"],
  ["preview", ".preview"],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, suffix) => {
  const identifier = `com.akyonlabs.alcode${suffix}`;
  const config = await loadConfig(value);
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
  expect(config.updates?.enabled).toBe(false);
  const hosts = HOSTED_APP_URLS.map((url) => new URL(url).host);
  expect(config.ios?.associatedDomains).toEqual(hosts.map((host) => `applinks:${host}`));
  expect(appleAppSiteAssociation.applinks.details[0]?.appIDs).toContain(
    `${config.ios?.appleTeamId}.${identifier}`,
  );
  expect(config.android?.intentFilters?.[0]?.data).toEqual(
    hosts.map((host) => ({ scheme: "https", host, pathPrefix: "/threads/" })),
  );
  expect(JSON.stringify(assetLinks)).not.toContain("com.t3tools.t3code");
});
