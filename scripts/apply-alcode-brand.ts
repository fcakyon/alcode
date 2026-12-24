#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import -- Runs on a bare checkout before dependencies are installed, so it uses Node APIs only.
// Rebrands a checkout in place as AlCode, right before a release build. The repository keeps
// upstream's wording, so upstream syncs do not conflict on product names.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { stableStringify } from "../packages/shared/src/relaySigning.ts";

const SHIPPED = ["apps", "infra/relay", "native", "packages", "scripts"];
const SKIPPED = new Set([
  "node_modules",
  "target",
  // Upstream's own websites, which AlCode does not publish.
  "apps/docs",
  "apps/marketing",
  // Development tools and test fixtures.
  "scripts/scenarios",
  "testkit",
  // Applied migrations never change.
  "Migrations",
  "migrations",
  // The fork's own catalogs, which brandCatalogs merges.
  "alcode",
]);

// Files that keep upstream's name: agent instructions, which replayed transcripts are matched
// against, tool text the evals cover, and the profile folders of earlier desktop builds.
const KEPT_FILES = new Set([
  "apps/desktop/src/app/DesktopLegacyLocalStorage.ts",
  "apps/desktop/src/app/DesktopUserData.ts",
  "apps/server/src/mcp/McpHttpServer.ts",
  "apps/server/src/mcp/toolkits",
  "apps/server/src/triage/triagePrompt.ts",
  "packages/contracts/src/orchestrationV2.ts",
  "packages/contracts/src/orchestratorMcp.ts",
  "packages/provider-core/src/server/orchestrationInstructions.ts",
  "packages/provider-core/src/server/runtimeInstructions.ts",
  "scripts/apply-alcode-brand.ts",
]);

// Phrases that keep upstream's name wherever they appear.
const KEPT_PHRASES = [
  // Stored names of linked machines, and the hint that quotes them.
  /T3 Code · (?!v)/,
  // Marks background compaction copies in Claude transcripts.
  /T3 Code \(background compaction\)/,
  // Marks `t3` launchers that earlier desktop builds wrote.
  /Written by T3 Code: runs the desktop app's bundled t3 CLI\./,
  // OpenAI picks the Codex model catalog by client name.
  /CODEX_CLIENT_NAME = "T3 Code"/,
  // Upstream's GitHub App and store listing, which these labels link to.
  /T3 Code for GitHub/,
  /Rate T3 Code/,
  // Credits a library fork that upstream maintains.
  /T3 fork/,
  // A message's context is part of its catalog key and never shown.
  /\bcontext(?:: |=)"[^"]*"/,
  // The global that workflow files read.
  /\} = T3;/,
  /\bT3: \{/,
];

// "T3" on its own is the product in prose. T3 Chat and T3 Tools are other names, and `T3-Mode-Limit`
// or `[T3.Env]` are identifiers.
const ALONE =
  /(?<=^|[\s"'`(>“]|\\n)T3(?=['’]s\b|\s+(?!Chat\b|Tools\b)[A-Za-z(]|[.,;:!?)"'`<](?!\w)|$)/g;

// The hosted web client, also as a regex spells it.
const HOST = /(?<![\w.-])app(\\?)\.t3\\?\.codes\b/g;

const KEPT = new RegExp(`(${KEPT_PHRASES.map((phrase) => phrase.source).join("|")})`);

/** Rebrands English prose and source code. */
const brandText = (text: string) =>
  text
    .split(KEPT)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part
            // `\n` in source code ends in a word character, so `\b` alone misses the name after it.
            .replace(/(?:\b|(?<=\\n))T3(?:[\s-]|%20)+Code\b/g, "AlCode")
            .replace(/(?:\b|(?<=\\n))T3(?=[\s-]+Connect\b)/g, "AlCode")
            .replace(/\bT3 CONNECT\b/g, "ALCODE CONNECT")
            // The logo draws "Al" beside a separate "Code".
            .replace(/(?<=(?:aria-l|accessibilityL)abel=")T3(?=")/g, "Al")
            .replace("<strong>T3</strong> Code", "<strong>Al</strong>Code")
            .replace(ALONE, "AlCode")
            .replace(/(?:\b|(?<=\\n))([Aa])(?=\s+AlCode\b)/g, "$1n")
            .replace(HOST, "alcode$1.akyonlabs$1.com")
            .replace("[AlCode](https://t3.codes)", "[AlCode](https://github.com/fcakyon/alcode)"),
    )
    .join("");

/** Rebrands a translation, where "a" is a word and names take endings such as "T3 Codes". */
const brandTranslation = (text: string) =>
  text
    .replace(/\bT3[\s-]Code/g, "AlCode")
    .replace(/\bT3(?![\s-]?Chat|\w)/g, "AlCode")
    .replace(HOST, "alcode$1.akyonlabs$1.com");

type Json =
  | null
  | string
  | number
  | boolean
  | ReadonlyArray<Json>
  | { readonly [key: string]: Json };
type Catalog = Record<string, Json>;

const mapStrings = (value: Json, map: (text: string) => string): Json => {
  if (typeof value === "string") return map(value);
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, map));
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, mapStrings(item, map)]),
  );
};

