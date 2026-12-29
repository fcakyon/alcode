package com.t3tools.nitrotrial

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.Intent
import android.content.res.ColorStateList
import android.os.Bundle
import android.util.SizeF
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.TextView
import com.margelo.nitro.app.t3platform.DayNight
import com.margelo.nitro.app.t3platform.widgetSnapshot
import com.margelo.nitro.app.t3platform.widgetText
import org.json.JSONObject

/** Chooses which usage period a placed Subscription Usage widget shows for Codex and for Claude. */
class SubscriptionUsageConfigureActivity : Activity() {
  private var widgetId = AppWidgetManager.INVALID_APPWIDGET_ID

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    widgetId = intent.getIntExtra(
      AppWidgetManager.EXTRA_APPWIDGET_ID,
      AppWidgetManager.INVALID_APPWIDGET_ID,
    )
    if (widgetId == AppWidgetManager.INVALID_APPWIDGET_ID) {
      finish()
      return
    }
    setResult(RESULT_OK, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId))

    setContentView(R.layout.widget_settings)
    val snapshot = widgetSnapshot(this, "SubscriptionUsage")
    findViewById<TextView>(R.id.settings_title).text =
      widgetText(snapshot, "choosePeriods") ?: getString(R.string.widget_usage_choose)
    findViewById<TextView>(R.id.settings_detail).apply {
      text = widgetText(snapshot, "choosePeriodsDetail") ?: getString(R.string.widget_usage_choose_detail)
      visibility = View.VISIBLE
    }
    val card = findViewById<LinearLayout>(R.id.settings_card)
    card.visibility = View.VISIBLE
    for ((driver, name) in SubscriptionUsageWidgetProvider.PERIOD_DRIVERS) {
      card.addView(periods(card, driver, name, snapshot))
    }
    // Choices apply at once. Android 8 to 11 open this screen on every add, so it needs a way on.
    findViewById<Button>(R.id.settings_done).apply {
      widgetText(snapshot, "done")?.let { text = it }
      visibility = View.VISIBLE
      setOnClickListener { finish() }
    }
    // Backing out still places the widget. Before Android 12 the host skips the first onUpdate
    // for a configured widget, so draw it here.
    redraw()
  }

  private fun periods(card: LinearLayout, driver: String, provider: String, snapshot: JSONObject?): View {
    val view = layoutInflater.inflate(R.layout.widget_settings_periods, card, false)
    view.findViewById<TextView>(R.id.periods_name).text = provider
    view.findViewById<ImageView>(R.id.periods_logo).apply {
      setImageResource(SubscriptionUsageWidgetProvider.logo(driver))
      val text = getColor(R.color.widget_preview_text)
      imageTintList = SubscriptionUsageWidgetProvider.logoTint(driver, DayNight(text, text))
        ?.let { ColorStateList.valueOf(it.resolve(context)) }
    }
    for ((id, period) in PERIODS) {
      val name = widgetText(snapshot, period ?: "bothPeriods") ?: continue
      view.findViewById<RadioButton>(id).text = name
    }
    view.findViewById<RadioGroup>(R.id.periods_choices).apply {
      // Both groups share these ids, so restored state would copy one provider's choice to the other.
      isSaveFromParentEnabled = false
      val chosen = SubscriptionUsageWidgetProvider.period(this@SubscriptionUsageConfigureActivity, widgetId, driver)
      check(PERIODS.entries.first { it.value == chosen }.key)
      setOnCheckedChangeListener { _, id ->
        SubscriptionUsageWidgetProvider.periods(context).edit()
          .putString(SubscriptionUsageWidgetProvider.periodKey(widgetId, driver), PERIODS[id])
          .apply()
        redraw()
      }
    }
    return view
  }

  /** Draws the placed widget and the same picture above the choices. */
  private fun redraw() {
    val manager = AppWidgetManager.getInstance(this)
    SubscriptionUsageWidgetProvider.update(this, manager, widgetId)
    val options = manager.getAppWidgetOptions(widgetId)
    val screen = resources.configuration.screenWidthDp - 40
    // A launcher reports no size until it has placed the widget.
    val width = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH).takeIf { it > 0 } ?: screen
    val height = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT).takeIf { it > 0 } ?: 150
    val size = SizeF(minOf(width, screen).toFloat(), minOf(height, 220).toFloat())
    val preview = findViewById<FrameLayout>(R.id.settings_preview)
    val widget = SubscriptionUsageWidgetProvider.preview(this, widgetId, size).apply(this, preview)
    widget.setOnClickListener(null)
    widget.isClickable = false
    val density = resources.displayMetrics.density
    preview.removeAllViews()
    preview.addView(
      widget,
      FrameLayout.LayoutParams(
        (size.width * density).toInt(),
        (size.height * density).toInt(),
        Gravity.CENTER_HORIZONTAL,
      ),
    )
    preview.visibility = View.VISIBLE
  }

  private companion object {
    val PERIODS = mapOf(
      R.id.periods_both to null,
      R.id.periods_session to "session",
      R.id.periods_weekly to "weekly",
    )
  }
}
