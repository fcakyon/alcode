import AppIntents
import SwiftUI
import WidgetKit

enum UsagePeriodOption: String, AppEnum {
  case auto
  case session
  case weekly

  static var typeDisplayRepresentation: TypeDisplayRepresentation {
    TypeDisplayRepresentation(name: "Usage Period")
  }

  static var caseDisplayRepresentations: [UsagePeriodOption: DisplayRepresentation] {
    [
      .auto: DisplayRepresentation(title: "Auto"),
      .session: DisplayRepresentation(title: "Session"),
      .weekly: DisplayRepresentation(title: "Weekly"),
    ]
  }
}

struct SubscriptionUsageConfigurationIntent: WidgetConfigurationIntent {
  static let title: LocalizedStringResource = "Subscription Usage"
  static let description = IntentDescription("Choose which usage windows to show per provider.")

  @Parameter(title: "Codex Period", default: .auto)
  var codexPeriod: UsagePeriodOption

  @Parameter(title: "Claude Period", default: .auto)
  var claudePeriod: UsagePeriodOption
}

extension SubscriptionUsageConfigurationIntent {
  func periods(for pace: UsagePace) -> [UsagePacePeriod] {
    let option: UsagePeriodOption
    switch pace.driver {
    case "codex": option = codexPeriod
    case "claudeAgent": option = claudePeriod
    default: option = .auto
    }
    return UsagePacePeriod(rawValue: option.rawValue).map { [$0] } ?? UsagePacePeriod.allCases
  }
}

struct SubscriptionUsageEntry: TimelineEntry {
  let date: Date
  let configuration: SubscriptionUsageConfigurationIntent
  let payload: SubscriptionUsagePayload?
}

struct SubscriptionUsageTimelineProvider: AppIntentTimelineProvider {
  func placeholder(in context: Context) -> SubscriptionUsageEntry {
    SubscriptionUsageEntry(
      date: Date(),
      configuration: SubscriptionUsageConfigurationIntent(),
      payload: .sample
    )
  }

  func snapshot(
    for configuration: SubscriptionUsageConfigurationIntent,
    in context: Context
  ) async -> SubscriptionUsageEntry {
    SubscriptionUsageEntry(
      date: Date(),
      configuration: configuration,
      payload: storedPayload() ?? (context.isPreview ? .sample : nil)
    )
  }

  func timeline(
    for configuration: SubscriptionUsageConfigurationIntent,
    in context: Context
  ) async -> Timeline<SubscriptionUsageEntry> {
    let now = Date()
    let payload = storedPayload()
    let deadlines = Set(payload?.freshPaces(at: now).map(\.expiresAt) ?? []).sorted()
    // Each deadline drops the accounts that expire then.
    let dates = [now] + deadlines.map { Date(timeIntervalSince1970: $0 / 1000) }
    return Timeline(
      entries: dates.map {
        SubscriptionUsageEntry(date: $0, configuration: configuration, payload: payload)
      },
      policy: .never
    )
  }

  private func storedPayload() -> SubscriptionUsagePayload? {
    WidgetAppGroup.readJSON(SubscriptionUsagePayload.self, forKind: "SubscriptionUsage")
  }
}

extension SubscriptionUsagePayload {
  /// Shown in the widget gallery before the app has published any limits.
  fileprivate static var sample: SubscriptionUsagePayload {
    let now = Date()
    let expiresAt = now.addingTimeInterval(3600).timeIntervalSince1970 * 1000
    func window(_ remaining: Double, _ target: Double, _ reset: String, over: Bool = false)
      -> UsagePaceWindow
    {
      UsagePaceWindow(
        remaining: remaining, target: target, margin: remaining - target, over: over, reset: reset)
    }
    return SubscriptionUsagePayload(
      checkedAt: now.timeIntervalSince1970 * 1000,
      paces: [
        UsagePace(
          driver: "claudeAgent", label: "Claude", session: window(80, 78, "3h 54m"),
          weekly: window(72, 80, "5d 14h", over: true), expiresAt: expiresAt),
        UsagePace(
          driver: "codex", label: "Codex", session: window(68, 56, "2h 48m"),
          weekly: window(48, 51, "3d 13h", over: true),
          expiresAt: expiresAt),
      ]
    )
  }
}

