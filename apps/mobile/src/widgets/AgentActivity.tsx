import {
  Capsule,
  HStack,
  Image,
  Link,
  Rectangle,
  Spacer,
  Text,
  VStack,
  ZStack,
} from "@expo/ui/swift-ui";
import type { ComponentProps } from "react";
import {
  accessibilityElement,
  accessibilityLabel,
  activityBackgroundTint,
  buttonStyle,
  font,
  foregroundStyle,
  frame,
  layoutPriority,
  lineLimit,
  minimumScaleFactor,
  monospacedDigit,
  padding,
  resizable,
  widgetURL,
} from "@expo/ui/swift-ui/modifiers";
import {
  createLiveActivity,
  type LiveActivityComponent,
  type LiveActivityLayout,
} from "expo-widgets";

type LiveActivityEnvironment = Parameters<LiveActivityComponent<AgentActivityProps>>[1];

export type AgentActivityPhase =
  | "starting"
  | "running"
  | "waiting_for_approval"
  | "waiting_for_input"
  | "completed"
  | "failed"
  | "stale";

export interface AgentActivityRowProps {
  readonly environmentId: string;
  readonly threadId: string;
  readonly projectTitle: string;
  readonly threadTitle: string;
  readonly modelTitle: string;
  readonly phase: AgentActivityPhase;
  readonly status: string;
  readonly updatedAt: string;
  readonly deepLink: string;
}

/**
 * Copy for the widget extension, which runs without the app's catalogs. Count-keyed tables hold
 * one string per count. Live Activities updated by push have none and fall back to English.
 */
export interface AgentActivityText {
  readonly outOfDate: string;
  readonly failed: string;
  readonly done: string;
  readonly workFailed: string;
  readonly workCompleted: string;
  readonly statusOutOfDate: string;
  readonly approval: string;
  readonly input: string;
  readonly noActiveAgents: string;
  readonly activeAgents: Readonly<Record<string, string>>;
  readonly active: Readonly<Record<string, string>>;
  readonly needAttention: Readonly<Record<string, string>>;
  readonly needYou: Readonly<Record<string, string>>;
}

/** The account furthest behind its even pace. Omit unknown fields: widget storage rejects null. */
export interface AgentActivityWorstPace {
  readonly label: string;
  readonly period: string;
  readonly remaining: number;
  readonly target?: number | null;
  readonly margin?: number | null;
  readonly expiresAt: number;
  readonly over: boolean;
  readonly resetSpoken: string;
}

export interface AgentActivityProps {
  readonly worstPace?: AgentActivityWorstPace;
  readonly text?: AgentActivityText;
  readonly title: string;
  readonly subtitle: string;
  readonly activeCount: number;
  readonly updatedAt: string;
  readonly activities: ReadonlyArray<AgentActivityRowProps>;
}

