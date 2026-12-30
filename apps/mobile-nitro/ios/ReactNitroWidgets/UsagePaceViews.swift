import SwiftUI
import WidgetKit

struct UsagePaceColors {
  let primary: Color
  let secondary: Color
  let track: Color
  let onPace: Color
  let behind: Color
  let monochrome: Bool

  init(appearance: ColorScheme, monochrome: Bool, palette: WidgetPalette? = nil) {
    let light = appearance == .light
    primary = palette.map { Color(hex: $0.foreground) } ?? .primary
    secondary = palette.map { Color(hex: $0.secondary) } ?? .secondary
    track = palette.map { Color(hex: $0.track) } ?? Color.secondary.opacity(0.3)
    onPace = monochrome ? .primary : Color(hex: light ? "#1b7534" : "#5fd37a")
    behind = monochrome ? .primary : Color(hex: light ? "#985200" : "#ffb340")
    self.monochrome = monochrome
  }

  func tint(_ window: UsagePaceWindow?) -> Color {
    guard let window else { return secondary }
    guard window.margin != nil else { return window.remaining <= 0 ? behind : secondary }
    return window.over ? behind : onPace
  }
}

struct ProviderLogo: View {
  let driver: String
  let size: CGFloat
  let colors: UsagePaceColors

  var body: some View {
    image
      .resizable()
      .scaledToFit()
      .frame(width: size, height: size)
      .foregroundStyle(
        driver == "claudeAgent" && !colors.monochrome ? Color(hex: "#d97757") : colors.primary
      )
      .accessibilityHidden(true)
  }

  private var image: Image {
    switch driver {
    case "codex": Image("UsageCodex").renderingMode(.template)
    case "claudeAgent": Image("UsageClaude").renderingMode(.template)
    case "opencode": Image("UsageOpenCode").renderingMode(.template)
    case "grok": Image("UsageGrok").renderingMode(.template)
    case "cursor": Image("UsageCursor").renderingMode(.template)
    case "githubCopilot": Image("UsageCopilot").renderingMode(.template)
    case "muse": Image("UsageMuse").renderingMode(colors.monochrome ? .template : .original)
    case "antigravity":
      Image("UsageAntigravity").renderingMode(colors.monochrome ? .template : .original)
    default: Image(systemName: "terminal")
    }
  }
}

/// The signed margin against an even pace. VoiceOver also hears the period, what remains and the
/// time until the reset.
struct UsagePaceValue: View {
  let window: UsagePaceWindow?
  let period: UsagePacePeriod
  var scope: String?
  let text: SubscriptionUsageText?
  let colors: UsagePaceColors

  var body: some View {
    Text(window?.signedMargin ?? unpaced ?? "–")
      .fontWeight(.semibold)
      .monospacedDigit()
      .lineLimit(1)
      .foregroundStyle(colors.tint(window))
      .widgetAccentable()
      .accessibilityLabel(spoken)
  }

  /// A monthly limit often has no reset time, and so no pace. It shows what is left instead.
  private var unpaced: String? { period == .monthly ? window?.percentLeft(text) : nil }

  private var spoken: String {
    guard let window else {
      return "\(period.label(text, scope: scope)), \(text?.notApplicable ?? "N/A")"
    }
    return [period.label(text, scope: scope), window.signedMargin, window.percentLeft(text), window.resetSpoken?.nilIfEmpty]
      .compactMap { $0 }
      .joined(separator: ", ")
  }
}

/// The time until the limit resets. `UsagePaceValue` speaks it together with its period.
struct UsagePaceReset: View {
  let window: UsagePaceWindow?
  let colors: UsagePaceColors
  var font: Font = .caption2

  var body: some View {
    if let reset = window?.reset.nilIfEmpty {
      HStack(spacing: 2) {
        Image(systemName: "arrow.clockwise").imageScale(.small)
        Text(reset).monospacedDigit()
      }
      .font(font)
      .foregroundStyle(colors.secondary)
      .lineLimit(1)
      .minimumScaleFactor(0.8)
      .accessibilityHidden(true)
    }
  }
}

/// The fill is what remains. The tick is what would remain at an even pace.
struct UsagePaceMeter: View {
  let window: UsagePaceWindow
  let colors: UsagePaceColors

  var body: some View {
    GeometryReader { proxy in
      let width = proxy.size.width
      ZStack(alignment: .leading) {
        Capsule().fill(colors.track).frame(height: 3)
        Capsule()
          .fill(colors.tint(window))
          .frame(width: width * Self.share(window.remaining), height: 3)
          .widgetAccentable()
        if let target = window.target {
          Capsule()
            .fill(colors.primary)
            .frame(width: 2, height: 9)
            .padding(.leading, max(0, min(width - 2, width * Self.share(target) - 1)))
        }
      }
      .frame(width: width, height: proxy.size.height, alignment: .leading)
    }
    .frame(height: 9)
    .accessibilityHidden(true)
  }

  private static func share(_ percent: Double) -> CGFloat {
    CGFloat(min(max(percent, 0), 100) / 100)
  }
}

/// AlCode's white mark on its navy tile. Modes that flatten colors would turn the tile into a
/// white block, so there the mark stands alone.
struct AlCodeMark: View {
  let height: CGFloat
  var monochrome = false

  var body: some View {
    Group {
      if monochrome {
        T3MarkLogo(height: height * 0.75, color: .primary)
      } else {
        T3MarkLogo(height: height * 0.6, color: .white)
          .frame(width: height * 4 / 3, height: height)
          .background {
            RoundedRectangle(cornerRadius: height * 0.28, style: .continuous)
              .fill(Color(hex: "#161724"))
              .strokeBorder(.white.opacity(0.2), lineWidth: 0.5)
          }
      }
    }
    .accessibilityHidden(true)
  }
}
