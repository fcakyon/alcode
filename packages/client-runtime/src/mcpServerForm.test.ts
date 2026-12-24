import type { McpServerConfig } from "@t3tools/contracts/agentTools";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it, vi } from "vite-plus/test";

import { newArgumentRow } from "./argumentRows.ts";
import {
  draftConfig,
  draftOf,
  draftProblem,
  initialDraft,
  mcpInstallTarget,
  parseMcpInstallLink,
  saveServerDraft,
} from "./mcpServerForm.ts";

const saved: McpServerConfig = {
  enabled: false,
  transport: {
    type: "http",
    url: "https://tracker.example/mcp",
    headers: [{ name: "Authorization", value: "", sensitive: true, valueRedacted: true }],
    oauth: { clientId: "t3" },
  },
};

describe("MCP install link", () => {
  const url = "https://alim.example/mcp";
  const search = (params: Record<string, string>) => new URLSearchParams(params).toString();

  it("fills only the name, URL and client ID", () => {
    const link = parseMcpInstallLink(
      search({ name: "alim", url, clientId: "alcode", command: "sh", headers: "X-Key: 1" }),
    );
    expect(link).toEqual({ name: "alim", url, clientId: "alcode" });
    const environment = { servers: { alim: saved }, policy: undefined, canChange: true };
    const { mode, locked, added } = mcpInstallTarget(link!, environment);
    expect([locked, added]).toEqual([undefined, undefined]);
    expect(initialDraft(mode, null).name).toBe("alim-2");
    expect(draftConfig(initialDraft(mode, null))).toEqual({
      enabled: true,
      transport: { type: "http", url, headers: [], oauth: { clientId: "alcode" } },
    });
    const taken = { name: "other", url: "https://tracker.example/mcp" };
    expect(mcpInstallTarget(taken, environment).added).toBeDefined();
    expect(mcpInstallTarget(link!, { ...environment, canChange: false }).locked).toBeDefined();
    expect(parseMcpInstallLink(search({ name: "3D \u202EViewer", url }))?.name).toBe("d-viewer");
  });

  it.each([
    { name: " ", url },
    { name: "alim", url: "" },
    { name: "alim", url: "javascript:alert(1)" },
    { name: "alim", url: "https://user:pass@alim.example/mcp" },
    { name: "alim", url: "https://evil.example/${ANTHROPIC_API_KEY}" },
    { name: "alim", url, clientId: "${ANTHROPIC_API_KEY}" },
  ])("refuses %o", (params) => {
    expect(parseMcpInstallLink(search(params))).toBeNull();
  });
});

