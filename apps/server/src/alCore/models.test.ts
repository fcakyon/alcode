import { assert, it } from "@effect/vitest";

import { newestModels } from "./models.ts";

it("lists the newest version of each model and no retired one", () => {
  const listed = newestModels([
    { slug: "claude-opus-5.6", name: "Claude Opus 5.6" },
    { slug: "claude-sonnet-5.6", name: "Claude Sonnet 5.6" },
    { slug: "claude-opus-5.5", name: "Claude Opus 5.5" },
    { slug: "claude-opus-5", name: "Claude Opus 5", isLegacy: true },
    { slug: "gpt-6.2-sol", name: "GPT-6.2-Sol" },
    { slug: "gpt-6.1-sol", name: "GPT-6.1 Sol" },
    { slug: "gpt-5.3-codex-spark", name: "GPT-5.3 Codex Spark", isLegacy: true },
    { slug: "gemini-3.8-flash-(high)", name: "Gemini 3.8 Flash (High)" },
    { slug: "gemini-3.8-flash-(low)", name: "Gemini 3.8 Flash (Low)" },
  ]);
  assert.deepEqual(
    listed.map(({ name }) => name),
    [
      "Claude Opus 5.6",
      "Claude Sonnet 5.6",
      "GPT-6.2-Sol",
      "Gemini 3.8 Flash (High)",
      "Gemini 3.8 Flash (Low)",
    ],
  );
});

it("compares versions within one provider, in whatever order the CLI lists them", () => {
  const listed = newestModels([
    { slug: "anthropic/claude-opus-4-8", name: "Claude Opus 4.8" },
    { slug: "anthropic/claude-opus-4-10", name: "Claude Opus 4.10" },
    { slug: "anthropic/claude-opus-5", name: "Claude Opus 5" },
    { slug: "anthropic/claude-opus-5-5", name: "Claude Opus 5.5" },
    { slug: "openrouter/claude-opus-5", name: "Claude Opus 5" },
  ]);
  assert.deepEqual(
    listed.map(({ slug }) => slug),
    ["anthropic/claude-opus-5-5", "openrouter/claude-opus-5"],
  );
});
