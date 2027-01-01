// oxlint-disable-next-line effecttsgo/node-builtin-import -- tsdown runs this config with no Effect runtime.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- tsdown runs this config with no Effect runtime.
import * as NodePath from "node:path";
import { defineConfig } from "vite-plus";

import rootPackageJson from "../../../../package.json" with { type: "json" };
import serverConfig from "../../vite.config.ts";

// `vp pack` in this folder builds the program with its own Node inside.
const pack = serverConfig.pack as Exclude<
  typeof serverConfig.pack,
  ReadonlyArray<unknown> | undefined
>;
const plugins = pack.plugins as ReadonlyArray<{ readonly name: string }>;
const outDir = "../../dist-exe/alcore";
const nodeVersion = rootPackageJson.engines.node;
const targets = {
  "darwin-arm64": { platform: "darwin", arch: "arm64", nodeVersion },
  "linux-x64": { platform: "linux", arch: "x64", nodeVersion },
  "linux-arm64": { platform: "linux", arch: "arm64", nodeVersion },
  "win-x64": { platform: "win", arch: "x64", nodeVersion },
  "win-arm64": { platform: "win", arch: "arm64", nodeVersion },
} as const;
const target = process.env.ALCORE_TARGET;
const selectedTarget = Object.entries(targets).find(([name]) => name === target)?.[1];
if (target !== undefined && selectedTarget === undefined) {
  throw new Error(
    `Unknown ALCORE_TARGET ${JSON.stringify(target)}. Expected ${Object.keys(targets).join(", ")}.`,
  );
}

// ManagedPolicy reads the Windows registry through ffi-rs, which the program can only load from
// disk. Only a Windows host installs the native package, and only for its own architecture.
function copyRegistryReader() {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- tsdown runs this config with no Effect runtime.
  if (process.platform !== "win32") return;
  const manifest = (from: string, name: string) =>
    NodeModule.createRequire(from).resolve(`${name}/package.json`);
  const ffi = manifest(import.meta.url, "ffi-rs");
  // oxlint-disable-next-line t3code/no-global-process-runtime -- tsdown runs this config with no Effect runtime.
  const native = `@yuuang/ffi-rs-win32-${process.arch}-msvc`;
  for (const [name, found] of [
    ["ffi-rs", ffi],
    [native, manifest(ffi, native)],
  ] as const) {
    const destination = NodePath.join(import.meta.dirname, outDir, "node_modules", name);
    NodeFS.cpSync(NodePath.dirname(found), destination, { recursive: true });
  }
}

export default defineConfig({
  pack: {
    ...pack,
    // That plugin fails a build without the server's document viewers.
    plugins: plugins.filter(({ name }) => name !== "t3code:office-engines"),
    entry: ["main.ts"],
    outDir,
    sourcemap: false,
    define: {
      ...pack.define,
      __ALCORE_VERSION__: JSON.stringify(process.env.ALCORE_VERSION || "0.0.0-dev"),
    },
    hooks: { "build:done": copyRegistryReader },
    // The main of a single executable can only resolve built-ins.
    outputOptions: { ...pack.outputOptions, codeSplitting: false },
    exe: {
      fileName: "alcore",
      outDir,
      targets: selectedTarget === undefined ? Object.values(targets) : [selectedTarget],
      // Code cache breaks import().
      seaConfig: { useCodeCache: false },
    },
  },
});
