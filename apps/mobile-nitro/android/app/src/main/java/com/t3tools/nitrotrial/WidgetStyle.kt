package com.t3tools.nitrotrial

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Paint
import android.net.Uri
import android.os.Build
import android.util.SizeF
import android.util.TypedValue
import android.widget.RemoteViews
import com.margelo.nitro.app.t3platform.DayNight
import com.margelo.nitro.app.t3platform.color
import org.json.JSONObject
import kotlin.math.ceil

// AlCode's shared drawing for the three Home Screen widgets, following ios/ReactNitroWidgets.

fun RemoteViews.text(context: Context, id: Int, text: CharSequence, color: DayNight) {
  setTextViewText(id, text)
  color(context, id, "setTextColor", color)
}

/** Tints a white drawable. A background tint needs Android 12, an image filter does not. */
fun RemoteViews.tint(context: Context, id: Int, color: DayNight, alpha: Int = 255) {
  color(context, id, "setColorFilter", color)
  setInt(id, "setImageAlpha", alpha)
}

/** The app's theme for the widgets that follow it. The app sends it with each snapshot. */
class WidgetPalette(theme: JSONObject?) {
  private val mode = theme?.optString("mode")
  private val lightColors = theme?.optJSONObject("light")
  private val darkColors = theme?.optJSONObject("dark")

  val background = pick("background", "#FFFFFF", "#1C1C1E")
  val foreground = pick("foreground", "#111827", "#FFFFFF")
  val secondary = pick("secondary", "#6B7280", "#AEAEB2")
  val track = pick("track", "#EEEEEF", "#2C2C2E")
  val danger = pick("danger", "#DC2626", "#FCA5A5")
  val attention = fixed(DayNight.ATTENTION)
  val success = fixed(DayNight.SUCCESS)

  /** A theme set to light or dark ignores the system's. */
  fun fixed(color: DayNight) = when (mode) {
    "light" -> DayNight(color.light, color.light)
    "dark" -> DayNight(color.dark, color.dark)
    else -> color
  }

  private fun pick(key: String, light: String, dark: String) =
    fixed(DayNight(parse(lightColors, key, light), parse(darkColors, key, dark)))

  private fun parse(colors: JSONObject?, key: String, fallback: String) =
    runCatching { Color.parseColor(colors?.getString(key)) }.getOrElse { Color.parseColor(fallback) }
}

/** Draws a widget once per size it is shown at, so the launcher can swap layouts by itself. */
fun responsiveViews(
  manager: AppWidgetManager,
  widgetId: Int,
  draw: (SizeF) -> RemoteViews,
): RemoteViews {
  val options = manager.getAppWidgetOptions(widgetId)
  if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
    @Suppress("DEPRECATION")
    val sizes = options.getParcelableArrayList<SizeF>(AppWidgetManager.OPTION_APPWIDGET_SIZES)
    if (!sizes.isNullOrEmpty()) return RemoteViews(sizes.associateWith(draw))
  }
  fun size(width: String, height: String) =
    SizeF(options.getInt(width).toFloat(), options.getInt(height).toFloat())
  val portrait =
    size(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT)
  val landscape =
    size(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH, AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT)
  // A launcher reports no size until it has placed the widget.
  if (portrait.width <= 0 || landscape.width <= 0) return draw(SizeF(300f, 150f))
  return RemoteViews(draw(landscape), draw(portrait))
}

/** The app's address for a link inside it, or null for any other link. */
fun appUrl(link: String): String? =
  if (link.startsWith("/") && !link.startsWith("//")) "t3nitro://${link.removePrefix("/")}" else null

/** Intents to different pages stay distinct under one request code because their data differs. */
fun openApp(context: Context, requestCode: Int, url: String): PendingIntent =
  PendingIntent.getActivity(
    context,
    requestCode,
    Intent(context, MainActivity::class.java).apply {
      action = Intent.ACTION_VIEW
      data = Uri.parse(url)
      flags = Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
    },
    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
  )

/** Below this width titles and columns get cut off, so a widget stacks them. */
const val SMALL_WIDTH_DP = 290f

/** What the card's padding leaves of a widget. */
fun contentSize(size: SizeF) = SizeF(size.width - 28f, size.height - 28f)

/** The height of a line of text in dp, at the user's font size. */
fun lineHeight(context: Context, sp: Float): Float {
  val metrics = context.resources.displayMetrics
  return TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, sp, metrics) * 1.33f / metrics.density
}

/** The height of text that wraps within `width` dp, up to `maxLines`. */
fun textHeight(context: Context, text: String, sp: Float, width: Float, maxLines: Int): Float {
  val metrics = context.resources.displayMetrics
  val paint = Paint().apply { textSize = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, sp, metrics) }
  val lines = text.lines().sumOf {
    ceil(paint.measureText(it) * 1.05f / (width * metrics.density)).toInt().coerceIn(1, maxLines)
  }
  return lines.coerceIn(1, maxLines) * lineHeight(context, sp)
}

/** Fills widget_meter.xml: `share` is filled, and `target` gets a tick. Both run from 0 to 1. */
fun RemoteViews.meter(
  context: Context,
  share: Double,
  target: Double?,
  fill: DayNight,
  palette: WidgetPalette,
) {
  tint(context, R.id.meter_track, palette.track)
  tint(context, R.id.meter_fill, fill)
  setInt(R.id.meter_fill, "setImageLevel", (share.coerceIn(0.0, 1.0) * 10_000).toInt())
  if (target != null) {
    setImageViewBitmap(R.id.meter_tick, tick(target.coerceIn(0.0, 1.0)))
    tint(context, R.id.meter_tick, palette.foreground)
  }
}

/** A row of clear pixels with one white mark, which the view stretches over the whole meter. */
private fun tick(share: Double): Bitmap {
  val width = 200
  val mark = 5
  val start = (share * width - mark / 2.0).toInt().coerceIn(0, width - mark)
  return Bitmap.createBitmap(width, 1, Bitmap.Config.ARGB_8888).apply {
    for (x in start until start + mark) setPixel(x, 0, Color.WHITE)
  }
}
