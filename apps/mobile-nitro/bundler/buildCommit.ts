// oxlint-disable effecttsgo/node-builtin-import -- a build step, not app code.
/// <reference types="node" />
import * as NodeChildProcess from "node:child_process";

interface BuildOptions {
  readonly transform?: { readonly define?: Readonly<Record<string, string>> };
}

function readCommit(): string {
  try {
    return NodeChildProcess.execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: import.meta.dirname,
      encoding: "utf8",
    }).trim();
  } catch {
    return "";
  }
}

/** Puts the commit the app is built from into `T3_COMMIT`. */
export default function buildCommit() {
  return {
    name: "t3-build-commit",
    options(options: BuildOptions) {
      return {
        ...options,
        transform: {
          ...options.transform,
          define: {
            ...options.transform?.define,
            T3_COMMIT: JSON.stringify(readCommit().slice(0, 9)),
          },
        },
      };
    },
  };
}
