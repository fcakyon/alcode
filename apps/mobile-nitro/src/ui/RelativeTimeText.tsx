import { minuteTick } from "@t3tools/client-runtime/clock";
import {
  formatCompactRelativeTime,
  formatRelativeTimeLabel,
  formatRelativeTimeSentence,
  type RelativeTimeSentence,
} from "@t3tools/client-runtime/relative-time";
import { Text } from "nitro-ui-renderer";
import { type ComponentProps, useSyncExternalStore } from "react";

import { useMessages } from "../i18n/messages.ts";

/**
 * apps/mobile's RelativeTime: `sentence` wraps the time in one translated message, `format="label"`
 * renders "5m ago", and the default compact form renders "5m". The label ticks itself, so a list's
 * rows need no clock in their data.
 */
export function RelativeTimeText(
  props: ComponentProps<typeof Text> & {
    readonly timestamp: string;
    readonly sentence?: RelativeTimeSentence;
    readonly format?: "compact" | "label";
  },
) {
  const { timestamp, sentence, format, ...text } = props;
  const m = useMessages();
  const label = useSyncExternalStore(minuteTick.subscribe, () =>
    sentence
      ? formatRelativeTimeSentence(timestamp, sentence, m)
      : format === "label"
        ? formatRelativeTimeLabel(timestamp, m)
        : formatCompactRelativeTime(timestamp, m),
  );
  return label === "" ? null : <Text {...text}>{label}</Text>;
}
