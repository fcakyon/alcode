#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- A one-shot check; Node APIs keep it small.
// Fails when a message in the source is in neither upstream's catalogs nor AlCode's own, or when an
// AlCode entry is unused. `--write` updates AlCode's catalogs. Checks every app unless some are named.
// Needs no GT credentials or network.
//
// AlCode's own strings live in `src/i18n/alcode/`, beside upstream's `translations/`, so an upstream
// sync never conflicts in a catalog. scripts/apply-alcode-brand.ts merges both for a release.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

type Catalog = Record<string, unknown>;
const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

const read = (path: string): Catalog =>
  NodeFS.existsSync(path) ? JSON.parse(NodeFS.readFileSync(path, "utf8")) : {};

/**
 * Lists the messages of the app in `cwd` that no catalog holds and AlCode's entries that are no
 * longer needed. `write` adds the first in English, ready to translate, and drops the second.
 */
async function checkCatalogs(cwd: string, write: boolean) {
  const output = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "alcode-i18n-"));
  try {
    const config = JSON.parse(NodeFS.readFileSync(NodePath.join(cwd, "gt.config.json"), "utf8"));
    config.files.gt.output = NodePath.join(output, "[locale].json");
    const configPath = NodePath.join(output, "gt.config.json");
    NodeFS.writeFileSync(configPath, JSON.stringify(config));
    // The gt CLI runs through Node because the `.bin/gt` shim is a shell script Windows cannot spawn.
    await execFile(
      process.execPath,
      ["node_modules/gt/bin/main.js", "generate", "--config", configPath],
      { cwd, maxBuffer: 64 * 1024 * 1024 },
    );

    const source = read(NodePath.join(output, "en.json"));
    const upstream = read(NodePath.join(cwd, "src/i18n/translations/en.json"));
    const directory = NodePath.join(cwd, "src/i18n/alcode");
    const needed = Object.keys(source).filter((key) => !(key in upstream));
    const problems: Array<string> = [];
    for (const locale of ["en", ...config.locales]) {
      const path = NodePath.join(directory, `${locale}.json`);
      const own = read(path);
      const missing = needed.filter((key) => !(key in own));
      const stale = Object.keys(own).filter((key) => !needed.includes(key));
      if (missing.length + stale.length === 0) continue;
      if (write) {
        const next = Object.fromEntries(needed.map((key) => [key, own[key] ?? source[key]]));
        NodeFS.mkdirSync(directory, { recursive: true });
        NodeFS.writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`);
        continue;
      }
      problems.push(
        ...missing.map((key) => `${locale}: missing ${key} ${JSON.stringify(source[key])}`),
        ...stale.map((key) => `${locale}: unused ${key} ${JSON.stringify(own[key])}`),
      );
    }
    return problems;
  } finally {
    NodeFS.rmSync(output, { recursive: true, force: true });
  }
}

const { values, positionals } = NodeUtil.parseArgs({
  options: { write: { type: "boolean", default: false } },
  allowPositionals: true,
});
const apps = positionals.length > 0 ? positionals : ["apps/web", "apps/mobile", "apps/desktop"];
const root = NodePath.join(import.meta.dirname, "..");
await Promise.all(
  apps.map(async (app) => {
    const problems = await checkCatalogs(NodePath.join(root, app), values.write);
    if (problems.length === 0) return;
    process.exitCode = 1;
    console.error(
      `${app}:\n${problems.join("\n")}\nRun \`vp run i18n:generate\` in the app and translate the new entries in ${app}/src/i18n/alcode.`,
    );
  }),
);
if (!process.exitCode) console.log(`i18n catalogs match the source in ${apps.join(", ")}.`);
