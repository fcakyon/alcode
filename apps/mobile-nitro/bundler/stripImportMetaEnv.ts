import { loadRepoEnv } from "../../../scripts/lib/public-config.ts";

interface BuildOptions {
  readonly transform?: { readonly define?: Readonly<Record<string, string>> };
}

/**
 * Dev mode outputs ESM for HMR, which leaves `import.meta.env` in the bundle, and Hermes cannot
 * parse it. Release builds strip it on their own. Every build bakes in the repo's relay URL.
 */
export default function stripImportMetaEnv(context: { readonly mode: string }) {
  const env = loadRepoEnv();
  return {
    name: "t3-strip-import-meta-env",
    options(options: BuildOptions) {
      return {
        ...options,
        transform: {
          ...options.transform,
          define: {
            ...options.transform?.define,
            ...(context.mode === "development" ? { "import.meta.env": "undefined" } : {}),
            __AKYON_RELAY_URL__: JSON.stringify(env.T3CODE_RELAY_URL),
          },
        },
      };
    },
  };
}
