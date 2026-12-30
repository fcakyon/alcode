import ActivityKit
import Foundation
import SwiftUI

/// Matches the relay APNs `content-state: { name, props }` schema used by T3 Connect.
public struct LiveActivityAttributes: ActivityAttributes {
  public var url: String?

  public struct ContentState: Codable, Hashable, Sendable {
    public var name: String
    public var props: String?

    public init(name: String, props: String?) {
      self.name = name
      self.props = props
    }
  }

  public init(url: String? = nil) {
    self.url = url
  }
}

enum WidgetAppGroup {
  static let suiteName = "group.com.akyonlabs.alcode"

  static var urlScheme: String {
    (Bundle.main.object(forInfoDictionaryKey: "APP_URL_SCHEME") as? String)?
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .nilIfEmpty ?? "t3nitro"
  }

  static func readJSON<T: Decodable>(_ type: T.Type, forKind kind: String) -> T? {
    guard let defaults = UserDefaults(suiteName: suiteName),
      let raw = defaults.string(forKey: "t3.widget.\(kind)"),
      let data = raw.data(using: .utf8)
    else { return nil }
    return try? JSONDecoder().decode(type, from: data)
  }

  static func decodeJSON<T: Decodable>(_ type: T.Type, from raw: String?) -> T? {
    guard let raw, let data = raw.data(using: .utf8) else { return nil }
    return try? JSONDecoder().decode(type, from: data)
  }

  static func deepLinkURL(from path: String?) -> URL? {
    guard let path, path.hasPrefix("/"), !path.hasPrefix("//") else { return nil }
    return URL(string: "\(urlScheme)://\(path.dropFirst())")
  }
}

extension String {
  var nilIfEmpty: String? { isEmpty ? nil : self }
}

// MARK: - Agent Activity Payload

struct AgentActivityRow: Codable, Hashable, Sendable, Identifiable {
  var environmentId: String
  var threadId: String
  var projectTitle: String
  var threadTitle: String
  var modelTitle: String
  var phase: String
  var status: String
  var updatedAt: String
  var deepLink: String

  var id: String { "\(environmentId):\(threadId):\(phase):\(status)" }
}

struct AgentActivityText: Codable, Hashable, Sendable {
  var outOfDate: String?
  var failed: String?
  var done: String?
  var workFailed: String?
  var workCompleted: String?
  var statusOutOfDate: String?
  var noActiveAgents: String?
  var activeAgents: [String: String]?
  var active: [String: String]?
  var needAttention: [String: String]?
  var needYou: [String: String]?
}

struct AgentActivityPayload: Codable, Hashable, Sendable {
  var text: AgentActivityText?
  var title: String?
  var subtitle: String?
  var activeCount: Int?
  var updatedAt: String?
  var activities: [AgentActivityRow]?
}

enum AgentPhaseStyle {
  static func priority(_ phase: String) -> Int {
    switch phase {
    case "waiting_for_approval", "waiting_for_input": return 0
    case "failed": return 1
    case "running", "starting": return 2
    default: return 3
    }
  }

  static func symbol(_ phase: String) -> String {
    switch phase {
    case "waiting_for_approval": return "exclamationmark.shield"
    case "waiting_for_input": return "questionmark.circle"
    case "failed": return "xmark.circle"
    case "completed": return "checkmark.circle"
    case "stale": return "clock"
    default: return "play.circle"
    }
  }

  static func color(
    _ phase: String?,
    colorScheme: ColorScheme,
    monochrome: Bool,
    isLuminanceReduced: Bool = false
  ) -> Color {
    if isLuminanceReduced { return .secondary }
    if monochrome { return .primary }
    let light = colorScheme == .light
    switch phase {
    case "waiting_for_approval", "waiting_for_input":
      return Color(hex: light ? "#985200" : "#ffb340")
    case "failed": return Color(hex: light ? "#c4261d" : "#ff7a70")
    case "completed": return Color(hex: light ? "#1b7534" : "#5fd37a")
    case "stale": return .secondary
    default: return Color(hex: light ? "#0060c0" : "#62b0ff")
    }
  }

  static func staleRows(
    _ rows: [AgentActivityRow],
    outOfDateLabel: String
  ) -> [AgentActivityRow] {
    rows.map { row in
      if row.phase == "completed" || row.phase == "failed" { return row }
      var copy = row
      copy.phase = "stale"
      copy.status = outOfDateLabel
      return copy
    }
  }
}

// MARK: - Subscription Usage Payload

struct WidgetPalette: Codable, Hashable, Sendable {
  var background: String
  var foreground: String
  var secondary: String
  var track: String
  var danger: String
}

struct WidgetTheme: Codable, Hashable, Sendable {
  var mode: String
  var light: WidgetPalette
  var dark: WidgetPalette
}

struct SubscriptionUsageText: Codable, Hashable, Sendable {
  var refresh: String?
  var noSessionLimit: String?
  var noWeeklyLimit: String?
  var percentLeft: String?
  var windowPercentLeft: String?
  var notApplicable: String?
  var noLimits: String?
  var asOf: String?
  var tapToConnect: String?
  var session: String?
  var weekly: String?
  var monthly: String?
}

