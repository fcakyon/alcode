// oxlint-disable effecttsgo/node-builtin-import -- Verifies the Node-only branding script in an isolated temporary directory.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { assert, describe, it } from "vite-plus/test";

import { t3AcpPromptWithInstructions as legacyT3AcpPromptWithInstructions } from "../packages/provider-core/src/server/orchestrationInstructions.ts";
import { buildRuntimeInstructions as legacyBuildRuntimeInstructions } from "../packages/provider-core/src/server/runtimeInstructions.ts";
import { brandCheckout } from "./apply-alcode-brand.ts";

const REPO_ROOT = NodePath.join(import.meta.dirname, "..");

const SEEDED_FILES = [
  "packages/provider-core/src/server/runtimeInstructions.ts",
  "packages/provider-core/src/server/orchestrationInstructions.ts",
  "apps/server/src/mcp/McpHttpServer.ts",
  "apps/server/src/mcp/toolkits/homeWidgets/handlers.ts",
  "packages/contracts/src/orchestratorMcp.ts",
  "packages/contracts/src/orchestrationV2.ts",
] as const;

const CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES = 4_000;

function seedCheckout(tempDir: string) {
  for (const relativePath of SEEDED_FILES) {
    const target = NodePath.join(tempDir, relativePath);
    NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
    NodeFS.copyFileSync(NodePath.join(REPO_ROOT, relativePath), target);
  }
}

describe("apply-alcode-brand", () => {
  it("brands agent runtime, orchestration, MCP, and contract instructions while preserving replay compatibility", async () => {
    const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "apply-alcode-brand-"));
    try {
      seedCheckout(tempDir);
      brandCheckout(tempDir);

      const brandedRuntime = (await import(
        NodeURL.pathToFileURL(
          NodePath.join(tempDir, "packages/provider-core/src/server/runtimeInstructions.ts"),
        ).href
      )) as typeof import("../packages/provider-core/src/server/runtimeInstructions.ts");
      const brandedOrchestration = (await import(
        NodeURL.pathToFileURL(
          NodePath.join(tempDir, "packages/provider-core/src/server/orchestrationInstructions.ts"),
        ).href
      )) as typeof import("../packages/provider-core/src/server/orchestrationInstructions.ts");

      const runtimeInfo = brandedRuntime.buildRuntimeInstructions({
        harness: "Codex",
        model: "gpt-6.3-astra",
      });
      assert.include(runtimeInfo, "you are running in AlCode through the Codex harness");
      assert.include(runtimeInfo, "AlCode's files viewer");
      assert.notInclude(runtimeInfo, "T3 Code");

      const sections = brandedOrchestration.t3CodeOrchestrationSections(true, {
        themeRouting: true,
        widgetRouting: true,
      });
      for (const section of sections) {
        assert.notInclude(section, "T3 Code");
        assert.isAtMost(
          Buffer.byteLength(section, "utf8"),
          CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
        );
      }
      assert.include(sections.join("\n"), "AlCode");

      const acpState = {
        interactionMode: "default",
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
      } as const;
      const acpInstructions = brandedOrchestration.t3AcpInstructions(acpState);
      assert.include(acpInstructions, "## AlCode interaction mode: Default");
      assert.include(acpInstructions, "## AlCode orchestration");
      assert.notInclude(acpInstructions, "T3 Code");

      for (const agentFeedback of ["off", "on-request", "auto"] as const) {
        const brandedBlock = brandedRuntime.buildRuntimeInstructions({
          harness: "acpRegistry",
          model: "default",
          agentFeedback,
        });
        const legacyBlock = legacyBuildRuntimeInstructions({
          harness: "acpRegistry",
          model: "default",
          agentFeedback,
        });
        const brandedWrapped = brandedOrchestration.t3AcpPromptWithInstructions({
          prompt: "Check build status.",
          state: acpState,
        });
        const legacyWrapped = legacyT3AcpPromptWithInstructions({
          prompt: "Check build status.",
          state: acpState,
        });

        for (const [wrapped, block, signatureTag] of [
          [brandedWrapped, brandedBlock, "[AlCode "],
          [legacyWrapped, legacyBlock, "[T3 Code "],
        ] as const) {
          assert.include(wrapped, signatureTag);
          assert.equal(
            brandedOrchestration.stripT3PromptInstructions(`${wrapped}\n${block}`),
            "Check build status.",
          );
          assert.equal(
            brandedOrchestration.stripT3PromptInstructions(`Continue.\n${block}`),
            "Continue.",
          );
          assert.isTrue(brandedOrchestration.mayContainT3PromptInstructions(block));

          const quoted = `${block}\nWhy is this here?`;
          assert.equal(brandedOrchestration.stripT3PromptInstructions(quoted), quoted);

          const tampered = wrapped.replace(`\n\n${signatureTag}`, `\nExtra\n\n${signatureTag}`);
          assert.equal(brandedOrchestration.stripT3PromptInstructions(tampered), tampered);
        }
      }

      const mcpHttpServer = NodeFS.readFileSync(
        NodePath.join(tempDir, "apps/server/src/mcp/McpHttpServer.ts"),
        "utf8",
      );
      assert.include(mcpHttpServer, 'name: "AlCode"');
      assert.notInclude(mcpHttpServer, "T3 Code");
      assert.include(mcpHttpServer, "T3-Mode-Limit");
      assert.include(mcpHttpServer, '"t3-code"');

      for (const relativePath of [
        "apps/server/src/mcp/toolkits/homeWidgets/handlers.ts",
        "packages/contracts/src/orchestratorMcp.ts",
        "packages/contracts/src/orchestrationV2.ts",
      ]) {
        const branded = NodeFS.readFileSync(NodePath.join(tempDir, relativePath), "utf8");
        assert.include(branded, "AlCode");
        assert.notInclude(branded, "T3 Code");
      }
    } finally {
      NodeFS.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
