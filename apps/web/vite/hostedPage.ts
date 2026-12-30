// oxlint-disable effecttsgo/node-builtin-import -- a build plugin that reads one image
import * as NodeFS from "node:fs";
import type { Plugin } from "vite-plus";

import { CLI_RELEASE_REPOSITORY } from "@t3tools/shared/cliRelease";

const TITLE = "AlCode: run coding agents, approve from your phone";
const DESCRIPTION =
  "Run Claude Code, Codex and Antigravity on your computer with your own subscriptions. Approve their work from iPhone, Android or the web.";

/** What search engines and link previews read of the hosted site, before any script runs. */
export function hostedPagePlugin(siteUrl: string | undefined): Plugin | undefined {
  if (!siteUrl) return undefined;
  const home = new URL("/", siteUrl).href;
  const image = new URL("/share.png", siteUrl).href;
  const meta = (attributes: Record<string, string>) => ({
    tag: "meta",
    attrs: attributes,
    injectTo: "head" as const,
  });
  return {
    name: "alcode:hosted-page",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler: (html) => ({
        html: html.replace(/<title>[^<]*<\/title>/, `<title>${TITLE}</title>`),
        tags: [
          { tag: "link", attrs: { rel: "canonical", href: home }, injectTo: "head" },
          meta({ name: "description", content: DESCRIPTION }),
          meta({ name: "robots", content: "max-image-preview:large" }),
          meta({ property: "og:type", content: "website" }),
          meta({ property: "og:site_name", content: "AlCode" }),
          meta({ property: "og:url", content: home }),
          meta({ property: "og:title", content: TITLE }),
          meta({ property: "og:description", content: DESCRIPTION }),
          meta({ property: "og:image", content: image }),
          meta({ property: "og:image:width", content: "1200" }),
          meta({ property: "og:image:height", content: "630" }),
          meta({
            property: "og:image:alt",
            content: "An AlCode thread on a desktop, waiting for approval on a phone",
          }),
          meta({ name: "twitter:card", content: "summary_large_image" }),
          {
            tag: "noscript",
            injectTo: "body-prepend",
            children: `<h1>Start at your desk. Approve from your phone.</h1><p>${DESCRIPTION}</p><p><a href="https://github.com/${CLI_RELEASE_REPOSITORY}#readme">Download AlCode for macOS, Windows, iPhone and Android</a></p>`,
          },
        ],
      }),
    },
    generateBundle() {
      const emit = (fileName: string, source: string | Uint8Array) =>
        this.emitFile({ type: "asset", fileName, source });
      emit(
        "share.png",
        NodeFS.readFileSync(new URL("../src/assets/alcode/share.png", import.meta.url)),
      );
      emit("robots.txt", `User-agent: *\nAllow: /\n\nSitemap: ${home}sitemap.xml\n`);
      emit(
        "sitemap.xml",
        `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${home}</loc></url></urlset>\n`,
      );
    },
  };
}
