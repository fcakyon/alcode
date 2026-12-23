import type { AgentMcpServer, McpServerConfig } from "@t3tools/contracts/agentTools";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { mSource } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import { environmentWriteFailure, matrixCount } from "./environmentMatrix.ts";
import { draftProblem, initialDraft } from "./mcpServerForm.ts";
import {
  addsWithoutForm,
  buildToolRows,
  saveServerDraftTo,
  settleToolFormSave,
  toggleToolFormEnvironment,
  toolAddSource,
  toolFormChoice,
  toolFormTargets,
  toolInstallForm,
  type ToolsEnvironment,
  writeToolAction,
} from "./toolsMatrix.ts";

const read = <A>(data: A | null, failed = false) => ({
  data,
  failure: failed ? { error: new Error("offline") } : null,
  pending: false,
});
const environment = (
  id: string,
  settings: Partial<ServerSettings>,
  overrides: Partial<ToolsEnvironment> = {},
): ToolsEnvironment => ({
  environmentId: EnvironmentId.make(id),
  label: id,
  machine: "server",
  online: true,
  settings: { ...DEFAULT_SERVER_SETTINGS, ...settings },
  unsettled: null,
  policy: undefined,
  agentMcpServerUpdates: true,
  canManage: true,
  canWriteSettings: true,
  gateway: read({ enabled: true, servers: [] }),
  agents: read({ servers: [] }),
  projects: new Map(),
  failures: [],
  ...overrides,
});
const http = (url: string, secret = false): McpServerConfig => ({
  enabled: true,
  transport: {
    type: "http",
    url,
    headers: secret
      ? [{ name: "Authorization", value: "", sensitive: true, valueRedacted: true }]
      : [],
  },
});
const copy = (name: string): AgentMcpServer => ({
  name,
  transport: { type: "stdio", command: "docs", args: [], env: [] },
  valuesToEnter: [],
  dropped: [],
  sources: [{ agent: "Claude", driver: "claudeAgent" as never, file: "~/.claude.json" }],
});