describe("MCP server form", () => {
  it("keeps a saved secret, moves it on a rename, and keeps what the form doesn't edit", () => {
    const draft = draftOf("tracker", saved.transport);
    expect(draftConfig(draft, saved)).toEqual(saved);

    const renamed = {
      ...draft,
      variables: draft.variables.map((variable) => ({ ...variable, name: "X-Api-Key" })),
    };
    expect(draftConfig(renamed, saved).transport).toMatchObject({
      headers: [
        {
          name: "X-Api-Key",
          valueRedacted: true,
          storedAs: { server: "tracker", variable: "Authorization" },
        },
      ],
    });
  });

  it("keeps arguments exactly unless they're edited", () => {
    const args = ["--label", "", "two\nlines"];
    const draft = draftOf("notes", { type: "stdio", command: "notes-mcp", args, env: [] });
    expect(draftConfig(draft).transport).toMatchObject({ args });
    const edited = draft.args.map((row) =>
      row.value === "--label" ? { ...row, value: " x " } : row,
    );
    expect(
      draftConfig({ ...draft, args: [...edited, newArgumentRow("last"), newArgumentRow(" ")] })
        .transport,
    ).toMatchObject({ args: [" x ", "two\nlines", "last"] });
  });

  it("saves a registered OAuth client, keeping its saved secret", () => {
    const withClient: McpServerConfig = {
      enabled: true,
      transport: {
        type: "http",
        url: "https://gmailmcp.googleapis.com/mcp/v1",
        headers: [],
        oauth: {
          clientId: "1234.apps.googleusercontent.com",
          clientSecret: { value: "", sensitive: true, valueRedacted: true },
        },
      },
    };
    expect(draftConfig(draftOf("gmail", withClient.transport), withClient)).toEqual(withClient);
    const cleared = draftOf("gmail", withClient.transport);
    expect(
      draftConfig({ ...cleared, oauth: { ...cleared.oauth, manual: false } }).transport,
    ).not.toHaveProperty("oauth");
  });

  it("asks for a value an import left behind", () => {
    const draft = draftOf("tracker", {
      type: "http",
      url: "https://tracker.example/mcp",
      headers: [{ name: "Authorization", value: "", sensitive: true }],
    });
    expect(draftProblem(draft, new Set())).toMatchObject({ field: "variable", reason: "value" });
  });

  it("accepts a URL that comes from an environment variable", () => {
    const draft = draftOf("tracker", {
      type: "http",
      url: "${MCP_URL:-https://tracker.example/mcp}",
      headers: [],
    });
    expect(draftProblem(draft, new Set())).toBeUndefined();
    expect(
      draftProblem({ ...draft, url: "https://mcp.${MCP_DOMAIN}:${MCP_PORT}/mcp" }, new Set()),
    ).toBeUndefined();
    expect(
      draftProblem({ ...draft, url: "https://mcp.1${MCP_DOMAIN}:8${MCP_PORT}/mcp" }, new Set()),
    ).toBeUndefined();
    expect(
      draftProblem({ ...draft, url: "tracker.example/mcp?token=${MCP_TOKEN}" }, new Set()),
    ).toMatchObject({ field: "url", reason: "invalid" });
  });

  it("validates URLs in browsers without URL.canParse", () => {
    const canParse = vi.spyOn(URL, "canParse").mockImplementation(() => {
      throw new TypeError("URL.canParse is not a function");
    });
    try {
      const draft = draftOf("tracker", saved.transport);
      expect(draftProblem(draft, new Set())).toBeUndefined();
      expect(
        draftProblem(
          { ...draft, oauth: { ...draft.oauth, manual: true, issuer: "ftp://issuer.example" } },
          new Set(),
        ),
      ).toMatchObject({ field: "issuer", reason: "invalid" });
    } finally {
      canParse.mockRestore();
    }
  });

  it("signs out before moving a server, and saves nothing if that fails or the server is gone", async () => {
    const mode = { kind: "edit", name: "tracker", config: saved } as const;
    const moved = { ...draftOf("tracker", saved.transport), url: "https://new.example/mcp" };
    const steps: Array<string> = [];
    const save = async () => {
      steps.push("save");
      return AsyncResult.success(undefined);
    };
    await saveServerDraft(mode, moved, {
      signOut: async ({ server }) => {
        steps.push(`sign out ${server}`);
        return AsyncResult.success(undefined);
      },
      save,
      hasServer: () => true,
      canSetStartup: true,
    });
    expect(steps).toEqual(["sign out tracker", "save"]);

    steps.length = 0;
    const { result } = await saveServerDraft(mode, moved, {
      signOut: async () => AsyncResult.failure(Cause.fail("offline")),
      save,
      hasServer: () => true,
      canSetStartup: true,
    });
    expect(result?._tag).toBe("Failure");
    expect(steps).toEqual([]);

    let exists = true;
    const removed = await saveServerDraft(mode, moved, {
      signOut: async () => {
        exists = false;
        return AsyncResult.success(undefined);
      },
      save,
      hasServer: () => exists,
      canSetStartup: true,
    });
    expect(removed.result).toBeNull();
    expect(steps).toEqual([]);
  });

  it("saves how a command server starts with the server, unless a policy decides it", async () => {
    const mode = {
      kind: "edit" as const,
      name: "files",
      config: {
        enabled: true,
        transport: { type: "stdio" as const, command: "files-mcp", args: [], env: [] },
      },
    };
    const patches: Array<object> = [];
    const commands = {
      signOut: async () => AsyncResult.success(undefined),
      save: async (patch: object) => {
        patches.push(patch);
        return AsyncResult.success(undefined);
      },
      hasServer: () => true,
    };
    const projectId = ProjectId.make("project");
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      eagerMcpServers: ["files"],
      projectSettingsOverrides: {
        [projectId]: { mcpServers: { files: { ...mode.config, eager: false } } },
      },
    };
    const draft = initialDraft(mode, settings);
    expect(draft.eager).toBe(true);
    const mcpServers = { files: mode.config };
    const off = { ...draft, eager: false };
    await saveServerDraft(mode, off, { ...commands, canSetStartup: true });
    await saveServerDraft(mode, off, { ...commands, canSetStartup: false });
    expect(patches).toEqual([
      { mcpServers, setMcpServerEager: { name: "files", eager: false } },
      { mcpServers },
    ]);
    // A project's own server has its own choice, saved with it.
    patches.length = 0;
    const own = { ...mode, projectId };
    const ownDraft = initialDraft(own, settings);
    expect(ownDraft.eager).toBe(false);
    await saveServerDraft(own, { ...ownDraft, eager: true }, { ...commands, canSetStartup: true });
    expect(patches).toEqual([
      {
        setProjectMcpServer: { projectId, name: "files", server: { ...mode.config, eager: true } },
      },
    ]);
    // Unchanged or locked by policy, the choice is left out so the environment keeps its own.
    patches.length = 0;
    await saveServerDraft(own, ownDraft, { ...commands, canSetStartup: true });
    await saveServerDraft(own, { ...ownDraft, eager: true }, { ...commands, canSetStartup: false });
    const kept = { setProjectMcpServer: { projectId, name: "files", server: mode.config } };
    expect(patches).toEqual([kept, kept]);
  });
});
