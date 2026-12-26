import { defineConfig } from "vite-plus";

import rootPackageJson from "../../../../package.json" with { type: "json" };
import serverConfig from "../../vite.config.ts";

// `vp pack` in this folder builds the program with its own Node inside.
const pack = serverConfig.pack as Exclude<
  typeof serverConfig.pack,
  ReadonlyArray<unknown> | undefined
>;
const plugins = pack.plugins as ReadonlyArray<{ readonly name: string }>;
const outDir = "../../dist-exe/agent-core";
const nodeVersion = rootPackageJson.engines.node;
const targets = {
  "darwin-arm64": { platform: "darwin", arch: "arm64", nodeVersion },
  "linux-x64": { platform: "linux", arch: "x64", nodeVersion },
  "linux-arm64": { platform: "linux", arch: "arm64", nodeVersion },
} as const;
const target = process.env.AGENT_CORE_TARGET;
const selectedTargets = Object.entries(targets).filter(
  ([name]) => target === undefined || name === target,
);
if (selectedTargets.length === 0) {
  throw new Error(
    `Unknown AGENT_CORE_TARGET ${JSON.stringify(target)}. Expected ${Object.keys(targets).join(", ")}.`,
  );
}

export default defineConfig({
  pack: {
    ...pack,
    // That plugin fails a build without the server's document viewers.
    plugins: plugins.filter(({ name }) => name !== "t3code:office-engines"),
    entry: ["main.ts"],
    outDir,
    sourcemap: false,
    // The main of a single executable can only resolve built-ins.
    outputOptions: { ...pack.outputOptions, codeSplitting: false },
    exe: {
      fileName: "agent-core",
      outDir,
      targets: selectedTargets.map(([, options]) => options),
      // Code cache breaks import().
      seaConfig: { useCodeCache: false },
    },
  },
});
