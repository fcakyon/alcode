import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentProject } from "../state/models.ts";
import { resolveScratchTarget } from "./scratchTarget.ts";

describe("resolveScratchTarget", () => {
  const offline = EnvironmentId.make("offline");
  const live = EnvironmentId.make("live");
  const cachedProject: EnvironmentProject = {
    environmentId: offline,
    id: ProjectId.make("scratch"),
    title: "No project",
    workspaceRoot: "/scratch",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
  };
  const resolve = (
    overrides: Partial<Parameters<typeof resolveScratchTarget>[0]> & {
      readonly liveState?: "connected" | "offline";
    } = {},
  ) =>
    resolveScratchTarget({
      projects: [cachedProject],
      environments: [
        { environmentId: offline, connectionState: "reconnecting" },
        { environmentId: live, connectionState: overrides.liveState ?? "connected" },
      ],
      serverConfigs: new Map([
        [offline, { scratchWorkspaceRoot: "/scratch" }],
        [live, { scratchWorkspaceRoot: "/scratch" }],
      ]),
      selectedEnvironmentId: offline,
      pickedEnvironmentId: null,
      ...overrides,
    });

  it("keeps a connected selection even when another machine comes first", () => {
    expect(
      resolve({
        environments: [live, offline].map((environmentId) => ({
          environmentId,
          connectionState: "connected",
        })),
      }),
    ).toMatchObject({ environmentId: offline, ready: true, cachedProject: undefined });
  });

  it("leaves an offline environment for a connected one unless the user picked it", () => {
    expect(resolve()).toMatchObject({ environmentId: live, ready: true });
    expect(resolve({ pickedEnvironmentId: offline })).toMatchObject({
      environmentId: offline,
      ready: true,
      cachedProject,
    });
    // A pick the draft has since moved away from no longer binds it.
    expect(resolve({ selectedEnvironmentId: live, pickedEnvironmentId: offline })).toMatchObject({
      environmentId: live,
      ready: true,
    });
  });

  it("opens offline only on that environment's own open cached project", () => {
    expect(resolve({ liveState: "offline" })).toMatchObject({
      environmentId: offline,
      cachedProject,
    });
    for (const projects of [
      [],
      [{ ...cachedProject, archivedAt: "2026-01-02T00:00:00.000Z" }],
      [{ ...cachedProject, environmentId: live }],
    ]) {
      expect(resolve({ projects, pickedEnvironmentId: offline })).toMatchObject({
        environmentId: offline,
        ready: false,
        cachedProject: undefined,
      });
    }
  });
});
