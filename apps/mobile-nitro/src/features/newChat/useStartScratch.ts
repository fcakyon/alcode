import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { useAtomValue } from "@effect/atom-react";
import type { useNewChatContext } from "./newChatContext.ts";
import { environmentServerConfigsAtom } from "../../state/threadList.ts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { resolveScratchTarget } from "@t3tools/client-runtime/operations/scratch-target";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { msg } from "gt-i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigation } from "nitro-ui-navigation";

import { m as mNow } from "../../i18n/messages.ts";
import { type NewChatDraft, newChatDraftAtom, updateNewChat } from "../../state/newChat.ts";
import { projectEnvironment } from "../../state/projects.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { alert } from "../../ui/uikit.ts";

/** Moves the draft to No project on `target`. Leaving the screen cancels a folder being created. */
export function useStartScratch(
  draft: NewChatDraft,
  context: ReturnType<typeof useNewChatContext>,
  scope: "picker" | "composer",
) {
  const { allProjects, targets, environmentId, hasSavedProject } = context;
  const serverConfigs = useAtomValue(environmentServerConfigsAtom);
  const bound = hasSavedProject || draft.group !== undefined;
  const selectedEnvironmentId = bound ? draft.environmentId : environmentId;
  const pickedEnvironmentId =
    bound || (scope === "composer" && context.projects.length === 0)
      ? selectedEnvironmentId
      : (draft.pickedEnvironmentId ?? null);
  const scratchTarget = useMemo(
    () =>
      resolveScratchTarget({
        projects: allProjects,
        environments: targets,
        serverConfigs,
        selectedEnvironmentId,
        pickedEnvironmentId,
      }),
    [allProjects, targets, serverConfigs, selectedEnvironmentId, pickedEnvironmentId],
  );
  const navigation = useNavigation();
  const [openingScratch, setOpeningScratch] = useState(false);
  const pendingRef = useRef<AbortController | null>(null);
  useEffect(() => {
    const cancel = () => {
      pendingRef.current?.abort();
      pendingRef.current = null;
    };
    const offBlur = navigation.addListener("blur", () => {
      cancel();
      setOpeningScratch(false);
    });
    return () => {
      offBlur();
      cancel();
    };
  }, [navigation]);

  /** Whether the draft moved. */
  const startScratch = async (chosen?: EnvironmentId): Promise<boolean> => {
    const isCurrent = () =>
      navigation.isFocused() && appAtomRegistry.get(newChatDraftAtom) === draft;
    if (pendingRef.current !== null || !isCurrent()) return false;
    const target =
      chosen === undefined
        ? scratchTarget
        : resolveScratchTarget({
            projects: allProjects,
            environments: targets,
            serverConfigs,
            selectedEnvironmentId: chosen,
            pickedEnvironmentId: chosen,
          });
    if (chosen !== undefined && !target?.ready) {
      alert(
        mNow(msg("Could not start without a project")),
        mNow(msg("This machine cannot start threads without a project.")),
      );
      return false;
    }
    if (!target?.ready) return false;
    let project = target.cachedProject;
    if (!project) {
      const request = new AbortController();
      pendingRef.current = request;
      setOpeningScratch(true);
      const result = await runAtomCommand(
        appAtomRegistry,
        projectEnvironment.openScratch,
        { environmentId: target.environmentId, input: {} },
        { reportFailure: false, signal: request.signal },
      );
      if (pendingRef.current !== request) return false;
      pendingRef.current = null;
      setOpeningScratch(false);
      if (!isCurrent()) return false;
      if (result._tag === "Failure") {
        if (!isAtomCommandInterrupted(result)) {
          alert(
            mNow(msg("Could not start without a project")),
            errorDisplayMessage(squashAtomCommandFailure(result), mNow) ??
              mNow(msg("The folder for threads without a project could not be created.")),
          );
        }
        return false;
      }
      project = result.value;
    }
    updateNewChat({
      environmentId: project.environmentId,
      projectId: project.id,
      ...(chosen === undefined ? {} : { pickedEnvironmentId: chosen }),
      workspaceMode: "local",
      baseBranch: null,
      repositories: null,
    });
    return true;
  };
  return { scratchTarget, openingScratch, startScratch };
}
