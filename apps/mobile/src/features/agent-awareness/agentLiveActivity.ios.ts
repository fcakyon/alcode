import { requireNativeModule } from "expo";
import { addPushToStartTokenListener } from "expo-widgets";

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

export function startAgentLiveActivity(props: AgentActivityProps, staleDate?: Date) {
  return AgentActivity.start(props, undefined, staleDate);
}
