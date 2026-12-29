import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";

import type { EnvironmentConnectionPhase } from "../connection/presentation.ts";
import type { EnvironmentProject } from "../state/models.ts";
import { isPickableProjectMember } from "../state/projectGrouping.ts";
import { isScratchProject } from "../state/projects.ts";
import { availableScratchWorkspaceRoot } from "./projects.ts";

export function cachedScratchProjects(
  projects: ReadonlyArray<EnvironmentProject>,
  serverConfigs: ReadonlyMap<EnvironmentId, Pick<ServerConfig, "scratchWorkspaceRoot">>,
) {
  const cached = new Map<EnvironmentId, EnvironmentProject>();
  for (const project of projects) {
    const root = serverConfigs.get(project.environmentId)?.scratchWorkspaceRoot;
    if (isPickableProjectMember(project) && isScratchProject(project, root)) {
      cached.set(project.environmentId, project);
    }
  }
  return cached;
}

/**
 * Where No project opens: the selected environment, else one that can open it now. An environment
 * the user picked is not redirected. Creating the workspace needs a connection, but a draft can
 * open offline on a cached one, returned as `cachedProject`.
 */
export function resolveScratchTarget(input: {
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly connectionState: EnvironmentConnectionPhase;
  }>;
  readonly serverConfigs: ReadonlyMap<EnvironmentId, Pick<ServerConfig, "scratchWorkspaceRoot">>;
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly pickedEnvironmentId: EnvironmentId | null;
}) {
  const { pickedEnvironmentId, selectedEnvironmentId } = input;
  const picked = pickedEnvironmentId !== null && pickedEnvironmentId === selectedEnvironmentId;
  const preferred = input.environments.find(
    (entry) => entry.environmentId === selectedEnvironmentId,
  );
  if (picked && !preferred) return null;
  const ordered = !preferred
    ? input.environments
    : picked
      ? [preferred]
      : [preferred, ...input.environments.filter((entry) => entry !== preferred)];
  const live = ordered.find(
    ({ environmentId, connectionState }) =>
      availableScratchWorkspaceRoot(connectionState, input.serverConfigs.get(environmentId)) !==
      null,
  );
  if (live) return { environmentId: live.environmentId, ready: true, cachedProject: undefined };

  const cached = cachedScratchProjects(input.projects, input.serverConfigs);
  const target =
    ordered.find((entry) => cached.has(entry.environmentId)) ??
    ordered.find(
      (entry) => input.serverConfigs.get(entry.environmentId)?.scratchWorkspaceRoot != null,
    );
  if (!target) return null;
  const cachedProject = cached.get(target.environmentId);
  return { environmentId: target.environmentId, ready: cachedProject !== undefined, cachedProject };
}
