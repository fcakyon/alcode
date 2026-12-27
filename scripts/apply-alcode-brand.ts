#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import -- Runs on a bare checkout before dependencies are installed, so it uses Node APIs only.
// Rebrands a fresh checkout once in place as AlCode, right before a release build. The repository keeps
// upstream's wording, so upstream syncs do not conflict on product names.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { AGENT_FEEDBACK_INSTRUCTIONS } from "../packages/provider-core/src/server/runtimeInstructions.ts";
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

// Files that keep upstream's name: triage prompt text and the profile folders of earlier desktop builds.
const KEPT_FILES = new Set([
  "apps/desktop/src/app/DesktopLegacyLocalStorage.ts",
  "apps/desktop/src/app/DesktopUserData.ts",
  "apps/server/src/triage/triagePrompt.ts",
  "scripts/apply-alcode-brand.ts",
]);

const ORCHESTRATION_INSTRUCTIONS_PATH =
  "packages/provider-core/src/server/orchestrationInstructions.ts";
const LEGACY_FEEDBACK_LINES = Object.values(AGENT_FEEDBACK_INSTRUCTIONS).filter(
  (line) => line !== "",
);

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

const applyStandalone = (text: string, includeStandalone: boolean) =>
  includeStandalone ? text.replace(ALONE, "AlCode") : text;

const brandProduct = (part: string) =>
  part
    // `\n` in source code ends in a word character, so `\b` alone misses the name after it.
    .replace(/(?:\b|(?<=\\n))T3(?:[\s-]|%20)+Code\b/g, "AlCode")
    .replace(/\bt3-code-wrapped-/g, "alcode-wrapped-")
    .replace(/(?:\b|(?<=\\n))T3(?=[\s-]+Connect\b)/g, "AlCode")
    .replace(/\bT3 CONNECT\b/g, "ALCODE CONNECT")
    // The logo draws "Al" beside a separate "Code".
    .replace(/(?<=(?:aria-l|accessibilityL)abel=")T3(?=")/g, "Al")
    .replace("<strong>T3</strong> Code", "<strong>Al</strong>Code");

/** Rebrands English text and source code. Pass `false` for minified JS to skip standalone `T3`. */
const brandText = (text: string, includeStandalone = true) =>
  text
    .split(KEPT)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : applyStandalone(brandProduct(part), includeStandalone)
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

const WRAPPED_BUNDLE_PATH = "apps/mobile/src/features/wrapped/wrappedWebBundle.generated.json";

const readCatalog = (path: string): Catalog => JSON.parse(NodeFS.readFileSync(path, "utf8"));

const mergedCatalog = (directory: string, own: string, file: string): Catalog => ({
  ...readCatalog(NodePath.join(directory, file)),
  ...(NodeFS.existsSync(own) ? readCatalog(NodePath.join(own, file)) : {}),
});

interface CatalogBranding {
  readonly keys: Map<string, string>;
  readonly keptKeys: Set<string>;
}

function catalogBranding(english: Catalog): CatalogBranding {
  const keys = brandedKeys(english);
  // English text that keeps upstream's name keeps it in every language.
  const keptKeys = new Set(
    Object.keys(english).filter(
      (key) => !keys.has(key) && /\bT3\b/.test(JSON.stringify(english[key])),
    ),
  );
  return { keys, keptKeys };
}

const brandCatalogEntries = (
  catalog: Catalog,
  branding: CatalogBranding,
  brand: (text: string) => string,
): Catalog =>
  Object.fromEntries(
    Object.entries(catalog).map(([key, message]) => [
      branding.keys.get(key) ?? key,
      branding.keptKeys.has(key) ? message : mapStrings(message, brand),
    ]),
  );

interface BrandContext {
  readonly webTranslationsDir: string;
  readonly webEnglish: Catalog | null;
  readonly webBranding: CatalogBranding | null;
}

