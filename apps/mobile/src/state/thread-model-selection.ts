import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { createThreadRuntimeModePicker } from "@t3tools/client-runtime/state/thread-workflows";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";

import { scopedThreadKey } from "../lib/scopedEntities";
import * as Dialog from "../components/ui/Dialog";
import { type M, msg } from "gt-react-native";
import { appAtomRegistry } from "./atom-registry";
import { activeComposerDraftKey, getQueuedRunEdit, isQueuedRunEditSaving } from "./queued-run-edit";
import { readEnvironmentScope } from "./session";
import { environmentThreadShells, threadEnvironment } from "./threads";
import {
  releaseComposerDraftModelSelection,
  releaseComposerDraftRuntimeMode,
  updateComposerDraftSettings,
} from "./use-composer-drafts";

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

/** Sets an existing thread's pick on the thread, so any next turn runs on it. */
export function selectThreadModel(
  ref: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly draftKey?: string;
  },
  value: ModelSelection,
  m: M,
): void {
  const threadKey = scopedThreadKey(ref.environmentId, ref.threadId);
  // Its own object, so an older reply for an equal pick cannot release this one.
  const modelSelection = { ...value };
  const draftKey = activeComposerDraftKey(
    threadKey,
    ref.draftKey ?? threadKey,
    getQueuedRunEdit(threadKey),
  );
  if (draftKey !== threadKey && isQueuedRunEditSaving(threadKey)) return;
  updateComposerDraftSettings(draftKey, { modelSelection });
  if (draftKey !== threadKey) return;
  const thread = appAtomRegistry.get(environmentThreadShells.threadShellAtom(ref));
  // Another instance replaces the live session, which may hold an open question; that pick
  // still waits for a sent message.
  if (
    thread?.modelSelection.instanceId !== modelSelection.instanceId ||
    !readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope)
  ) {
    return;
  }
  void runAtomCommand(
    appAtomRegistry,
    threadEnvironment.setModelSelection,
    { environmentId: ref.environmentId, input: { threadId: ref.threadId, modelSelection } },
    { label: "change model", reportFailure: true, reportDefect: true },
  ).then((result) => {
    // Released on the reply, so a later change from another client shows.
    if (result._tag === "Success") {
      releaseComposerDraftModelSelection(threadKey, modelSelection);
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        m(msg("Could not apply model selection")),
        m(
          msg`This model pick was not saved. ${{ detail: errorDisplayMessage(error, m) ?? m(msg("Try again.")) }}`,
        ),
      );
    }
  });
}

/** Sets an existing thread's permissions on the server immediately, matching model selection. */
export function selectThreadRuntimeMode(
  ref: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly draftKey?: string;
  },
  runtimeMode: RuntimeMode,
  m: M,
): void {
  const threadKey = scopedThreadKey(ref.environmentId, ref.threadId);
  const draftKey = activeComposerDraftKey(
    threadKey,
    ref.draftKey ?? threadKey,
    getQueuedRunEdit(threadKey),
  );
  if (draftKey !== threadKey) {
    if (isQueuedRunEditSaving(threadKey)) return;
    updateComposerDraftSettings(draftKey, { runtimeMode });
    return;
  }
  const thread = appAtomRegistry.get(environmentThreadShells.threadShellAtom(ref));
  const canPersist =
    thread !== null && readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope);
  void pickRuntimeMode({
    key: threadKey,
    runtimeMode,
    currentMode: thread?.runtimeMode,
    expectedVersion: thread?.runtimeModeVersion ?? 0,
    canPersist,
    setDraft: (next) => updateComposerDraftSettings(threadKey, { runtimeMode: next }),
    releaseDraft: (saved) => releaseComposerDraftRuntimeMode(threadKey, saved),
    persist: (next, expectedRuntimeModeVersion) =>
      runAtomCommand(
        appAtomRegistry,
        threadEnvironment.setRuntimeMode,
        {
          environmentId: ref.environmentId,
          input: {
            threadId: ref.threadId,
            runtimeMode: next,
            expectedRuntimeModeVersion,
          },
        },
        { label: "change permissions", reportFailure: false, reportDefect: true },
      ),
    onFailure: (error) => {
      Dialog.alert(
        m(msg("Could not update permissions")),
        m(
          msg`Permissions were not saved. ${{ detail: errorDisplayMessage(error, m) ?? m(msg("Try again.")) }}`,
        ),
      );
    },
  });
}