// Widget serialization excludes module helpers; use only imported view/modifier factories.
function AgentActivity(
  props: AgentActivityProps,
  environment: LiveActivityEnvironment,
): LiveActivityLayout {
  "widget";

  const text = props.text;
  // Hierarchical foregrounds inherit system tint and vibrancy.
  type Foreground = Parameters<typeof foregroundStyle>[0];
  const primaryForeground = { type: "hierarchical", style: "primary" } as const;
  const secondaryForeground = { type: "hierarchical", style: "secondary" } as const;
  const monochrome =
    environment.widgetRenderingMode === "accented" || environment.widgetRenderingMode === "vibrant";

  // iPhone uses dark Live Activity material, macOS light; choose the web palette variant by color scheme.
  const isLightScheme = environment.colorScheme === "light";
  const phaseTint = (phase: AgentActivityPhase | undefined): Foreground => {
    if (environment.isLuminanceReduced) {
      return secondaryForeground;
    }
    if (monochrome) {
      return primaryForeground;
    }
    switch (phase) {
      case "waiting_for_approval":
        return isLightScheme ? "#d97706" : "#fcd34d";
      case "waiting_for_input":
        return isLightScheme ? "#4f46e5" : "#a5b4fc";
      case "failed":
        return isLightScheme ? "#dc2626" : "#fca5a5";
      case "completed":
        return isLightScheme ? "#059669" : "#6ee7b7";
      case "stale":
        return secondaryForeground;
      case "starting":
      case "running":
      default:
        return isLightScheme ? "#0284c7" : "#7dd3fc";
    }
  };

  const phasePriority = (phase: AgentActivityPhase): number => {
    if (phase === "waiting_for_approval" || phase === "waiting_for_input") return 0;
    if (phase === "failed") return 1;
    if (phase === "running" || phase === "starting") return 2;
    return 3;
  };
  // Mark in-flight rows stale after expiry so they cannot claim agents still work.
  const activities: ReadonlyArray<AgentActivityRowProps> = environment.isStale
    ? props.activities.map((row) =>
        row.phase === "completed" || row.phase === "failed"
          ? row
          : { ...row, phase: "stale", status: text?.outOfDate ?? "Out of date" },
      )
    : props.activities;
  const ordered = [...activities].sort((a, b) => phasePriority(a.phase) - phasePriority(b.phase));
  const row0 = ordered[0];
  const row1 = ordered[1];
  const row2 = ordered[2];
  const row3 = ordered[3];
  const row4 = ordered[4];

  const attentionRows = activities.filter(
    (row) => row.phase === "waiting_for_approval" || row.phase === "waiting_for_input",
  );
  const attentionRow = attentionRows[0];
  const failedRow = activities.find((row) => row.phase === "failed");
  const heroRow = attentionRow ?? failedRow ?? row0;
  const tint = phaseTint(heroRow?.phase);
  const headerTint = attentionRow
    ? phaseTint(attentionRow.phase)
    : failedRow
      ? phaseTint(failedRow.phase)
      : tint;

  const allDone = props.activeCount === 0;
  const doneLabel = failedRow ? (text?.failed ?? "Failed") : (text?.done ?? "Done");
  const outcomeLabel = failedRow
    ? (text?.workFailed ?? "Agent work failed")
    : (text?.workCompleted ?? "Agent work completed");

  const agentWord = props.activeCount === 1 ? "agent" : "agents";
  const agentsLabel = allDone
    ? outcomeLabel
    : environment.isStale
      ? (text?.statusOutOfDate ?? "Agent status out of date")
      : (text?.activeAgents[String(props.activeCount)] ??
        `${props.activeCount} active ${agentWord}`);
  const attentionLabel =
    attentionRows.length > 0
      ? (text?.needAttention[String(attentionRows.length)] ??
        `${attentionRows.length} need${attentionRows.length === 1 ? "s" : ""} attention`)
      : "";
  const activeLabel = allDone
    ? doneLabel
    : environment.isStale
      ? (text?.outOfDate ?? "Out of date")
      : (text?.active[String(props.activeCount)] ?? `${props.activeCount} active`);
  // Widget taps target the containing app, so its production scheme is safe in every build.
  const rowDeepLink = (row: AgentActivityRowProps | undefined): string | null =>
    row && row.deepLink.startsWith("/") && !row.deepLink.startsWith("//")
      ? `t3code://${row.deepLink.slice(1)}`
      : null;
  const deepLink = rowDeepLink(attentionRow ?? row0);
  const linkModifiers = deepLink ? [widgetURL(deepLink)] : [];

  type SFName = NonNullable<ComponentProps<typeof Image>["systemName"]>;
  const phaseSymbol = (phase: AgentActivityPhase): SFName => {
    switch (phase) {
      case "waiting_for_approval":
        return "exclamationmark.circle.fill";
      case "waiting_for_input":
        return "questionmark.circle.fill";
      case "failed":
        return "xmark.octagon.fill";
      case "completed":
        return "checkmark.circle.fill";
      case "starting":
        return "circle.dotted";
      case "stale":
        return "clock.arrow.circlepath";
      case "running":
      default:
        // Matches the thread list's Working indicator.
        return "circle.dashed";
    }
  };

  // SF Symbols, like the logo, ignore frame/foregroundStyle applied directly to
  // the image; size + tint them through a container the resizable symbol fills.
  const renderGlyph = (
    systemName: SFName,
    size: number,
    color: Foreground,
    modifiers: typeof linkModifiers = [],
  ) => (
    <HStack
      modifiers={[frame({ width: size, height: size }), foregroundStyle(color), ...modifiers]}
    >
      <Image systemName={systemName} modifiers={[resizable()]} />
    </HStack>
  );

  const renderCompactRowContent = (row: AgentActivityRowProps) => (
    <HStack spacing={7} alignment="center">
      {renderGlyph(phaseSymbol(row.phase), 12, phaseTint(row.phase))}
      <Text
        modifiers={[
          font({ weight: "semibold", size: 13 }),
          foregroundStyle(primaryForeground),
          lineLimit(1),
        ]}
      >
        {row.threadTitle}
      </Text>
      {/* Bare texts share shrinkage proportionally; project frames or layoutPriority would prevent balanced truncation. */}
      <Text modifiers={[font({ size: 11 }), foregroundStyle(secondaryForeground), lineLimit(1)]}>
        {row.projectTitle}
      </Text>
      <Spacer minLength={8} />
      <Text
        modifiers={[
          font({ weight: "semibold", size: 11 }),
          foregroundStyle(phaseTint(row.phase)),
          layoutPriority(1),
        ]}
      >
        {row.status}
      </Text>
    </HStack>
  );

  // widgetURL covers the whole card, so each row links to its own thread.
  const renderCompactRow = (row: AgentActivityRowProps) => {
    const destination = rowDeepLink(row);
    return destination ? (
      <Link destination={destination} modifiers={[buttonStyle("plain")]}>
        {renderCompactRowContent(row)}
      </Link>
    ) : (
      renderCompactRowContent(row)
    );
  };

  // Image views only honor `resizable` directly (frame/foregroundStyle are
  // dropped), so we size it via a container frame the resizable image fills and
  // tint it through the container's foreground style, which the template image
  // inherits.
  const renderLogo = (height: number, color: Foreground, modifiers: typeof linkModifiers = []) => (
    <HStack
      modifiers={[frame({ width: height * 1.5, height }), foregroundStyle(color), ...modifiers]}
    >
      <Image assetName="T3Mark" modifiers={[resizable()]} />
    </HStack>
  );

  // Agents lead every presentation; a pace appears only once an account is clearly behind.
  const worstPace =
    !environment.isStale &&
    props.worstPace &&
    props.worstPace.expiresAt > Date.now() &&
    (props.worstPace.margin ?? 0) < -5
      ? props.worstPace
      : undefined;
  const renderWorstPace = () => {
    if (!worstPace) return null;
    const plain = monochrome || environment.isLuminanceReduced;
    const ink = plain || !isLightScheme ? "#ffffff" : "#000000";
    const paceTint = plain ? primaryForeground : isLightScheme ? "#985200" : "#ffb340";
    const margin = new Intl.NumberFormat(undefined, {
      style: "percent",
      signDisplay: "exceptZero",
    }).format((worstPace.margin ?? 0) / 100);
    const fill = worstPace.remaining / 100;
    const tick =
      worstPace.target == null ? null : Math.min(0.97, Math.max(0, worstPace.target / 100 - 0.015));
    return (
      <HStack
        spacing={7}
        modifiers={[
          accessibilityElement("ignore"),
          accessibilityLabel(
            [worstPace.label, worstPace.period, margin, worstPace.resetSpoken]
              .filter(Boolean)
              .join(", "),
          ),
        ]}
      >
        <Text
          modifiers={[
            font({ size: 11 }),
            foregroundStyle(secondaryForeground),
            lineLimit(1),
            minimumScaleFactor(0.8),
          ]}
        >
          {`${worstPace.label} · ${worstPace.period}`}
        </Text>
        <Spacer minLength={8} />
        {/* Gradient stops that nearly touch draw hard edges, placing the fill and target tick. */}
        <ZStack modifiers={[frame({ width: 64, height: 9 })]}>
          <Capsule
            modifiers={[
              frame({ height: 3 }),
              foregroundStyle({
                type: "linearGradient",
                colors: [plain ? ink : isLightScheme ? "#985200" : "#ffb340", `${ink}40`],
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
                  endPoint: { x: tick + 0.03, y: 0 },
                }),
              ]}
            />
          )}
        </ZStack>
        <Text
          modifiers={[
            font({ weight: "semibold", size: 11 }),
            monospacedDigit(),
            foregroundStyle(paceTint),
            layoutPriority(1),
          ]}
        >
          {margin}
        </Text>
      </HStack>
    );
  };

  return {
    banner: (
      <VStack
        alignment="leading"
        spacing={6}
        modifiers={[
          padding({ all: 14 }),
          // A clear tint reveals iOS 26's glass material; older hosts keep the standard surface.
          activityBackgroundTint(environment.isLiquidGlassAvailable ? "clear" : null),
          ...(deepLink ? [widgetURL(deepLink)] : []),
        ]}
      >
        <HStack spacing={7} alignment="center">
          {renderLogo(13, primaryForeground)}
          <Text
            modifiers={[
              font({ weight: "semibold", size: 13 }),
              foregroundStyle(allDone ? headerTint : primaryForeground),
              lineLimit(1),
            ]}
          >
            {agentsLabel}
          </Text>
          <Spacer minLength={8} />
          {attentionLabel ? (
            <Text
              modifiers={[
                font({ weight: "semibold", size: 13 }),
                foregroundStyle(headerTint),
                lineLimit(1),
              ]}
            >
              {attentionLabel}
            </Text>
          ) : null}
        </HStack>
        {row0 ? renderCompactRow(row0) : null}
        {row1 ? renderCompactRow(row1) : null}
        {row2 ? renderCompactRow(row2) : null}
        {row3 ? renderCompactRow(row3) : null}
        {/* The Lock Screen clips a card above 160 points, so the pace takes the last row's place. */}
        {row4 && !worstPace ? renderCompactRow(row4) : null}
        {renderWorstPace()}
      </VStack>
    ),
    bannerSmall: (
      <VStack alignment="leading" spacing={5} modifiers={[padding({ all: 10 })]}>
        <HStack spacing={7} alignment="center">
          {renderLogo(14, primaryForeground)}
          <Text
            modifiers={[
              font({ weight: "bold", size: 13 }),
              foregroundStyle(headerTint),
              lineLimit(1),
            ]}
          >
            {attentionLabel || activeLabel}
          </Text>
          <Spacer minLength={6} />
        </HStack>
        {row0 ? (
          <HStack spacing={7} alignment="center">
            <Text
              modifiers={[
                font({ weight: "semibold", size: 12 }),
                foregroundStyle(primaryForeground),
                lineLimit(1),
              ]}
            >
              {row0.threadTitle}
            </Text>
            <Spacer minLength={6} />
            <Text modifiers={[font({ size: 11 }), foregroundStyle(phaseTint(row0.phase))]}>
              {row0.status}
            </Text>
          </HStack>
        ) : null}
      </VStack>
    ),
    compactLeading: renderLogo(14, tint, linkModifiers),
    compactTrailing: (
      <HStack
        spacing={3}
        modifiers={[
          accessibilityElement("ignore"),
          accessibilityLabel(attentionLabel || agentsLabel),
          ...linkModifiers,
        ]}
      >
        {attentionRow || failedRow || allDone || environment.isStale
          ? renderGlyph(phaseSymbol(heroRow?.phase ?? "completed"), 13, tint)
          : null}
        {attentionRow || (!failedRow && !allDone && !environment.isStale) ? (
          <Text
            modifiers={[
              font({ weight: "semibold", size: 13 }),
              monospacedDigit(),
              foregroundStyle(tint),
            ]}
          >
            {String(attentionRow ? attentionRows.length : props.activeCount)}
          </Text>
        ) : null}
      </HStack>
    ),
    minimal: heroRow
      ? renderGlyph(phaseSymbol(heroRow.phase), 13, phaseTint(heroRow.phase), linkModifiers)
      : renderLogo(11, tint, linkModifiers),
    expandedLeading: (
      <HStack spacing={5} alignment="center" modifiers={[padding({ leading: 4, vertical: 4 })]}>
        {renderLogo(15, tint)}
        <Text modifiers={[font({ weight: "bold", size: 13 }), foregroundStyle(tint)]}>
          {allDone || environment.isStale ? activeLabel : `${props.activeCount}`}
        </Text>
      </HStack>
    ),
    expandedCenter: null,
    expandedTrailing: attentionLabel ? (
      <Text
        modifiers={[
          font({ weight: "semibold", size: 13 }),
          foregroundStyle(headerTint),
          lineLimit(1),
          minimumScaleFactor(0.7),
          padding({ trailing: 4, vertical: 4 }),
        ]}
      >
        {attentionLabel}
      </Text>
    ) : null,
    expandedBottom: (
      <VStack
        alignment="leading"
        spacing={5}
        modifiers={
          deepLink
            ? [padding({ vertical: 2, horizontal: 8 }), widgetURL(deepLink)]
            : [padding({ vertical: 2, horizontal: 8 })]
        }
      >
        {row0 ? renderCompactRow(row0) : null}
        {row1 ? renderCompactRow(row1) : null}
        {row2 ? renderCompactRow(row2) : null}
        {renderWorstPace()}
      </VStack>
    ),
  };
}

export default createLiveActivity<AgentActivityProps>("AgentActivity", AgentActivity);