struct SubscriptionUsageWidget: Widget {
  static let kind = "SubscriptionUsage"

  var body: some WidgetConfiguration {
    AppIntentConfiguration(
      kind: Self.kind,
      intent: SubscriptionUsageConfigurationIntent.self,
      provider: SubscriptionUsageTimelineProvider()
    ) { entry in
      SubscriptionUsageWidgetView(entry: entry)
    }
    .configurationDisplayName("Subscription Usage")
    .description("See which subscription limits are ahead of or behind an even pace.")
    .supportedFamilies([
      .systemSmall,
      .systemMedium,
      .systemLarge,
      .systemExtraLarge,
      .accessoryRectangular,
    ])
  }
}

private struct SubscriptionUsageWidgetView: View {
  @Environment(\.widgetFamily) private var family
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.widgetRenderingMode) private var renderingMode
  @Environment(\.isLuminanceReduced) private var isLuminanceReduced
  @Environment(\.showsWidgetContainerBackground) private var showsContainerBackground
  let entry: SubscriptionUsageEntry

  var body: some View {
    let theme = entry.payload?.theme
    let appearance: ColorScheme = {
      if theme?.mode == "light" { return .light }
      if theme?.mode == "dark" { return .dark }
      return colorScheme
    }()
    let monochrome = renderingMode != .fullColor || isLuminanceReduced
    let palette: WidgetPalette? =
      family != .accessoryRectangular && !monochrome && showsContainerBackground
      ? (appearance == .dark ? theme?.dark : theme?.light)
      : nil
    let content = SubscriptionUsageContent(
      family: family,
      entry: entry,
      colors: UsagePaceColors(appearance: appearance, monochrome: monochrome, palette: palette)
    )
    .widgetURL(
      entry.payload?.url.flatMap(URL.init(string:))
        ?? URL(string: "\(WidgetAppGroup.urlScheme)://settings/usage?tab=limits")
    )

    if let palette {
      content
        .environment(\.colorScheme, appearance)
        .containerBackground(Color(hex: palette.background), for: .widget)
    } else {
      content
        .containerBackground(.clear, for: .widget)
    }
  }
}

private struct SubscriptionUsageContent: View {
  let family: WidgetFamily
  let entry: SubscriptionUsageEntry
  let colors: UsagePaceColors

  private var text: SubscriptionUsageText? { entry.payload?.text }

  var body: some View {
    // The system can draw an entry after its date, past the next deadline.
    let now = max(entry.date, Date())
    let fresh = entry.payload?.freshPaces(at: now) ?? []
    let paces = fresh.map { account in
      var row = account
      let periods = entry.configuration.periods(for: account)
      if !periods.contains(.session) { row.session = nil }
      if !periods.contains(.weekly) { row.weekly = nil }
      return row
    }.compactMap(\.worstReading).sorted { $0.window.urgency < $1.window.urgency }.map(\.pace)
    if let worst = paces.first {
      switch family {
      case .accessoryRectangular:
        if let reading = worst.worstReading {
          SubscriptionUsageAccessory(reading: reading, text: text, colors: colors)
        }
      case .systemSmall:
        SubscriptionUsageAccount(
          pace: worst, asOf: entry.payload?.asOfText(for: [worst]), text: text, colors: colors)
      default:
        SubscriptionUsageTable(
          paces: paces, family: family, asOf: entry.payload?.asOfText(for: paces), text: text, colors: colors)
      }
    } else if let first = fresh.first {
      message(entry.configuration.periods(for: first) == [.session]
        ? text?.noSessionLimit ?? "No session limit reported"
        : text?.noWeeklyLimit ?? "No weekly limit reported")
    } else if entry.payload == nil {
      message(text?.tapToConnect ?? "Tap to connect in T3")
    } else if entry.payload?.paces?.isEmpty == true {
      message(text?.noLimits ?? "No subscription limits available.")
    } else {
      message(text?.refresh ?? "Open T3 to refresh")
    }
  }

  private func message(_ message: String) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      if family != .accessoryRectangular {
        AlCodeMark(height: 18, monochrome: colors.monochrome)
        Spacer(minLength: 0)
      }
      Text(message)
        .font(.footnote)
        .foregroundStyle(colors.secondary)
        .lineLimit(3)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
  }
}