/** The part of a `<T>` message that GT hashes: element names and indexes are left out. */
const jsxSource = (value: Json): Json => {
  if (Array.isArray(value)) return value.map(jsxSource);
  if (value === null || typeof value !== "object") return value;
  const { c, d, k, v } = value as Record<string, Json>;
  if (typeof v === "string") return { ...(k ? { k } : {}), v };
  const { b, t } = (d ?? {}) as { readonly b?: Record<string, Json>; readonly t?: Json };
  return {
    ...(c ? { c: jsxSource(c) } : {}),
    ...(b
      ? { b: Object.fromEntries(Object.entries(b).map(([key, item]) => [key, jsxSource(item)])) }
      : {}),
    ...(t ? { t } : {}),
  };
};

/** GT's catalog key for an English message without a context. */
const catalogKey = (message: Json, dataFormat: string) =>
  NodeCrypto.createHash("sha256")
    .update(
      stableStringify({ dataFormat, source: dataFormat === "JSX" ? jsxSource(message) : message }),
    )
    .digest("hex")
    .slice(0, 16);

/** Maps each catalog key whose English text is rebranded to the key GT gives the new text. */
function brandedKeys(english: Catalog) {
  const keys = new Map<string, string>();
  for (const [key, message] of Object.entries(english)) {
    const branded = mapStrings(message, brandText);
    if (stableStringify(branded) === stableStringify(message)) continue;
    const dataFormat = ["MESSAGE_TREE", "JSX"].find(
      (format) => catalogKey(message, format) === key,
    );
    if (!dataFormat)
      throw new Error(`Cannot recompute the GT key ${key}: ${JSON.stringify(message)}`);
    keys.set(key, catalogKey(branded, dataFormat));
  }
  return keys;
}

const readCatalog = (path: string): Catalog => JSON.parse(NodeFS.readFileSync(path, "utf8"));

/** Merges a client's own AlCode strings into its upstream catalogs and rebrands them. */
function brandCatalogs(directory: string) {
  const own = NodePath.join(directory, "../alcode");
  const merged = (file: string): Catalog => ({
    ...readCatalog(NodePath.join(directory, file)),
    ...(NodeFS.existsSync(own) ? readCatalog(NodePath.join(own, file)) : {}),
  });
  const english = merged("en.json");
  const keys = brandedKeys(english);
  // English text that keeps upstream's name keeps it in every language.
  const keepsName = (key: string) => !keys.has(key) && /\bT3\b/.test(JSON.stringify(english[key]));
  for (const file of NodeFS.readdirSync(directory)) {
    const brand = file === "en.json" ? brandText : brandTranslation;
    const catalog = Object.entries(merged(file)).map(([key, message]) => [
      keys.get(key) ?? key,
      keepsName(key) ? message : mapStrings(message, brand),
    ]);
    NodeFS.writeFileSync(
      NodePath.join(directory, file),
      `${JSON.stringify(Object.fromEntries(catalog), null, 2)}\n`,
    );
  }
  NodeFS.rmSync(own, { recursive: true, force: true });
}

function brandPath(root: string, path: string) {
  if (SKIPPED.has(NodePath.posix.basename(path)) || SKIPPED.has(path) || KEPT_FILES.has(path))
    return;
  const absolute = NodePath.join(root, path);
  const stats = NodeFS.lstatSync(absolute, { throwIfNoEntry: false });
  if (stats?.isDirectory()) {
    if (path.endsWith("/i18n/translations")) return brandCatalogs(absolute);
    for (const name of NodeFS.readdirSync(absolute)) brandPath(root, `${path}/${name}`);
  } else if (stats?.isFile()) {
    const bytes = NodeFS.readFileSync(absolute);
    if (bytes.includes(0)) return;
    const text = bytes.toString("utf8");
    const branded = brandText(text);
    if (branded !== text) NodeFS.writeFileSync(absolute, branded);
  }
}

for (const path of SHIPPED) brandPath(NodePath.join(import.meta.dirname, ".."), path);
