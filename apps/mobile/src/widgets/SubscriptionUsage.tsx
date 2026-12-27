import { Capsule, HStack, Image, Rectangle, Spacer, Text, VStack, ZStack } from "@expo/ui/swift-ui";
import {
  accessibilityElement,
  accessibilityLabel,
  containerBackground,
  environment,
  font,
  foregroundStyle,
  frame,
  layoutPriority,
  lineLimit,
  minimumScaleFactor,
  monospacedDigit,
  resizable,
  widgetURL,
} from "@expo/ui/swift-ui/modifiers";
import { createWidget, type WidgetEnvironment } from "expo-widgets";

import type { SubscriptionUsageSnapshot as SubscriptionUsageProps } from "./subscriptionUsageSnapshot";

type UsagePeriod = "auto" | "session" | "weekly";
type UsageConfiguration = { codexPeriod?: UsagePeriod; claudePeriod?: UsagePeriod };

function SubscriptionUsage(
  props: SubscriptionUsageProps,
  widgetEnvironment: WidgetEnvironment<UsageConfiguration> & {
    showsContainerBackground?: boolean;
  },
) {
  "widget";
  // The extension evaluates this function without the app's module scope.
  const family = widgetEnvironment.widgetFamily;
  // Gallery snapshots can render an old timeline entry after it has expired.
  const now = Math.max(widgetEnvironment.date?.getTime() ?? 0, Date.now());
  const accessory = family === "accessoryRectangular";
  const single = accessory || family === "systemSmall";
  const extraLarge = family === "systemExtraLarge";
  const simplified = widgetEnvironment.levelOfDetail === "simplified";
  const familyLimit = single ? 1 : extraLarge ? 12 : family === "systemLarge" ? 6 : 3;
  const limit = simplified ? Math.ceil(familyLimit / 2) : familyLimit;
  const monochrome =
    widgetEnvironment.widgetRenderingMode !== "fullColor" || widgetEnvironment.isLuminanceReduced;
  const mode = props.theme?.mode;
  const appearance =
    mode === "light" || mode === "dark"
      ? mode
      : widgetEnvironment.colorScheme === "dark"
        ? "dark"
        : "light";
  // StandBy can remove the card even in full color; colors must then follow the host.
  const palette =
    !accessory && !monochrome && widgetEnvironment.showsContainerBackground !== false
      ? props.theme?.[appearance]
      : undefined;
  const light = (palette ? appearance : widgetEnvironment.colorScheme) === "light";
  const primary = palette?.foreground ?? "primary";
  const secondary = palette?.secondary ?? "secondary";
  // English until the app publishes its first snapshot in the UI language.
  const text = props.text ?? {
    session: "Session",
    weekly: "Weekly",
    refresh: "Open T3 to refresh",
    noSessionLimit: "No session limit reported",
    noWeeklyLimit: "No weekly limit reported",
    noLimits: "No subscription limits available.",
    asOf: "As of {time}",
    tapToConnect: "Tap to connect in T3",
    windowAccessibility: "{provider}, {window}, {remaining} percent remaining. {reset}. {detail}.",
  };

  type Pace = NonNullable<NonNullable<SubscriptionUsageProps["paces"]>[number]["session"]>;
  const periodFor = (driver: string): UsagePeriod =>
    (driver === "codex"
      ? widgetEnvironment.configuration?.codexPeriod
      : driver === "claudeAgent"
        ? widgetEnvironment.configuration?.claudePeriod
        : undefined) ?? "auto";
  const fresh = (props.paces ?? []).filter((row) => row.expiresAt > now);
  const accounts = fresh
    .map((row) => {
      const period = periodFor(row.driver);
      const cells = (["session", "weekly"] as const).flatMap((kind) => {
        const pace = period === "auto" || period === kind ? row[kind] : null;
        return pace ? [{ kind, pace }] : [];
      });
      // The tightest selected period leads, so one-account families show what runs out first.
      cells.sort((a, b) => (a.pace.margin ?? 101) - (b.pace.margin ?? 101));
      return { driver: row.driver, label: row.label, cells };
    })
    .filter((account) => account.cells.length > 0)
    .sort((a, b) => (a.cells[0]?.pace.margin ?? 101) - (b.cells[0]?.pace.margin ?? 101))
    .slice(0, limit);
  type Account = (typeof accounts)[number];
  const kinds = (["session", "weekly"] as const).filter((kind) =>
    accounts.some((account) => account.cells.some((cell) => cell.kind === kind)),
  );

  const percent = new Intl.NumberFormat(undefined, {
    style: "percent",
    signDisplay: "exceptZero",
  });
  const marginLabel = (pace: Pace) =>
    pace.margin == null ? "\u2013" : percent.format(pace.margin / 100);
  const tone = (pace: Pace) =>
    monochrome
      ? primary
      : pace.margin == null
        ? secondary
        : pace.over
          ? light
            ? "#985200"
            : "#ffb340"
          : light
            ? "#1b7534"
            : "#5fd37a";
  const accountLabel = (account: Account) =>
    account.cells
      .map(({ kind, pace }) =>
        text.windowAccessibility
          .replace("{provider}", () => account.label)
          .replace("{window}", () => text[kind])
          .replace("{remaining}", String(pace.remaining))
          .replace("{reset}", () => pace.resetSpoken)
          .replace("{detail}", () => marginLabel(pace)),
      )
      .join(" ");

  // Widgets cannot measure themselves. A gradient whose stops nearly touch draws a hard edge at a
  // share of any width, which places both the fill and the target tick.
  const renderBar = (pace: Pace) => {
    const fill = pace.remaining / 100;
    const ink = monochrome || !light ? "#ffffff" : "#000000";
    const tickWidth = 0.028;
    const tick =
      pace.target == null
        ? null
        : Math.min(1 - tickWidth, Math.max(0, pace.target / 100 - tickWidth / 2));
    return (
      <ZStack modifiers={[frame({ height: 9 })]}>
        <Capsule
          modifiers={[
            frame({ height: 3 }),
            foregroundStyle({
              type: "linearGradient",
              colors: [
                monochrome ? ink : tone(pace),
                palette?.track ?? `${ink}${monochrome ? "4d" : "24"}`,
              ],
              startPoint: { x: fill, y: 0 },
              endPoint: { x: fill + 0.001, y: 0 },
            }),
          ]}
        />
        {tick === null ? null : (
          <Rectangle
            modifiers={[
              foregroundStyle({
                type: "linearGradient",
                colors: [`${ink}00`, ...Array.from({ length: 10 }, () => ink), `${ink}00`],
                startPoint: { x: tick, y: 0 },
                endPoint: { x: tick + tickWidth, y: 0 },
              }),
            ]}
          />
        )}
      </ZStack>
    );
  };

  // Template logos take the tint; UsageAntigravity is full color and ignores it.
  const providerMark = (driver: string): { assetName?: string; color: string } => {
    switch (driver) {
      case "codex":
        return { assetName: "UsageCodex", color: primary };
      case "claudeAgent":
        return { assetName: "UsageClaude", color: "#d97757" };
      case "opencode":
        return { assetName: "UsageOpenCode", color: primary };
      case "grok":
        return { assetName: "UsageGrok", color: primary };
      case "antigravity":
        return { assetName: "UsageAntigravity", color: primary };
      default:
        return { color: secondary };
    }
  };
  const renderAccountName = (account: Account) => {
    const mark = providerMark(account.driver);
    return (
      <HStack spacing={5} modifiers={[frame({ maxWidth: Infinity, alignment: "leading" })]}>
        <HStack
          modifiers={[
            frame({ width: 14, height: 14 }),
            foregroundStyle(monochrome ? primary : mark.color),
          ]}
        >
          {mark.assetName ? (
            <Image assetName={mark.assetName} modifiers={[resizable()]} />
          ) : (
            <Image systemName="circle" modifiers={[resizable()]} />
          )}
        </HStack>
        <Text
          modifiers={[
            font({ size: 13, weight: single ? "semibold" : "medium" }),
            foregroundStyle(primary),
            lineLimit(1),
            minimumScaleFactor(0.8),
          ]}
        >
          {account.label}
        </Text>
      </HStack>
    );
  };
  const renderMargin = (pace: Pace, size: number) => (
    <Text
      modifiers={[
        font({ size, weight: "semibold" }),
        monospacedDigit(),
        foregroundStyle(tone(pace)),
        lineLimit(1),
        layoutPriority(1),
      ]}
    >
      {marginLabel(pace)}
    </Text>
  );
  const caption = [font({ size: 11 }), foregroundStyle(secondary), lineLimit(1)];
  const renderReset = (pace: Pace, size = 11) =>
    pace.reset ? (
      <HStack spacing={2} modifiers={[foregroundStyle(secondary)]}>
        <Image systemName="arrow.clockwise" modifiers={[font({ size: 9 })]} />
        <Text
          modifiers={[font({ size }), monospacedDigit(), lineLimit(1), minimumScaleFactor(0.8)]}
        >
          {pace.reset}
        </Text>
      </HStack>
    ) : null;

  const renderSingle = (account: Account) => (
    <VStack
      alignment="leading"
      spacing={accessory ? 1 : 6}
      modifiers={[accessibilityElement("ignore"), accessibilityLabel(accountLabel(account))]}
    >
      {renderAccountName(account)}
      {(accessory
        ? account.cells.slice(0, 1)
        : kinds.flatMap((kind) => account.cells.filter((cell) => cell.kind === kind))
      ).map(({ kind, pace }) => (
        <VStack key={kind} alignment="leading" spacing={1}>
          <HStack spacing={4}>
            <Text modifiers={caption}>{text[kind]}</Text>
            <Spacer minLength={4} />
            {renderMargin(pace, 15)}
          </HStack>
          <HStack spacing={6}>
            {renderBar(pace)}
            {account.cells.some((cell) => cell.pace.reset) ? (
              <HStack modifiers={[frame({ width: 54, alignment: "trailing" })]}>
                {renderReset(pace)}
              </HStack>
            ) : null}
          </HStack>
        </VStack>
      ))}
    </VStack>
  );

  // Three medium rows leave no height for a reset line, so there it sits beside the margin.
  const inlineReset = family === "systemMedium";
  const columnWidth = inlineReset ? 88 : 68;
  const checkedAt = Math.min(...fresh.map((row) => row.checkedAt));
  const asOf = fresh.length
    ? text.asOf.replace("{time}", () =>
        new Date(checkedAt).toLocaleString(undefined, {
          hour: "numeric",
          minute: "2-digit",
          month: "short",
          day: "numeric",
        }),
      )
    : "";
  const renderTable = (rows: readonly Account[], heading: string) => (
    <VStack
      key={heading || "continued"}
      alignment="leading"
      spacing={5}
      modifiers={[frame({ maxWidth: Infinity, alignment: "leading" })]}
    >
      <HStack spacing={8}>
        <Text
          modifiers={[
            ...caption,
            minimumScaleFactor(0.8),
            frame({ maxWidth: Infinity, alignment: "leading" }),
          ]}
        >
          {heading}
        </Text>
        {kinds.map((kind) => (
          <Text
            key={kind}
            modifiers={[
              font({ size: 11, weight: "semibold" }),
              foregroundStyle(secondary),
              lineLimit(1),
              frame({ width: columnWidth, alignment: "leading" }),
            ]}
          >
            {text[kind]}
          </Text>
        ))}
      </HStack>
      {rows.map((account) => (
        <HStack
          key={account.label}
          spacing={8}
          modifiers={[accessibilityElement("ignore"), accessibilityLabel(accountLabel(account))]}
        >
          {renderAccountName(account)}
          {kinds.map((kind) => {
            const pace = account.cells.find((cell) => cell.kind === kind)?.pace;
            return (
              <VStack
                key={kind}
                alignment="leading"
                spacing={1}
                modifiers={[frame({ width: columnWidth, alignment: "leading" })]}
              >
                {pace ? (
                  <HStack spacing={0}>
                    {renderMargin(pace, 13)}
                    <Spacer minLength={3} />
                    {inlineReset ? renderReset(pace, 10) : null}
                  </HStack>
                ) : (
                  <Text modifiers={caption}>{"\u2013"}</Text>
                )}
                {pace ? renderBar(pace) : null}
                {pace && !inlineReset ? renderReset(pace) : null}
              </VStack>
            );
          })}
        </HStack>
      ))}
    </VStack>
  );

  const first = accounts[0];
  const emptyMessage =
    fresh.length > 0
      ? widgetEnvironment.configuration?.codexPeriod === "weekly" ||
        widgetEnvironment.configuration?.claudePeriod === "weekly"
        ? text.noWeeklyLimit
        : text.noSessionLimit
      : props.checkedAt
        ? text.refresh
        : props.paces?.length === 0
          ? text.noLimits
          : text.tapToConnect;
  return (
    <VStack
      alignment="leading"
      spacing={4}
      modifiers={[
        ...(props.url ? [widgetURL(props.url)] : []),
        ...(palette
          ? [
              containerBackground(palette.background, "widget"),
              environment("colorScheme", appearance),
            ]
          : []),
      ]}
    >
      {!first ? (
        <Text modifiers={[font({ size: 12 }), foregroundStyle(secondary), lineLimit(3)]}>
          {emptyMessage}
        </Text>
      ) : single ? (
        renderSingle(first)
      ) : accounts.length > 6 ? (
        <HStack alignment="top" spacing={24}>
          {renderTable(accounts.slice(0, 6), asOf)}
          {renderTable(accounts.slice(6), "")}
        </HStack>
      ) : (
        renderTable(accounts, asOf)
      )}
      {accessory ? null : <Spacer minLength={0} />}
      {first && family === "systemSmall" && asOf ? (
        <Text modifiers={[...caption, minimumScaleFactor(0.8)]}>{asOf}</Text>
      ) : null}
    </VStack>
  );
}

export default createWidget("SubscriptionUsage", SubscriptionUsage);
