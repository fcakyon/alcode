package com.t3tools.nitrotrial

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.os.Bundle
import android.text.format.DateFormat
import android.util.SizeF
import android.view.Gravity
import android.view.View
import android.widget.RemoteViews
import com.margelo.nitro.app.t3platform.DayNight
import com.margelo.nitro.app.t3platform.widgetSnapshot
import com.margelo.nitro.app.t3platform.widgetText
import org.json.JSONObject
import java.text.NumberFormat
import java.util.Date
import kotlin.math.roundToInt

/** Draws each account's session and weekly pace, as ios/ReactNitroWidgets/SubscriptionUsageWidget.swift does. */
class SubscriptionUsageWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(
    context: Context,
    appWidgetManager: AppWidgetManager,
    appWidgetIds: IntArray,
  ) {
    for (widgetId in appWidgetIds) {
      update(context, appWidgetManager, widgetId)
    }
  }

  override fun onAppWidgetOptionsChanged(
    context: Context,
    appWidgetManager: AppWidgetManager,
    appWidgetId: Int,
    newOptions: Bundle,
  ) = update(context, appWidgetManager, appWidgetId)

  override fun onDeleted(context: Context, appWidgetIds: IntArray) {
    val editor = periods(context).edit()
    for (widgetId in appWidgetIds) {
      for (driver in PERIOD_DRIVERS.keys) editor.remove(periodKey(widgetId, driver))
    }
    editor.apply()
  }

  private class Window(
    val remaining: Double,
    val target: Double?,
    val margin: Double?,
    val over: Boolean,
    val reset: String,
    val resetSpoken: String,
    /** A monthly limit often has no reset time, and so no pace. It shows what is left instead. */
    val monthly: Boolean,
  ) {
    /** Lower comes first, as `urgency` in packages/client-runtime/src/usagePaces.ts. */
    val urgency get() = margin ?: if (remaining <= 0) -100.0 else 101.0
  }

  private data class Pace(
    val driver: String,
    val label: String,
    val session: Window?,
    val weekly: Window?,
    /** Set only for an account that reports no session or weekly limit. */
    val monthly: Window?,
    val scope: String?,
    val checkedAt: Long,
    val expiresAt: Long,
  ) {
    val urgency get() = listOfNotNull(session, weekly, monthly).minOfOrNull { it.urgency } ?: 101.0
  }

  /** One drawing of the widget at one size. */
  private class Canvas(
    val context: Context,
    val widgetId: Int,
    val snapshot: JSONObject?,
    val size: SizeF,
  ) {
    private val palette = WidgetPalette(snapshot?.optJSONObject("theme"))
    private val views = RemoteViews(context.packageName, R.layout.widget_subscription_usage)

    private fun text(key: String, fallback: String) = widgetText(snapshot, key) ?: fallback

    private val session = text("session", "Session")
    private val weekly = text("weekly", "Weekly")
    private val monthly = text("monthly", "Monthly")

    fun draw(): RemoteViews {
      views.tint(context, R.id.widget_background, palette.background)
      views.setOnClickPendingIntent(
        R.id.widget_root,
        openApp(
          context,
          widgetId,
          snapshot?.optString("url")?.takeIf { it.isNotBlank() } ?: "t3nitro://settings/usage?tab=limits",
        ),
      )
      // The launcher draws over the previous state, so each draw sets what another one changes.
      views.removeAllViews(R.id.widget_rows)
      views.setInt(R.id.widget_rows, "setGravity", Gravity.TOP)
      views.setViewVisibility(R.id.widget_header, View.VISIBLE)
      views.setViewVisibility(R.id.widget_footer, View.GONE)
      for (id in HEADER_TEXTS) views.setTextViewText(id, "")

      val all = paces(snapshot)
      val fresh = all?.filter { it.expiresAt > System.currentTimeMillis() }.orEmpty()
      val shown = fresh.map(::chosenPeriods)
        .filter { it.session != null || it.weekly != null || it.monthly != null }
        .sortedBy { it.urgency }
      when {
        shown.isEmpty() -> message(
          when {
            fresh.isNotEmpty() ->
              if (period(context, widgetId, fresh.first().driver) == "session") {
                text("noSessionLimit", "No session limit reported")
              } else {
                text("noWeeklyLimit", "No weekly limit reported")
              }
            snapshot == null -> text("tapToConnect", "Tap to connect in T3")
            all?.isEmpty() == true -> text("noLimits", "No subscription limits available.")
            else -> text("refresh", "Open T3 to refresh")
          },
        )
        size.width < SMALL_WIDTH_DP -> stack(shown)
        else -> table(shown)
      }
      return views
    }

    private fun chosenPeriods(pace: Pace): Pace {
      val period = period(context, widgetId, pace.driver)
      return pace.copy(
        session = pace.session.takeUnless { period == "weekly" },
        weekly = pace.weekly.takeUnless { period == "session" },
      )
    }

    private fun message(message: String) {
      val view = RemoteViews(context.packageName, R.layout.widget_subscription_usage_message)
      view.text(context, R.id.usage_message, message, palette.secondary)
      views.setInt(R.id.widget_rows, "setGravity", Gravity.BOTTOM)
      views.addView(R.id.widget_rows, view)
    }

    /** Narrow: the accounts furthest behind, each with its periods below its name. */
    private fun stack(paces: List<Pace>) {
      views.setViewVisibility(R.id.widget_header, View.GONE)
      val footerHeight = lineHeight(context, 11f)
      var room = contentSize(size).height
      val shown = ArrayList<Pace>()
      for (pace in paces) {
        val windows = listOf(session to pace.session, weekly to pace.weekly, monthly to pace.monthly)
          .filter { it.second != null }
        val height =
          lineHeight(context, 13f) + 6 + windows.size * (lineHeight(context, 14f) + METER_DP + 4)
        if (shown.isNotEmpty() && room - height < footerHeight) break
        room -= height
        shown.add(pace)
        views.addView(R.id.widget_rows, label(pace, listOfNotNull(pace.label, pace.scope).joinToString(" · ")))
        for ((name, window) in windows) {
          views.addView(
            R.id.widget_rows,
            namedPeriod(R.layout.widget_subscription_usage_period, name, window),
          )
        }
      }
      if (room >= footerHeight) footer(asOf(shown))
    }

    /** Wide: a row per account, worst first, as many as fit whole. */
    private fun table(paces: List<Pace>) {
      views.text(context, R.id.widget_as_of, asOf(paces), palette.secondary)

      val line = lineHeight(context, 11f)
      val room = contentSize(size).height - maxOf(MARK_DP, line) - 4
      val row = lineHeight(context, 13f) + METER_DP + 6
      val fitting = (room / row).toInt()
      val count = if (paces.size <= fitting) paces.size else ((room - line) / row).toInt().coerceAtLeast(1)
      val shown = paces.take(count)
      if (shown.any { it.monthly == null }) {
        views.text(context, R.id.widget_heading_session, session, palette.secondary)
        views.text(context, R.id.widget_heading_weekly, weekly, palette.secondary)
      }
      for (pace in shown) {
        val view = label(pace, pace.label)
        if (pace.monthly != null) {
          // A monthly limit has no column of its own, so it spans both and names itself.
          val name = listOfNotNull(monthly, pace.scope).joinToString(" · ")
          view.addView(
            R.id.usage_row,
            namedPeriod(R.layout.widget_subscription_usage_cell_named, name, pace.monthly),
          )
          views.addView(R.id.widget_rows, view)
          continue
        }
        for ((name, window) in listOf(session to pace.session, weekly to pace.weekly)) {
          val cell = RemoteViews(context.packageName, R.layout.widget_subscription_usage_cell)
          reading(cell, window)
          cell.setContentDescription(R.id.usage_cell, spoken(name, window))
          view.addView(R.id.usage_row, cell)
        }
        views.addView(R.id.widget_rows, view)
      }
      val hidden = paces.size - count
      if (hidden > 0) {
        footer(
          snapshot?.optJSONObject("text")?.optJSONObject("moreInApp")?.optString("$hidden")?.takeIf { it.isNotBlank() }
            ?: "$hidden more in T3",
        )
      }
    }

    private fun footer(text: String) {
      views.setViewVisibility(R.id.widget_footer, View.VISIBLE)
      views.text(context, R.id.widget_footer, text, palette.secondary)
    }

    private fun label(pace: Pace, name: String): RemoteViews {
      val view = RemoteViews(context.packageName, R.layout.widget_subscription_usage_row)
      view.text(context, R.id.usage_label, name, palette.foreground)
      view.setImageViewResource(R.id.usage_logo, logo(pace.driver))
      logoTint(pace.driver, palette.foreground)?.let { view.tint(context, R.id.usage_logo, it) }
      return view
    }

    private fun namedPeriod(layout: Int, name: String, window: Window?): RemoteViews {
      val view = RemoteViews(context.packageName, layout)
      view.text(context, R.id.usage_period, name, palette.secondary)
      reading(view, window)
      view.setContentDescription(R.id.usage_cell, spoken(name, window))
      return view
    }

    private fun reading(view: RemoteViews, window: Window?) {
      val color = when {
        window == null -> palette.secondary
        window.margin == null -> if (window.remaining <= 0) palette.attention else palette.secondary
        window.over -> palette.attention
        else -> palette.success
      }
      view.text(context, R.id.usage_value, margin(window) ?: window?.takeIf { it.monthly }?.let(::left) ?: "–", color)
      val resets = if (window?.reset.isNullOrBlank()) View.GONE else View.VISIBLE
      view.setViewVisibility(R.id.usage_reset_icon, resets)
      view.setViewVisibility(R.id.usage_reset, resets)
      view.text(context, R.id.usage_reset, window?.reset.orEmpty(), palette.secondary)
      view.tint(context, R.id.usage_reset_icon, palette.secondary)
      if (window == null) {
        view.setViewVisibility(R.id.meter, View.INVISIBLE)
      } else {
        view.meter(context, window.remaining / 100, window.target?.div(100), color, palette)
      }
    }

    private fun spoken(period: String, window: Window?): String {
      if (window == null) return "$period, ${text("notApplicable", "N/A")}"
      return listOfNotNull(period, margin(window), left(window), window.resetSpoken.takeIf { it.isNotBlank() })
        .joinToString()
    }

    private fun left(window: Window) = text("percentLeft", "{remaining}% left")
      .replace("{remaining}", "${window.remaining.roundToInt()}")

    /** What remains minus an even pace: negative is behind. */
    private fun margin(window: Window?): String? {
      val margin = window?.margin?.roundToInt() ?: return null
      return (if (margin > 0) "+" else "") + NumberFormat.getPercentInstance().format(margin / 100.0)
    }

    private fun asOf(paces: List<Pace>): String {
      val time = DateFormat.getTimeFormat(context).format(Date(paces.minOf { it.checkedAt }))
      return text("asOf", "As of {time}").replace("{time}", time)
    }
  }

  companion object {
    private const val MARK_DP = 16f
    private const val METER_DP = 9f
    private val HEADER_TEXTS =
      intArrayOf(R.id.widget_as_of, R.id.widget_heading_session, R.id.widget_heading_weekly)
    private val CLAUDE = DayNight("#D97757", "#D97757")

    /** The providers whose period can be chosen for a widget. */
    val PERIOD_DRIVERS = mapOf("codex" to "Codex", "claudeAgent" to "Claude")

    fun periods(context: Context) =
      context.getSharedPreferences("t3-usage-widget-periods", Context.MODE_PRIVATE)

    fun periodKey(widgetId: Int, driver: String) = "$widgetId.$driver"

    /** "session", "weekly", or null for both. */
    fun period(context: Context, widgetId: Int, driver: String): String? =
      periods(context).getString(periodKey(widgetId, driver), null)

    fun preview(context: Context, widgetId: Int, size: SizeF): RemoteViews =
      Canvas(context, widgetId, widgetSnapshot(context, "SubscriptionUsage"), size).draw()

    fun update(context: Context, manager: AppWidgetManager, widgetId: Int) {
      val snapshot = widgetSnapshot(context, "SubscriptionUsage")
      manager.updateAppWidget(
        widgetId,
        responsiveViews(manager, widgetId) { Canvas(context, widgetId, snapshot, it).draw() },
      )
    }

    /** Null until this version of the app has published once. */
    private fun paces(snapshot: JSONObject?): List<Pace>? {
      val array = snapshot?.optJSONArray("paces") ?: return null
      return (0 until array.length()).mapNotNull { array.optJSONObject(it) }.map {
        Pace(
          driver = it.optString("driver"),
          label = it.optString("label"),
          session = window(it.optJSONObject("session")),
          weekly = window(it.optJSONObject("weekly")),
          monthly = window(it.optJSONObject("monthly"), monthly = true),
          scope = it.optString("scope").ifBlank { null },
          checkedAt = it.optLong("checkedAt"),
          expiresAt = it.optLong("expiresAt"),
        )
      }
    }

    private fun window(json: JSONObject?, monthly: Boolean = false): Window? = json?.let {
      Window(
        remaining = it.optDouble("remaining", 0.0),
        target = it.optDouble("target").takeUnless(Double::isNaN),
        margin = it.optDouble("margin").takeUnless(Double::isNaN),
        over = it.optBoolean("over"),
        reset = it.optString("reset"),
        resetSpoken = it.optString("resetSpoken"),
        monthly = monthly,
      )
    }

    /** Null for a logo with colors of its own. */
    fun logoTint(driver: String, foreground: DayNight): DayNight? = when (driver) {
      "antigravity", "muse" -> null
      "claudeAgent" -> CLAUDE
      else -> foreground
    }

    fun logo(driver: String): Int = when (driver) {
      "codex" -> R.drawable.widget_provider_codex
      "claudeAgent" -> R.drawable.widget_provider_claude
      "opencode" -> R.drawable.widget_provider_opencode
      "grok" -> R.drawable.widget_provider_grok
      "cursor" -> R.drawable.widget_provider_cursor
      "githubCopilot" -> R.drawable.widget_provider_copilot
      "muse" -> R.drawable.widget_provider_muse
      "antigravity" -> R.drawable.widget_provider_antigravity
      else -> R.drawable.ic_pierre_squircle_terminal
    }
  }
}
