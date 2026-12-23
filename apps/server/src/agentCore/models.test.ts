import { assert, it } from "@effect/vitest";

import { newestModels } from "./models.ts";

it("lists the newest version of each model and no retired one", () => {
  const listed = newestModels([
    { name: "Claude Opus 5.6" },
    { name: "Claude Sonnet 5.6" },
    { name: "Claude Opus 5.5" },
    { name: "Claude Opus 5", isLegacy: true },
    { name: "GPT-6.2-Sol" },
    { name: "GPT-6.1 Sol" },
    { name: "GPT-5.3 Codex Spark", isLegacy: true },
    { name: "Gemini 3.8 Flash (High)" },
    { name: "Gemini 3.8 Flash (Low)" },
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
