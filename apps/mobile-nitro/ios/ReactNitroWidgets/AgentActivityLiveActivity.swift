import ActivityKit
import SwiftUI
import WidgetKit

struct AgentActivityLiveActivity: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: LiveActivityAttributes.self) { context in
      AgentActivityBannerContainer(context: context)
    } dynamicIsland: { context in
      let model = AgentActivityLiveModel(context: context)
      return DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          AlCodeMark(height: 20)
            .padding(.leading, 4)
        }
        DynamicIslandExpandedRegion(.trailing) {
          Text(model.summary)
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(model.tint(for: .dark, monochrome: false))
            .lineLimit(1)
            .minimumScaleFactor(0.7)
            .frame(height: 20)
            .padding(.trailing, 4)
        }
        DynamicIslandExpandedRegion(.bottom) {
          VStack(alignment: .leading, spacing: 7) {
            AgentActivityThreads(
              rows: Array(model.ordered.prefix(model.worstPace == nil ? 3 : 2)),
              detailed: model.ordered.count == 1,
              colorScheme: .dark,
              monochrome: false,
              isLuminanceReduced: false
            )
            if let pace = model.worstPace {
              AgentActivityPaceLine(
                reading: pace,
                usage: model.usage,
                colors: UsagePaceColors(appearance: .dark, monochrome: false)
              )
            }
          }
          .padding(.top, 4)
          .padding(.horizontal, 4)
          .widgetURL(model.deepLinkURL)
        }
      } compactLeading: {
        AlCodeMark(height: 18)
          .widgetURL(model.deepLinkURL)
      } compactTrailing: {
        HStack(spacing: 3) {
          Image(systemName: AgentPhaseStyle.symbol(model.heroPhase))
          if let count = model.compactCount {
            Text(count, format: .number).monospacedDigit()
          }
        }
        .font(.system(size: 13, weight: .semibold))
        .foregroundStyle(model.tint(for: .dark, monochrome: false))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(model.summary)
        .widgetURL(model.deepLinkURL)
      } minimal: {
        Image(systemName: AgentPhaseStyle.symbol(model.heroPhase))
          .font(.system(size: 14, weight: .semibold))
          .foregroundStyle(model.tint(for: .dark, monochrome: false))
          .accessibilityLabel(model.summary)
          .widgetURL(model.deepLinkURL)
      }
      .widgetURL(model.deepLinkURL)
    }
    .supplementalFamiliesIfAvailable()
  }
}

private extension WidgetConfiguration {
  func supplementalFamiliesIfAvailable() -> some WidgetConfiguration {
    if #available(iOS 18.0, iOSApplicationExtension 18.0, *) {
      return self.supplementalActivityFamilies([.small, .medium])
    } else {
      return self
    }
  }
}

private struct AgentActivityLiveModel {
  let payload: AgentActivityPayload
  let usage: SubscriptionUsagePayload?
  /// Set only when an account is more than 5 points behind an even pace.
  let worstPace: UsagePaceReading?
  let ordered: [AgentActivityRow]
  let attentionRows: [AgentActivityRow]
  let attentionRow: AgentActivityRow?
  let failedRow: AgentActivityRow?
  let heroRow: AgentActivityRow?
  let activeCount: Int
  let allDone: Bool
  let isStale: Bool
  let deepLinkURL: URL?

  init(context: ActivityViewContext<LiveActivityAttributes>) {
    let decoded = WidgetAppGroup.decodeJSON(AgentActivityPayload.self, from: context.state.props)
      ?? AgentActivityPayload()
    self.payload = decoded
    self.isStale = context.isStale

    // The app's own snapshot, not the push: it can be older than this update, so expired paces
    // are left out and the pace line names the time it was checked.
    self.usage = WidgetAppGroup.readJSON(SubscriptionUsagePayload.self, forKind: "SubscriptionUsage")
    let worst = context.isStale ? nil : usage?.freshPaces(at: Date()).first?.worstReading
    self.worstPace = worst.flatMap { ($0.window.margin ?? 0) < -5 ? $0 : nil }

    let rawActivities = decoded.activities ?? []
    let activities = context.isStale
      ? AgentPhaseStyle.staleRows(rawActivities, outOfDateLabel: decoded.text?.outOfDate ?? "Out of date")
      : rawActivities
    self.ordered = activities.sorted {
      AgentPhaseStyle.priority($0.phase) < AgentPhaseStyle.priority($1.phase)
    }
    self.attentionRows = activities.filter {
      $0.phase == "waiting_for_approval" || $0.phase == "waiting_for_input"
    }
    self.attentionRow = attentionRows.first
    self.failedRow = activities.first { $0.phase == "failed" }
    self.heroRow = attentionRow ?? failedRow ?? ordered.first
    self.activeCount = decoded.activeCount ?? 0
    self.allDone = activeCount == 0

    let linkRow = attentionRow ?? ordered.first
    self.deepLinkURL = WidgetAppGroup.deepLinkURL(from: linkRow?.deepLink)
      ?? context.attributes.url.flatMap(URL.init(string:))
  }