/// Lock Screen: one account and the period chosen for its provider.
private struct SubscriptionUsageAccessory: View {
  let reading: UsagePaceReading
  let text: SubscriptionUsageText?
  let colors: UsagePaceColors

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      HStack(spacing: 5) {
        ProviderLogo(driver: reading.pace.driver, size: 13, colors: colors)
        Text(reading.pace.title)
          .fontWeight(.semibold)
          .lineLimit(1)
          .minimumScaleFactor(0.7)
          .privacySensitive()
        Spacer(minLength: 0)
        UsagePaceValue(window: reading.window, period: reading.period, text: text, colors: colors)
          .layoutPriority(1)
      }
      .font(.caption)
      UsagePaceMeter(window: reading.window, colors: colors)
      HStack(spacing: 4) {
        // A monthly limit without a pace already shows what is left above.
        Text(
          (reading.period == .monthly && reading.window.margin == nil
            ? "{window}" : text?.windowPercentLeft ?? "{window} · {remaining}% left")
            .replacingOccurrences(of: "{window}", with: reading.period.label(text))
            .replacingOccurrences(
              of: "{remaining}", with: "\(Int(reading.window.remaining.rounded()))")
        )
        .font(.caption2)
        .foregroundStyle(colors.secondary)
        .lineLimit(1)
        .minimumScaleFactor(0.8)
        .accessibilityHidden(true)
        Spacer(minLength: 0)
        UsagePaceReset(window: reading.window, colors: colors)
          .layoutPriority(1)
      }
    }
    .accessibilityElement(children: .combine)
  }
}

/// Small: the account furthest behind, with both periods.
private struct SubscriptionUsageAccount: View {
  let pace: UsagePace
  let asOf: String?
  let text: SubscriptionUsageText?
  let colors: UsagePaceColors

  /// Fixed, so both meters end at the same point.
  @ScaledMetric(relativeTo: .caption2) private var resetWidth: CGFloat = 54

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 6) {
        ProviderLogo(driver: pace.driver, size: 15, colors: colors)
        Text(pace.title)
          .font(.footnote.weight(.semibold))
          .foregroundStyle(colors.primary)
          .lineLimit(1)
          .minimumScaleFactor(0.8)
      }
      Spacer(minLength: 4)
      ForEach(pace.monthly == nil ? UsagePacePeriod.columns : [.monthly], id: \.self) { period in
        VStack(alignment: .leading, spacing: 1) {
          HStack(alignment: .firstTextBaseline, spacing: 4) {
            Text(period.label(text))
              .font(.caption)
              .foregroundStyle(colors.secondary)
              .lineLimit(1)
              .accessibilityHidden(true)
            Spacer(minLength: 2)
            UsagePaceValue(window: pace.window(period), period: period, text: text, colors: colors)
              .font(.subheadline)
              .layoutPriority(1)
          }
          if let window = pace.window(period) {
            HStack(spacing: 6) {
              UsagePaceMeter(window: window, colors: colors)
              if UsagePacePeriod.allCases.contains(where: { pace.window($0)?.reset.nilIfEmpty != nil }) {
                UsagePaceReset(window: window, colors: colors)
                  .frame(width: resetWidth, alignment: .trailing)
              }
            }
          }
        }
        Spacer(minLength: 4)
      }
      if let asOf {
        Text(asOf)
          .font(.caption2)
          .foregroundStyle(colors.secondary)
          .lineLimit(1)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
  }
}

/// Medium and larger: one row per account, worst first, as many as fit whole.
private struct SubscriptionUsageTable: View {
  let paces: [UsagePace]
  let family: WidgetFamily
  let asOf: String?
  let text: SubscriptionUsageText?
  let colors: UsagePaceColors

  @ScaledMetric(relativeTo: .footnote) private var valueHeight: CGFloat = 27
  @ScaledMetric(relativeTo: .caption2) private var resetHeight: CGFloat = 14
  @ScaledMetric(relativeTo: .caption2) private var inlineResetSize: CGFloat = 10

  private static let columnSpacing: CGFloat = 28

