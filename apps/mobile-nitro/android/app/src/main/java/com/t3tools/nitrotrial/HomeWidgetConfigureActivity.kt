package com.t3tools.nitrotrial

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.Intent
import android.os.Bundle
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import com.margelo.nitro.app.t3platform.widgetText

/** Lets the user pick which agent-made widget a placed Home Screen widget shows. */
class HomeWidgetConfigureActivity : Activity() {
  private var widgetId = AppWidgetManager.INVALID_APPWIDGET_ID

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    widgetId = intent?.extras?.getInt(
      AppWidgetManager.EXTRA_APPWIDGET_ID,
      AppWidgetManager.INVALID_APPWIDGET_ID,
    ) ?: AppWidgetManager.INVALID_APPWIDGET_ID
    if (widgetId == AppWidgetManager.INVALID_APPWIDGET_ID) {
      finish()
      return
    }
    // Backing out still places the widget, showing the newest agent widget. Before Android 12 the
    // host skips the first onUpdate for a configured widget, so draw it here.
    HomeWidgetProvider.update(this, AppWidgetManager.getInstance(this), widgetId)
    setResult(RESULT_OK, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId))

    val payload = HomeWidgetProvider.readPayload(this)
    val widgets = HomeWidgetProvider.widgets(payload)
    setContentView(R.layout.widget_settings)
    findViewById<TextView>(R.id.settings_title).text =
      widgetText(payload, "chooseWidget") ?: getString(R.string.widget_home_choose)
    if (widgets.isEmpty()) {
      findViewById<TextView>(R.id.settings_detail).apply {
        text = widgetText(payload, "empty") ?: getString(R.string.widget_home_empty)
        visibility = View.VISIBLE
      }
      return
    }
    val selectedKey = HomeWidgetProvider.selections(this).getString(widgetId.toString(), null)
    val chosen = HomeWidgetProvider.shown(widgets, selectedKey)
    val card = findViewById<LinearLayout>(R.id.settings_card)
    card.visibility = View.VISIBLE
    for (widget in widgets) {
      val key = widget.optString("key")
      val row = layoutInflater.inflate(R.layout.widget_settings_choice, card, false)
      row.findViewById<TextView>(R.id.choice_title).text = widget.optString("title")
      row.findViewById<TextView>(R.id.choice_detail).apply {
        text = widget.optString("environmentLabel")
        visibility = if (text.isBlank()) View.GONE else View.VISIBLE
      }
      row.findViewById<View>(R.id.choice_check).visibility =
        if (widget === chosen) View.VISIBLE else View.INVISIBLE
      row.isSelected = widget === chosen
      row.setOnClickListener { choose(key) }
      card.addView(row)
    }
  }

  private fun choose(key: String) {
    HomeWidgetProvider.selections(this).edit().putString(widgetId.toString(), key).apply()
    HomeWidgetProvider.update(this, AppWidgetManager.getInstance(this), widgetId)
    finish()
  }
}