  var text: AgentActivityText? { payload.text }

  var doneLabel: String {
    failedRow != nil ? (text?.failed ?? "Failed") : (text?.done ?? "Done")
  }

  var outcomeLabel: String {
    failedRow != nil
      ? (text?.workFailed ?? "Agent work failed")
      : (text?.workCompleted ?? "Agent work completed")
  }

  var agentsLabel: String {
    if allDone { return outcomeLabel }
    if isStale { return text?.statusOutOfDate ?? "Agent status out of date" }
    return text?.activeAgents?[String(activeCount)]
      ?? "\(activeCount) active \(activeCount == 1 ? "agent" : "agents")"
  }

  var attentionSuffix: String {
    guard !attentionRows.isEmpty else { return "" }
    return text?.needAttention?[String(attentionRows.count)]
      ?? "\(attentionRows.count) need\(attentionRows.count == 1 ? "s" : "") attention"
  }

  var activeLabel: String {
    if allDone { return doneLabel }
    if isStale { return text?.outOfDate ?? "Out of date" }
    return text?.active?[String(activeCount)] ?? "\(activeCount) active"
  }

  var heroPhase: String { heroRow?.phase ?? "completed" }

  var compactCount: Int? {
    if !attentionRows.isEmpty { return attentionRows.count }
    return failedRow != nil || allDone || isStale ? nil : activeCount
  }

  var summary: String {
    if !attentionSuffix.isEmpty { return attentionSuffix }
    return failedRow != nil ? (text?.failed ?? "Failed") : activeLabel
  }

  func tint(for colorScheme: ColorScheme, monochrome: Bool, isLuminanceReduced: Bool = false) -> Color {
    AgentPhaseStyle.color(
      heroPhase,
      colorScheme: colorScheme,
      monochrome: monochrome,
      isLuminanceReduced: isLuminanceReduced
    )
  }
}

private struct AgentActivityBannerContainer: View {
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.widgetRenderingMode) private var renderingMode
  @Environment(\.isLuminanceReduced) private var isLuminanceReduced
  let context: ActivityViewContext<LiveActivityAttributes>

  var body: some View {
    let model = AgentActivityLiveModel(context: context)
    let monochrome = renderingMode == .accented || renderingMode == .vibrant
    if #available(iOS 18.0, iOSApplicationExtension 18.0, *) {
      AgentActivityAdaptiveBanner(
        model: model,
        colorScheme: colorScheme,
        monochrome: monochrome,
        isLuminanceReduced: isLuminanceReduced
      )
    } else {
      AgentActivityMediumBanner(
        model: model,
        colorScheme: colorScheme,
        monochrome: monochrome,
        isLuminanceReduced: isLuminanceReduced
      )
    }
  }
}

@available(iOS 18.0, iOSApplicationExtension 18.0, *)
private struct AgentActivityAdaptiveBanner: View {
  @Environment(\.activityFamily) private var activityFamily
  let model: AgentActivityLiveModel
  let colorScheme: ColorScheme
  let monochrome: Bool
  let isLuminanceReduced: Bool

  var body: some View {
    if activityFamily == .small {
      AgentActivitySmallBanner(
        model: model,
        colorScheme: colorScheme,
        monochrome: monochrome,
        isLuminanceReduced: isLuminanceReduced
      )
    } else {
      AgentActivityMediumBanner(
        model: model,
        colorScheme: colorScheme,
        monochrome: monochrome,
        isLuminanceReduced: isLuminanceReduced
      )
    }
  }
}

private struct AgentActivityMediumBanner: View {
  let model: AgentActivityLiveModel
  let colorScheme: ColorScheme
  let monochrome: Bool
  let isLuminanceReduced: Bool

  private var backgroundTint: Color? {
    if #available(iOS 26.0, iOSApplicationExtension 26.0, *) {
      return .clear
    }
    return nil
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 9) {
      AgentActivityThreads(
        rows: Array(model.ordered.prefix(model.worstPace == nil ? 4 : 3)),
        detailed: model.ordered.count <= 2,
        colorScheme: colorScheme,
        monochrome: monochrome,
        isLuminanceReduced: isLuminanceReduced
      )
      if let pace = model.worstPace {
        AgentActivityPaceLine(
          reading: pace,
          usage: model.usage,
          colors: UsagePaceColors(
            appearance: colorScheme, monochrome: monochrome || isLuminanceReduced)
        )
      }
      HStack(spacing: 7) {
        AlCodeMark(height: 16, monochrome: monochrome)
        Text(model.agentsLabel)
          .foregroundStyle(.secondary)
        if !model.attentionSuffix.isEmpty {
          Text(model.attentionSuffix)
            .fontWeight(.semibold)
            .foregroundStyle(
              model.tint(
                for: colorScheme, monochrome: monochrome, isLuminanceReduced: isLuminanceReduced)
            )
            .layoutPriority(1)
        }
      }
      .font(.system(size: 12))
      .lineLimit(1)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(14)
    .activityBackgroundTint(backgroundTint)
    .widgetURL(model.deepLinkURL)
  }
}

