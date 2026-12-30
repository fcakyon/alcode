import { RegistryContext } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { createThreadRuntimeModePicker } from "@t3tools/client-runtime/state/thread-workflows";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { msg, useMessages } from "gt-react";
import { useContext } from "react";

import { type ComposerThreadTarget, useComposerDraftStore } from "../../composerDraftStore";
import { readEnvironmentScope } from "../../state/session";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { stackedThreadToast, toastManager } from "../ui/toast";

const pickRuntimeMode = createThreadRuntimeModePicker();

export const waitForPendingThreadRuntimeMode = (threadKey: string) =>
  pickRuntimeMode.flush(threadKey);

export const resolveEffectiveThreadRuntimeMode = (
  threadKey: string,
  thread: {
    readonly runtimeMode: RuntimeMode;
    readonly runtimeModeVersion?: number | undefined;
  },
) => pickRuntimeMode.resolve(threadKey, thread);

/** Sets an existing thread's permissions on the server immediately, matching model selection. */
export function useApplyThreadRuntimeMode() {
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const setRuntimeMode = useOrchestrationCommand(threadEnvironment.setRuntimeMode, {
    label: "change permissions",
    reportFailure: false,
  });
  return (target: ComposerThreadTarget, mode: RuntimeMode) => {
    if (typeof target === "string") return Promise.resolve();
    const threadKey = scopedThreadKey(target);
    const store = useComposerDraftStore.getState();
    const thread = registry.get(environmentThreadShells.threadShellAtom(target));
    const canPersist =
      thread !== null &&
      !store.draftThreadsByThreadKey[threadKey] &&
      readEnvironmentScope(target.environmentId, AuthOrchestrationOperateScope);
    return pickRuntimeMode({
      key: threadKey,
      runtimeMode: mode,
      currentMode: thread?.runtimeMode,
      expectedVersion: thread?.runtimeModeVersion ?? 0,
      canPersist,
      setDraft: (next) => useComposerDraftStore.getState().setRuntimeMode(target, next),
      releaseDraft: (saved) => useComposerDraftStore.getState().releaseRuntimeMode(target, saved),
      persist: (next, expectedRuntimeModeVersion) =>
        setRuntimeMode({
          environmentId: target.environmentId,
          input: {
            threadId: target.threadId,
            runtimeMode: next,
            expectedRuntimeModeVersion,
          },
        }),
      onFailure: (error) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: m(msg("Could not update permissions")),
            description: m(
              msg`Permissions were not saved. ${{ detail: thrownErrorMessage(error, m) ?? m(msg("Try again.")) }}`,
            ),
          }),
        );
      },
    });
  };
}