enum UsagePacePeriod: String, CaseIterable, Sendable {
  case session
  case weekly
  case monthly

  /// The periods with a column of their own.
  static let columns: [UsagePacePeriod] = [.session, .weekly]

  func label(_ text: SubscriptionUsageText?, scope: String? = nil) -> String {
    let name =
      switch self {
      case .session: text?.session ?? "Session"
      case .weekly: text?.weekly ?? "Weekly"
      case .monthly: text?.monthly ?? "Monthly"
      }
    return [name, scope].compactMap { $0 }.joined(separator: " · ")
  }
}

struct UsagePaceWindow: Codable, Hashable, Sendable {
  var remaining: Double
  /// What would remain at an even pace.
  var target: Double?
  /// `remaining` minus `target`: negative is behind.
  var margin: Double?
  var over: Bool
  /// Time until the limit resets, already formatted, or empty.
  var reset: String
  var resetSpoken: String?

  var signedMargin: String? {
    margin.map {
      Int($0.rounded()).formatted(.percent.sign(strategy: .always(includingZero: false)))
    }
  }

  /// Lower comes first, as `urgency` in packages/client-runtime/src/usagePaces.ts.
  var urgency: Double { margin ?? (remaining <= 0 ? -100 : 101) }

  func percentLeft(_ text: SubscriptionUsageText?) -> String {
    (text?.percentLeft ?? "{remaining}% left")
      .replacingOccurrences(of: "{remaining}", with: "\(Int(remaining.rounded()))")
  }
}

struct UsagePace: Codable, Hashable, Sendable {
  var checkedAt: Double?
  var driver: String
  var label: String
  var session: UsagePaceWindow?
  var weekly: UsagePaceWindow?
  /// Set only for an account that reports no session or weekly limit.
  var monthly: UsagePaceWindow?
  /// Names the monthly limit when the account has several.
  var scope: String?
  /// Epoch milliseconds.
  var expiresAt: Double

  var title: String { [label, scope].compactMap { $0 }.joined(separator: " · ") }

  var worstReading: UsagePaceReading? {
    UsagePacePeriod.allCases.compactMap { period in
      window(period).map { UsagePaceReading(pace: self, period: period, window: $0) }
    }.min { $0.window.urgency < $1.window.urgency }
  }

  func window(_ period: UsagePacePeriod) -> UsagePaceWindow? {
    switch period {
    case .session: session
    case .weekly: weekly
    case .monthly: monthly
    }
  }
}

/// One limit window of one account.
struct UsagePaceReading: Hashable, Sendable {
  var pace: UsagePace
  var period: UsagePacePeriod
  var window: UsagePaceWindow
}

struct SubscriptionUsagePayload: Codable, Hashable, Sendable {
  var theme: WidgetTheme?
  var url: String?
  var text: SubscriptionUsageText?
  var checkedAt: Double
  /// Worst first. Absent until the app has published once with this widget version.
  var paces: [UsagePace]?

  func freshPaces(at date: Date) -> [UsagePace] {
    (paces ?? []).filter { $0.expiresAt > date.timeIntervalSince1970 * 1000 }
  }

  func asOfText(for rows: [UsagePace]) -> String? {
    let checkedAt = rows.compactMap(\.checkedAt).min() ?? self.checkedAt
    guard checkedAt > 0 else { return nil }
    let time = Date(timeIntervalSince1970: checkedAt / 1000)
      .formatted(date: .omitted, time: .shortened)
    return (text?.asOf ?? "As of {time}").replacingOccurrences(of: "{time}", with: time)
  }
}

// MARK: - Color Hex Helper

extension Color {
  init(hex: String) {
    let cleaned = hex.trimmingCharacters(in: CharacterSet.alphanumerics.inverted)
    var int: UInt64 = 0
    Scanner(string: cleaned).scanHexInt64(&int)
    let r, g, b, a: UInt64
    switch cleaned.count {
    case 6:
      (r, g, b, a) = ((int >> 16) & 0xFF, (int >> 8) & 0xFF, int & 0xFF, 255)
    case 8:
      (r, g, b, a) = ((int >> 24) & 0xFF, (int >> 16) & 0xFF, (int >> 8) & 0xFF, int & 0xFF)
    default:
      (r, g, b, a) = (128, 128, 128, 255)
    }
    self.init(
      .sRGB,
      red: Double(r) / 255.0,
      green: Double(g) / 255.0,
      blue: Double(b) / 255.0,
      opacity: Double(a) / 255.0
    )
  }
}

struct T3MarkLogo: View {
  let height: CGFloat
  let color: Color

  var body: some View {
    Image("T3Mark")
      .renderingMode(.template)
      .resizable()
      .aspectRatio(contentMode: .fit)
      .frame(width: height * 1.5, height: height)
      .foregroundStyle(color)
  }
}
