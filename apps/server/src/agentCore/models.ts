import * as Arr from "effect/Array";

/** A model name without its version, such as "ClaudeOpus" for Claude Opus 5.6. */
const lineOf = (name: string) => name.replace(/[^a-z]/gi, "");

/** Keeps the newest version of each model that is not retired. The CLIs list newer versions first. */
export const newestModels = <
  Model extends { readonly name: string; readonly isLegacy?: boolean | undefined },
>(
  models: ReadonlyArray<Model>,
) =>
  Arr.dedupeWith(
    models.filter((model) => !model.isLegacy),
    (a, b) => lineOf(a.name) === lineOf(b.name),
  );