private struct AgentActivitySmallBanner: View {
  let model: AgentActivityLiveModel
  let colorScheme: ColorScheme
  let monochrome: Bool
  let isLuminanceReduced: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 5) {
      if let row = model.ordered.first {
        Text(row.threadTitle)
          .font(.system(size: 13, weight: .semibold))
          .foregroundStyle(.primary)
          .lineLimit(1)
      }
      HStack(spacing: 6) {
        AlCodeMark(height: 14, monochrome: monochrome)
        Text(model.summary)
          .font(.system(size: 12, weight: .semibold))
          .foregroundStyle(
            model.tint(
              for: colorScheme, monochrome: monochrome, isLuminanceReduced: isLuminanceReduced)
          )
          .lineLimit(1)
        Spacer(minLength: 0)
      }
    }
    .padding(10)
    .widgetURL(model.deepLinkURL)
  }
}

/// The account furthest behind an even pace, with the time its limits were read.
private struct AgentActivityPaceLine: View {
  let reading: UsagePaceReading
  let usage: SubscriptionUsagePayload?
  let colors: UsagePaceColors

  var body: some View {
    // The meter repeats the margin, so it gives way before the account or the time is cut.
    ViewThatFits(in: .horizontal) {
      line(showsMeter: true)
      line(showsMeter: false)
    }
    .font(.system(size: 12))
    .lineLimit(1)
    .accessibilityElement(children: .combine)
  }

  private func line(showsMeter: Bool) -> some View {
    HStack(spacing: 7) {
      ProviderLogo(driver: reading.pace.driver, size: 14, colors: colors)
      Text(reading.pace.label)
        .foregroundStyle(.primary)
        .privacySensitive()
        .layoutPriority(1)
      if let asOf = usage?.asOfText(for: [reading.pace]) {
        Text(asOf)
          .foregroundStyle(.secondary)
      }
      Spacer(minLength: 4)
      Text(reading.period.label(usage?.text))
        .foregroundStyle(.secondary)
        .layoutPriority(1)
        .accessibilityHidden(true)
      UsagePaceValue(
        window: reading.window, period: reading.period, text: usage?.text, colors: colors
      )
      .layoutPriority(2)
      if showsMeter {
        UsagePaceMeter(window: reading.window, colors: colors)
          .frame(width: 44)
      }
    }
  }
}

/// widgetURL covers the whole card, so each row links to its own thread.
struct AgentActivityRowLink<Content: View>: View {
  let row: AgentActivityRow
  @ViewBuilder let content: Content

  var body: some View {
    if let url = WidgetAppGroup.deepLinkURL(from: row.deepLink) {
      Link(destination: url) { content }
        .buttonStyle(.plain)
    } else {
      content
    }
  }
}

/// Thread titles first, each with its phase, linking to its own thread.
struct AgentActivityThreads: View {
  let rows: [AgentActivityRow]
  /// Gives the project a line of its own, when there are few rows to show.
  let detailed: Bool
  let colorScheme: ColorScheme
  let monochrome: Bool
  let isLuminanceReduced: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 7) {
      ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
        AgentActivityRowLink(row: row) { content(row) }
      }
    }
  }

  private func content(_ row: AgentActivityRow) -> some View {
    let tint = AgentPhaseStyle.color(
      row.phase,
      colorScheme: colorScheme,
      monochrome: monochrome,
      isLuminanceReduced: isLuminanceReduced
    )
    let text = detailed
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 1))
      : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 7))
    return HStack(spacing: 8) {
      Image(systemName: AgentPhaseStyle.symbol(row.phase))
        .font(.system(size: 14, weight: .medium))
        .foregroundStyle(tint)
        .frame(width: 16)
        .widgetAccentable()
        .accessibilityHidden(true)
      text {
        Text(row.threadTitle)
          .font(.system(size: detailed ? 15 : 13, weight: .semibold))
          .foregroundStyle(.primary)
          .layoutPriority(1)
        Text(row.projectTitle)
          .font(.system(size: detailed ? 12 : 11))
          .foregroundStyle(.secondary)
      }
      Spacer(minLength: 4)
      Text(row.status)
        .font(.system(size: 11, weight: .semibold))
        .foregroundStyle(tint)
        .layoutPriority(1)
    }
    .lineLimit(1)
  }
}
