// oxlint-disable effecttsgo/node-builtin-import -- a build plugin that reads one image
import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";
import type { Plugin, Rolldown } from "vite-plus";

import { CLI_RELEASE_REPOSITORY } from "@t3tools/shared/releasePages";

import { providerClients } from "@t3tools/client-runtime/provider-clients";
import gtConfig from "../gt.config.json" with { type: "json" };
import { DATABASE_NAME } from "../src/connection/databaseName";

const TITLE = "AlCode: run coding agents, approve from your phone";
const DESCRIPTION =
  "Run Codex, Claude Code and Antigravity on your computer with your own subscriptions. Approve their work from iPhone, Android or the web.";

const HEADLINE = "Go touch grass.";
const INTRO =
  "AlCode runs your coding agents on your computer. Your phone buzzes when one of them has a terrible idea.";

/**
 * The top of the landing page, on screen while its scripts load. Text, sizes and positions repeat
 * HostedLanding.tsx, so nothing moves when React takes over.
 */
const HERO = `<div id="landing-shell"><header>${NodeFS.readFileSync(new URL("../../../assets/alcode/mark.svg", import.meta.url), "utf8")}AlCode</header><section><h1>${HEADLINE}</h1><p>${INTRO}</p></section></div>`;

const heroStyle = (font: string) => `
@font-face{font-family:"Inter Variable";font-display:swap;font-weight:100 900;src:url(${font}) format("woff2-variations")}
#landing-shell{display:none;background:#161724;color:#f4f4f5}
html[data-landing]:not(:has(#boot-error-reload)) #boot-shell{display:none}
html[data-landing]:not(:has(#boot-error-reload)) #landing-shell{display:block;position:fixed;inset:0;padding-right:6px;overflow:hidden;font-family:"Inter Variable",system-ui,sans-serif;line-height:1.5}
#landing-shell header,#landing-shell section{box-sizing:border-box;max-width:72rem;margin:0 auto;padding:0 1.25rem}
#landing-shell header{display:flex;align-items:center;gap:.625rem;height:68px;font-size:1.125rem;font-weight:600}
#landing-shell svg{width:28px;height:28px;border-radius:6px}
#landing-shell section{padding-top:2.5rem}
#landing-shell h1{margin:0;font-size:3.75rem;line-height:1;font-weight:700;letter-spacing:-.05em;text-wrap:balance}
#landing-shell p{margin:1.5rem 0 0;max-width:28rem;font-size:1.125rem;line-height:1.75rem;color:#c9cad6}
@media (min-width:40rem){#landing-shell header,#landing-shell section{padding-inline:2rem}#landing-shell header{height:64px}#landing-shell h1{font-size:4.5rem}#landing-shell p{font-size:1.25rem}}
@media (min-width:64rem){#landing-shell section{padding-top:4rem}#landing-shell h1{max-width:calc(50% - 1.5rem)}}
@media (min-width:80rem){#landing-shell h1{font-size:6rem}}
`;

/**
 * Decides before any script loads whether the landing page can show without the app: on the front
 * page of a browser where the app never created its database. Pairing links put their code in the
 * query or the hash. The hero is in English, so visitors who get a translation wait for it.
 */
const firstVisitScript = (
  { links, catalogs }: Pick<LandingFiles, "links" | "catalogs">,
  connectionLinks: LandingFiles["links"],
) => `
const preload = (links) => {
  for (const attributes of links) {
    const link = document.createElement("link");
    for (const name in attributes) link.setAttribute(name, attributes[name]);
    document.head.append(link);
  }
};
window.alcodeFirstVisit = (async () => {
  try {
    if (!/^\\/(#[a-z]*)?$/.test(location.pathname + location.search + location.hash)) return false;
    const databases = await indexedDB.databases();
    if (databases.some(({ name }) => name === ${JSON.stringify(DATABASE_NAME)})) return false;
  } catch {
    return false;
  }
  const links = ${JSON.stringify(links)};
  const catalogs = ${JSON.stringify(catalogs)};
  const language = navigator.languages.map((tag) => tag.slice(0, 2)).find((tag) => tag === "en" || catalogs[tag]) ?? "en";
  if (language === "en") document.documentElement.dataset.landing = "";
  else links.push({ rel: "modulepreload", crossorigin: "", href: catalogs[language] });
  preload(links);
  return true;
})();
window.alcodeFirstVisit.then((first) => first || preload(${JSON.stringify(connectionLinks)}));
`;

type LandingFiles = ReturnType<typeof landingFiles>;

