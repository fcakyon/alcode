import { widgetUsagePaces } from "@t3tools/client-runtime/usage-paces";
import { collectLimitAccounts } from "@t3tools/shared/usageLimits";
import { requireNativeModule } from "expo";
import { addPushToStartTokenListener } from "expo-widgets";
import { msg } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";
import AgentActivity, { type AgentActivityProps } from "../../widgets/AgentActivity";

export function addAgentPushToStartTokenListener(
  listener: (token: string) => void,
  onStart: (event: { id: string }) => void,
) {
  const activities = requireNativeModule<{
    addListener(
      event: "onExpoWidgetsActivityStarted",
      listener: (event: { id: string }) => void,
    ): { remove(): void };
  }>("ExpoWidgets").addListener("onExpoWidgetsActivityStarted", onStart);
  const tokens = addPushToStartTokenListener((event) => listener(event.activityPushToStartToken));
  return {
    remove() {
      activities.remove();
      tokens.remove();
    },
  };
}

export function dismissEndedAgentLiveActivities() {
  AgentActivity.dismissEnded();
}

export function getAgentLiveActivities() {
  return AgentActivity.getInstances();
}

export function startAgentLiveActivity(
  props: AgentActivityProps,
  staleDate?: Date,
  resolve?: MessageResolver,
) {
  if (!resolve) return AgentActivity.start(props, undefined, staleDate);
  const accounts = collectLimitAccounts(
    appAtomRegistry.get(environmentPresentations.presentationsWithProvidersAtom),
  );
  const now = Date.now();
  const row = widgetUsagePaces(accounts, resolve).find(
    (row) => row.expiresAt > now && (row.session?.over || row.weekly?.over),
  );
  if (!row) return AgentActivity.start(props, undefined, staleDate);
  const session = (row.session?.margin ?? Infinity) <= (row.weekly?.margin ?? Infinity);
  const pace = session ? row.session : row.weekly;
  const worstPace = {
    ...pace!,
    label: row.label,
    period: session
      ? resolve(msg({ context: "usage limit window" })`Session`)
      : resolve(msg({ context: "usage limit window" })`Weekly`),
  };
  return AgentActivity.start({ ...props, worstPace }, undefined, staleDate);
}