function replaceExact(source: string, target: string, replacement: string, label: string): string {
  const parts = source.split(target);
  if (parts.length !== 2) {
    throw new Error(
      `Expected exactly one match for ${label} in ${ORCHESTRATION_INSTRUCTIONS_PATH}`,
    );
  }
  return parts.join(replacement);
}

/** Rebrands orchestration prompts while keeping replay stripping compatible with historical T3 Code transcripts. */
function brandOrchestrationInstructions(absolute: string) {
  let text = brandText(NodeFS.readFileSync(absolute, "utf8"));
  text = replaceExact(
    text,
    `const signed = (guidance: string) =>
  \`\${guidance}\\n\\n[AlCode \${NodeCrypto.createHash("sha256").update(guidance).digest("hex").slice(0, 16)}]\`;`,
    `const signedWith = (tag: string, guidance: string) =>
  \`\${guidance}\\n\\n[\${tag} \${NodeCrypto.createHash("sha256").update(guidance).digest("hex").slice(0, 16)}]\`;
const signed = (guidance: string) => signedWith("AlCode", guidance);`,
    "signed helper",
  );
  const legacyFeedbackBlock =
    LEGACY_FEEDBACK_LINES.length === 0
      ? ""
      : `${LEGACY_FEEDBACK_LINES.map((line) => `  ${JSON.stringify(line)},`).join("\n")}\n`;
  text = replaceExact(
    text,
    `const T3_RUNTIME_START = "<runtime_info>In case you're asked: you are running in AlCode";
const FEEDBACK_LINES = Object.values(AGENT_FEEDBACK_INSTRUCTIONS).filter((line) => line !== "");`,
    `const T3_RUNTIME_PREFIX = "<runtime_info>In case you're asked: you are running in ";
const T3_RUNTIME_STARTS = [\`\${T3_RUNTIME_PREFIX}AlCode\`, \`\${T3_RUNTIME_PREFIX}T3 Code\`] as const;
const FEEDBACK_LINES = [
  ...Object.values(AGENT_FEEDBACK_INSTRUCTIONS),
${legacyFeedbackBlock}].filter((line) => line !== "");`,
    "runtime start and feedback lines",
  );
  text = replaceExact(
    text,
    "if (!text.startsWith(T3_RUNTIME_START)) return false;",
    "if (!T3_RUNTIME_STARTS.some((prefix) => text.startsWith(prefix))) return false;",
    "isT3RuntimeBlock start check",
  );
  text = replaceExact(
    text,
    `  const guidanceEnd = block.lastIndexOf("\\n\\n[AlCode ", blockEnd);
  if (guidanceEnd === -1 || block.slice(0, blockEnd) !== signed(block.slice(0, guidanceEnd))) {
    return undefined;
  }`,
    `  const validSignature = (["AlCode", "T3 Code"] as const).some((tag) => {
    const guidanceEnd = block.lastIndexOf(\`\\n\\n[\${tag} \`, blockEnd);
    return (
      guidanceEnd !== -1 &&
      block.slice(0, blockEnd) === signedWith(tag, block.slice(0, guidanceEnd))
    );
  });
  if (!validSignature) {
    return undefined;
  }`,
    "requestFirstRange signature check",
  );
  text = replaceExact(
    text,
    "return T3_PROMPT_START.test(text) || text.includes(T3_RUNTIME_START);",
    "return T3_PROMPT_START.test(text) || text.includes(T3_RUNTIME_PREFIX);",
    "mayContainT3PromptInstructions check",
  );
  text = replaceExact(
    text,
    "const start = text.lastIndexOf(T3_RUNTIME_START);",
    "const start = text.lastIndexOf(T3_RUNTIME_PREFIX);",
    "t3UserTextRange runtime lookup",
  );
  if (/\bT3_RUNTIME_START\b/.test(text)) {
    throw new Error(
      `Unreplaced T3_RUNTIME_START reference remained in ${ORCHESTRATION_INSTRUCTIONS_PATH}`,
    );
  }
  NodeFS.writeFileSync(absolute, text);
}