  /// Three medium rows leave no height for a reset line, so there it sits beside the margin.
  private var inlineReset: Bool { family == .systemMedium }
  private var periodWidth: CGFloat { inlineReset ? 88 : 68 }
  private var cellSpacing: CGFloat { inlineReset ? 8 : 14 }
  private var rowHeight: CGFloat { valueHeight + (inlineReset ? 0 : resetHeight) }
  private var rowSpacing: CGFloat { inlineReset ? 2 : 5 }
  private var limit: Int {
    switch family {
    case .systemMedium: 3
    case .systemLarge: 6
    default: .max
    }
  }

  var body: some View {
    let columnCount = family == .systemExtraLarge && paces.count > 1 ? 2 : 1
    VStack(alignment: .leading, spacing: rowSpacing) {
      HStack(spacing: Self.columnSpacing) {
        ForEach(0..<columnCount, id: \.self) { header(first: $0 == 0) }
      }
      GeometryReader { proxy in
        let fitting = max(1, Int((proxy.size.height + rowSpacing) / (rowHeight + rowSpacing)))
        let shown = Array(paces.prefix(min(limit, fitting * columnCount)))
        let perColumn = (shown.count + columnCount - 1) / columnCount
        HStack(alignment: .top, spacing: Self.columnSpacing) {
          ForEach(0..<columnCount, id: \.self) { column in
            VStack(spacing: rowSpacing) {
              ForEach(
                Array(shown.dropFirst(column * perColumn).prefix(perColumn).enumerated()),
                id: \.offset
              ) { _, pace in
                row(pace)
              }
            }
            .frame(maxWidth: .infinity, alignment: .top)
          }
        }
      }
    }
  }

  private func header(first: Bool) -> some View {
    HStack(spacing: cellSpacing) {
      HStack(spacing: 6) {
        if first {
          AlCodeMark(height: 14, monochrome: colors.monochrome)
          if let asOf { Text(asOf).minimumScaleFactor(0.8) }
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      ForEach(UsagePacePeriod.columns, id: \.self) { period in
        Text(paces.prefix(limit).allSatisfy { $0.monthly != nil } ? "" : period.label(text))
          .fontWeight(.semibold)
          .minimumScaleFactor(0.8)
          .frame(width: periodWidth, alignment: .leading)
          .accessibilityHidden(true)
      }
    }
    .font(.caption2)
    .foregroundStyle(colors.secondary)
    .lineLimit(1)
  }

  private func row(_ pace: UsagePace) -> some View {
    HStack(spacing: cellSpacing) {
      HStack(spacing: 7) {
        ProviderLogo(driver: pace.driver, size: 15, colors: colors)
        Text(pace.label)
          .font(.footnote)
          .foregroundStyle(colors.primary)
          .lineLimit(1)
          .minimumScaleFactor(0.8)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      if let monthly = pace.monthly {
        // A monthly limit has no column of its own, so it spans both and names itself.
        cell(monthly, period: .monthly, scope: pace.scope)
          .frame(width: periodWidth * 2 + cellSpacing, alignment: .leading)
      } else {
        ForEach(UsagePacePeriod.columns, id: \.self) { period in
          cell(pace.window(period), period: period)
            .frame(width: periodWidth, alignment: .leading)
        }
      }
    }
    .frame(height: rowHeight)
    .accessibilityElement(children: .combine)
  }

  private func cell(_ window: UsagePaceWindow?, period: UsagePacePeriod, scope: String? = nil)
    -> some View
  {
    VStack(alignment: .leading, spacing: 1) {
      HStack(alignment: .firstTextBaseline, spacing: 0) {
        if period == .monthly {
          Text(period.label(text, scope: scope))
            .font(.caption)
            .foregroundStyle(colors.secondary)
            .lineLimit(1)
            .minimumScaleFactor(0.8)
            .padding(.trailing, 6)
            .accessibilityHidden(true)
        }
        UsagePaceValue(window: window, period: period, scope: scope, text: text, colors: colors)
          .font(.footnote)
          .layoutPriority(1)
        if inlineReset {
          Spacer(minLength: 3)
          UsagePaceReset(window: window, colors: colors, font: .system(size: inlineResetSize))
        }
      }
      if let window {
        UsagePaceMeter(window: window, colors: colors)
        if !inlineReset {
          UsagePaceReset(window: window, colors: colors)
        }
      }
    }
  }
}