/** Everything the landing page needs, so its files load together instead of one after another. */
function landingFiles(bundle: Rolldown.OutputBundle) {
  const outputs = Object.values(bundle);
  const entry = outputs.find(
    (file) => file.type === "chunk" && file.facadeModuleId?.endsWith("/alcode/startLanding.tsx"),
  );
  const font = outputs.find((file) => file.fileName.includes("inter-latin-wght-normal"));
  if (!entry || !font) throw new Error("The landing page is missing from the build.");
  const page = NodeFS.readFileSync(
    new URL("../src/components/alcode/HostedLanding.tsx", import.meta.url),
    "utf8",
  );
  if (![HEADLINE, INTRO].every((text) => page.replace(/\s+/g, " ").includes(text))) {
    throw new Error("The landing page's headline or intro changed. Update HERO to match.");
  }
  // Keyed by language, "pt" for pt-BR.
  const catalogs: Record<string, string> = {};
  for (const locale of gtConfig.locales) {
    const catalog = outputs.find(
      (file) =>
        file.type === "chunk" && file.facadeModuleId?.endsWith(`/translations/${locale}.json`),
    );
    if (catalog) catalogs[locale.slice(0, 2)] = `/${catalog.fileName}`;
  }
  const scripts = new Set<string>();
  const styles = new Set<string>();
  const visit = (fileName: string) => {
    const file = bundle[fileName];
    if (file?.type !== "chunk" || scripts.has(fileName)) return;
    scripts.add(fileName);
    for (const style of file.viteMetadata?.importedCss ?? []) styles.add(style);
    file.imports.forEach(visit);
  };
  visit(entry.fileName);
  return {
    font: `/${font.fileName}`,
    catalogs,
    links: [
      {
        rel: "preload",
        as: "font",
        type: "font/woff2",
        crossorigin: "",
        href: `/${font.fileName}`,
      },
      ...[...styles].map((file) => ({
        rel: "preload",
        as: "style",
        crossorigin: "",
        href: `/${file}`,
      })),
      ...[...scripts].map((file) => ({ rel: "modulepreload", crossorigin: "", href: `/${file}` })),
    ],
  };
}

/** startLanding.css names the files it takes classes from. Any other component would show unstyled. */
function checkLandingStyles(context: Rolldown.PluginContext) {
  const folder = new URL("../src/components/alcode/", import.meta.url);
  const resolve = (file: string) => NodeURL.fileURLToPath(new URL(file, folder));
  const styles = NodeFS.readFileSync(resolve("startLanding.css"), "utf8");
  const styled = Array.from(styles.matchAll(/@source "(.+)"/g), ([, file]) => resolve(file!));
  const imports = (id: string) => context.getModuleInfo(id)?.importedIds ?? [];
  // A set also visits what is added while it is walked.
  const used = new Set(imports(resolve("startLanding.tsx")));
  for (const id of used) imports(id).forEach((next) => used.add(next));
  const missing = [...used].filter((id) => /\/src\/.+\.tsx$/.test(id) && !styled.includes(id));
  if (missing.length > 0) {
    throw new Error(`Add an @source for ${missing.join(", ")} to startLanding.css.`);
  }
}

const PROVIDER_MARKS = "virtual:provider-marks";

/** Names and logos of the packaged providers, without the settings schemas in their definitions. */
export function providerMarksPlugin(): Plugin {
  return {
    name: "alcode:provider-marks",
    resolveId: (id) => (id === PROVIDER_MARKS ? `\0${PROVIDER_MARKS}` : undefined),
    load(id) {
      if (id !== `\0${PROVIDER_MARKS}`) return undefined;
      const marks = providerClients.definitions.flatMap(({ driverKind, label, icon }) =>
        // The registry is where agents are found, not an agent.
        icon && driverKind !== "acpRegistry" ? [{ label, icon }] : [],
      );
      return `export default ${JSON.stringify(marks)}`;
    },
  };
}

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
      handler: (html, { bundle, chunk, filename }) => {
        if (!bundle || !chunk || !filename.endsWith("index.html")) return html;
        const files = landingFiles(bundle);
        // The landing page opens no connection, so only the app preloads what connecting needs.
        const connectionLinks: LandingFiles["links"] = [];
        const page = html
          .replace(/<title>[^<]*<\/title>/, `<title>${TITLE}</title>`)
          .replace(/<link rel="modulepreload" crossorigin href="\/([^"]+)">\s*/g, (link, file) => {
            if (chunk.imports.includes(file)) return link;
            connectionLinks.push({ rel: "modulepreload", crossorigin: "", href: `/${file}` });
            return "";
          })
          .replace('<div id="root">', `${HERO}<div id="root">`);
        if (connectionLinks.length === 0) {
          throw new Error(
            "The connection preloads are missing. Update the pattern that moves them.",
          );
        }
        return {
          html: page,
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
              content:
                "Go touch grass. A phone in tall grass at night, asking to approve rm -rf ~/prod",
            }),
            meta({ name: "twitter:card", content: "summary_large_image" }),
            {
              tag: "noscript",
              injectTo: "body-prepend",
              children: `<style>body{background:#161724;color:#f4f4f5;font-family:system-ui,sans-serif}a{color:inherit}#landing-shell{display:block!important}#boot-shell{display:none!important}</style><p>${DESCRIPTION}</p><p><a href="https://github.com/${CLI_RELEASE_REPOSITORY}#readme">Download AlCode for macOS, Windows, iPhone and Android</a></p>`,
            },
            { tag: "style", children: heroStyle(files.font), injectTo: "head" },
            { tag: "script", children: firstVisitScript(files, connectionLinks), injectTo: "head" },
          ],
        };
      },
    },
    generateBundle() {
      checkLandingStyles(this);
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