/** Merges a client's own AlCode strings into its upstream catalogs and rebrands them. */
function brandCatalogs(directory: string, context: BrandContext) {
  const own = NodePath.join(directory, "../alcode");
  const english =
    directory === context.webTranslationsDir && context.webEnglish
      ? context.webEnglish
      : mergedCatalog(directory, own, "en.json");
  const branding =
    directory === context.webTranslationsDir && context.webBranding
      ? context.webBranding
      : catalogBranding(english);
  for (const file of NodeFS.readdirSync(directory)) {
    const brand = file === "en.json" ? brandText : brandTranslation;
    const source = file === "en.json" ? english : mergedCatalog(directory, own, file);
    const catalog = brandCatalogEntries(source, branding, brand);
    NodeFS.writeFileSync(NodePath.join(directory, file), `${JSON.stringify(catalog, null, 2)}\n`);
  }
  NodeFS.rmSync(own, { recursive: true, force: true });
}

/** Rebrands the mobile Wrapped bundle while keeping its translation keys matched to the JS strings. */
function brandWrappedBundle(absolute: string, context: BrandContext) {
  if (!context.webBranding) {
    throw new Error(`Missing web translation catalog required to brand ${WRAPPED_BUNDLE_PATH}`);
  }
  const webBranding = context.webBranding;
  const bundle = JSON.parse(NodeFS.readFileSync(absolute, "utf8")) as {
    readonly js: string;
    readonly css: string;
    readonly translations: Record<string, string>;
  };
  const translations = Object.fromEntries(
    Object.entries(bundle.translations).map(([locale, raw]) => {
      const catalog = JSON.parse(raw) as Catalog;
      const brand = locale === "en" ? brandText : brandTranslation;
      return [locale, JSON.stringify(brandCatalogEntries(catalog, webBranding, brand))];
    }),
  );
  NodeFS.writeFileSync(
    absolute,
    `${JSON.stringify({ ...bundle, js: brandText(bundle.js, false), translations }, null, 2)}\n`,
  );
}

function brandPath(rootDir: string, path: string, context: BrandContext) {
  if (SKIPPED.has(NodePath.posix.basename(path)) || SKIPPED.has(path) || KEPT_FILES.has(path))
    return;
  const absolute = NodePath.join(rootDir, path);
  const stats = NodeFS.lstatSync(absolute, { throwIfNoEntry: false });
  if (stats?.isDirectory()) {
    if (path.endsWith("/i18n/translations")) return brandCatalogs(absolute, context);
    for (const name of NodeFS.readdirSync(absolute)) brandPath(rootDir, `${path}/${name}`, context);
  } else if (stats?.isFile()) {
    if (path === WRAPPED_BUNDLE_PATH) return brandWrappedBundle(absolute, context);
    if (path === ORCHESTRATION_INSTRUCTIONS_PATH) {
      return brandOrchestrationInstructions(absolute);
    }
    const bytes = NodeFS.readFileSync(absolute);
    if (bytes.includes(0)) return;
    const text = bytes.toString("utf8");
    const branded = brandText(text);
    if (branded !== text) NodeFS.writeFileSync(absolute, branded);
  }
}

export function brandCheckout(rootDir: string) {
  const webTranslationsDir = NodePath.join(rootDir, "apps/web/src/i18n/translations");
  const webEnglish = NodeFS.existsSync(NodePath.join(webTranslationsDir, "en.json"))
    ? mergedCatalog(webTranslationsDir, NodePath.join(webTranslationsDir, "../alcode"), "en.json")
    : null;
  const webBranding = webEnglish ? catalogBranding(webEnglish) : null;
  const context: BrandContext = {
    webTranslationsDir,
    webEnglish,
    webBranding,
  };
  for (const path of SHIPPED) brandPath(rootDir, path, context);
}

if (import.meta.main) {
  brandCheckout(NodePath.join(import.meta.dirname, ".."));
}
