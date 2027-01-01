/** A model without its version, such as "anthropic ClaudeOpus" for Pi's Claude Opus 5.6 from Anthropic. */
const lineOf = ({ slug, name }: { readonly slug: string; readonly name: string }) =>
  `${slug.slice(0, slug.lastIndexOf("/") + 1)} ${name.replace(/[^a-z]/gi, "")}`;

const versionOf = (name: string) => /\d+(?:\.\d+)*/.exec(name)?.[0] ?? "";

/** Keeps the newest version of each model that is not retired. Pi lists older versions first, the others newer. */
export const newestModels = <
  Model extends {
    readonly slug: string;
    readonly name: string;
    readonly isLegacy?: boolean | undefined;
  },
>(
  models: ReadonlyArray<Model>,
) => {
  const newest = new Map<string, Model>();
  for (const model of models) {
    if (model.isLegacy) continue;
    const line = lineOf(model);
    const kept = newest.get(line);
    if (
      kept === undefined ||
      versionOf(model.name).localeCompare(versionOf(kept.name), "en", { numeric: true }) > 0
    ) {
      newest.set(line, model);
    }
  }
  return [...newest.values()];
};
