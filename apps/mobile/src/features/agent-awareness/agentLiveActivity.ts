import type { MessageResolver } from "../../i18n/messages";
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
  _resolve?: MessageResolver,
): LiveActivity<AgentActivityProps> | null {
  return null;
}