describe("tools matrix", () => {
  it("lists a server once across environments and keeps a project's own apart", () => {
    const projectId = ProjectId.make("p1");
    const environments = [
      environment(
        "a",
        {
          mcpServers: { docs: http("https://docs.example") },
          projectSettingsOverrides: {
            [projectId]: { mcpServers: { docs: http("https://own.example") } },
          },
        },
        { projects: new Map([[projectId, read({ enabled: true, projectId, servers: [] })]]) },
      ),
      environment("b", {}, { agents: read({ servers: [copy("Docs")] }) }),
    ];
    const group = {
      key: "g",
      label: "web",
      projects: [
        { environmentId: environments[0]!.environmentId, id: projectId, workspaceRoot: "/w" },
      ],
    };
    const rows = buildToolRows(environments, [group], null);
    expect(
      rows.map(({ name, detail, states }) => [
        name,
        detail,
        [...states.values()].map((s) => s.kind),
      ]),
    ).toEqual([
      ["docs", undefined, ["on", "found"]],
      ["docs", "web", ["on"]],
    ]);
  });

  it("shows an environment that wasn't read as unknown, never as not added", () => {
    const environments = [
      environment("a", { mcpServers: { docs: http("https://docs.example") } }),
      environment("b", {}, { agents: read(null, true) }),
      environment("c", {}, { settings: null, canManage: false }),
    ];
    const [row] = buildToolRows(environments, [], null);
    expect([...row!.states.values()]).toEqual([
      { kind: "on" },
      { kind: "unknown", failed: true },
      { kind: "unknown", failed: false },
    ]);
    expect(matrixCount(row!, environments)).toBe("a");
  });

  it("asks again for secrets a server keeps on another environment", () => {
    const environments = [
      environment("a", { mcpServers: { docs: http("https://docs.example", true) } }),
      environment("b", {}),
    ];
    const [row] = buildToolRows(environments, [], null);
    const source = toolAddSource(row!, [environments[1]!.environmentId])!;
    expect(addsWithoutForm(source)).toBe(false);
    expect(draftProblem(initialDraft(source, []), new Set())).toMatchObject({ reason: "value" });
  });

  it("names what was saved and what wasn't when some environments fail", async () => {
    const saved = http("https://docs.example");
    const environments = ["a", "b"].map((id) => environment(id, { mcpServers: { docs: saved } }));
    const mode = { kind: "edit", name: "docs", config: saved } as const;
    const outcome = await saveServerDraftTo(
      environments,
      mode,
      initialDraft(mode, []),
      (id) => ({
        signOut: async () => AsyncResult.success(undefined),
        save: async () =>
          id === "a"
            ? AsyncResult.success(undefined)
            : AsyncResult.failure(Cause.fail(new Error("disk full"))),
      }),
      () => saved,
    );
    expect(outcome.saved.map(({ label }) => label)).toEqual(["a"]);
    expect(environmentWriteFailure(outcome, mSource)).toEqual({
      title: "Not saved on 1 environment",
      message: "b: disk full\nSaved on: a",
    });
  });

  it("counts a write that landed before the connection dropped as saved", () => {
    const id = EnvironmentId.make("a");
    const server = http("https://docs.example");
    const draft = {
      ...initialDraft({ kind: "add" }, []),
      name: "docs",
      kind: "http" as const,
      url: "https://docs.example",
    };
    const offline = environment("a", {}, { online: false, settings: null });
    const choice = settleToolFormSave(toolFormChoice({ kind: "add" }, [id]), draft, new Set(), {
      saved: [],
      failed: [{ environment: offline, reason: () => "dropped" }],
    });
    const targets = (now: ToolsEnvironment, typed = draft) =>
      toolFormTargets({ kind: "add" }, [now], [id], typed, choice);

    const dropped = targets(offline);
    expect(dropped.waiting.map(({ picked }) => picked)).toEqual([true]);
    expect(dropped).toMatchObject({ complete: false, fixed: true });
    // Unticked, it frees the fields but still says the save may have reached it.
    const unticked = toolFormTargets(
      { kind: "add" },
      [offline],
      [],
      draft,
      toggleToolFormEnvironment(choice, id),
    );
    expect(unticked).toMatchObject({ fixed: false, failure: null });
    expect(unticked.listed[0]?.blocked).toContain("may have reached it");

    // Trying the others again while it's away must not forget that it may have landed.
    const other = environment("b", {});
    const retried = settleToolFormSave(choice, draft, new Set(), { saved: [other], failed: [] });
    expect(retried.attempt?.outcome.failed.map(({ environment }) => environment.label)).toEqual([
      "a",
    ]);

    const back = environment("a", { mcpServers: { docs: server } });
    expect(targets(back)).toMatchObject({ complete: true, landed: true, failure: null });
    // Another server by that name, or a draft changed since, isn't what was sent.
    const different = environment("a", { mcpServers: { docs: http("https://other.example") } });
    expect(targets(different).complete).toBe(false);
    expect(targets(back, { ...draft, url: "https://new.example" }).complete).toBe(false);
  });

  it("lets the user pick where an install link goes, and never where it already is", () => {
    const link = { name: "alim", url: "https://alim.example/mcp" };
    const has = environment("has-it", { mcpServers: { docs: http(link.url) } });
    const taken = environment("name-taken", { mcpServers: { alim: http("https://x.example") } });
    const free = environment("free", {});
    const locked = environment("locked", {}, { canWriteSettings: false });
    const open = (environments: ToolsEnvironment[], known = environments.length) => {
      const form = toolInstallForm(link, environments, known);
      if (form?.kind !== "form") return form;
      const { mode, environmentIds } = form;
      const { listed, several, chosen } = toolFormTargets(
        mode,
        environments,
        environmentIds,
        initialDraft(mode, []),
        toolFormChoice(mode, environmentIds),
      );
      return {
        name: mode.install.name,
        listed: listed.map(({ environment: { label } }) => label),
        several,
        chosen: chosen.map(({ label }) => label),
      };
    };
    expect(open([has, taken, free, locked])).toEqual({
      name: "alim-2",
      listed: ["name-taken", "free"],
      several: true,
      chosen: [],
    });
    // The only one that can take it still has to be seen and picked while the user has others.
    expect(open([has, free, locked])).toEqual({
      name: "alim",
      listed: ["free"],
      several: true,
      chosen: [],
    });
    expect(open([free])).toEqual({
      name: "alim",
      listed: ["free"],
      several: false,
      chosen: ["free"],
    });
    // A switched-off environment isn't in the list but still counts as one of the user's.
    expect(open([free], 2)).toMatchObject({ several: true, chosen: [] });
    expect(open([locked, has])).toMatchObject({ kind: "added", note: expect.anything() });
    expect(open([locked])).toMatchObject({ kind: "locked", note: expect.anything() });
    expect(open([free, { ...locked, unsettled: "loading" }])).toBeUndefined();
    const retrying = environment(
      "retrying",
      {},
      { canWriteSettings: false, unsettled: "retrying" },
    );
    expect(open([locked, has, retrying])).toBeUndefined();
    expect(open([free, retrying])).toMatchObject({ listed: ["free"], chosen: [] });

    // Another client can add it to a chosen environment while the form is open.
    const form = toolInstallForm(link, [free], 1);
    if (form?.kind !== "form") throw new Error("expected a form");
    const now = { ...free, settings: has.settings };
    const { mode, environmentIds } = form;
    const targets = toolFormTargets(
      mode,
      [now],
      environmentIds,
      initialDraft(mode, []),
      toolFormChoice(mode, environmentIds),
    );
    expect([targets.chosen, targets.waiting.length]).toEqual([[], 1]);
  });

  it("turns off every spelling of a name on a server that takes the whole list", async () => {
    const legacy = environment(
      "a",
      { disabledAgentMcpServers: ["other"] },
      {
        agentMcpServerUpdates: false,
        agents: read({ servers: [copy("Linear Docs"), copy("linear-docs")] }),
      },
    );
    const row = buildToolRows([legacy], [], null).find(({ key }) => key === "linear-docs")!;
    const patches: unknown[] = [];
    await writeToolAction("agent-off", row, row.cells, () => ({
      signOut: async () => AsyncResult.success(undefined),
      save: async (patch) => {
        patches.push(patch);
        return AsyncResult.success(undefined);
      },
    }));
    expect(patches.at(-1)).toEqual({
      disabledAgentMcpServers: ["other", "Linear Docs", "linear-docs"],
    });
  });
});
