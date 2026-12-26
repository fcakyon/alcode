import type { LiveActivity } from "expo-widgets";
import type { AgentActivityProps } from "../../widgets/AgentActivity";

export function addAgentPushToStartTokenListener(
  _listener: (token: string) => void,
  _onStart: (event: { id: string }) => void,
) {
  return { remove: () => {} };
}

export function dismissEndedAgentLiveActivities(): void {}

export function getAgentLiveActivities(): Array<LiveActivity<AgentActivityProps>> {
  return [];
}

export function startAgentLiveActivity(
  _props: AgentActivityProps,
  _staleDate?: Date,
): LiveActivity<AgentActivityProps> | null {
  return null;
}
