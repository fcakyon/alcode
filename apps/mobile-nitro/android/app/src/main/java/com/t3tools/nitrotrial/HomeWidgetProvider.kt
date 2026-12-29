package com.t3tools.nitrotrial

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.text.SpannableString
import android.text.Spanned
import android.text.format.DateFormat
import android.text.format.DateUtils
import android.text.style.StrikethroughSpan
import android.util.SizeF
import android.util.TypedValue
import android.view.View
import android.widget.RemoteViews
import com.margelo.nitro.app.t3platform.DayNight
import com.margelo.nitro.app.t3platform.T3AndroidHomeWidgetEdits
import com.margelo.nitro.app.t3platform.widgetSnapshot
import com.margelo.nitro.app.t3platform.widgetText
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.util.Date

/** Draws an agent-made widget (packages/contracts/src/homeWidget.ts) from the "HomeWidget" snapshot. */
class HomeWidgetProvider : AppWidgetProvider() {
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
    val editor = selections(context).edit()
    for (widgetId in appWidgetIds) editor.remove(widgetId.toString())
    editor.apply()
  }

  companion object {
    private const val SELECTION_PREFS = "t3-home-widget-selection"
    private const val HOME_URL = "t3nitro://"
    private const val MAX_ELEMENT_VIEWS = 12
    private const val TALL_DP = 200f
    private const val FILL_ALPHA = 38
    private val ACCENT = DayNight("#0284C7", "#7DD3FC")
    private val SUCCESS = DayNight("#059669", "#6EE7B7")
    private val WARNING = DayNight("#D97706", "#FCD34D")

    fun selections(context: Context) =
      context.getSharedPreferences(SELECTION_PREFS, Context.MODE_PRIVATE)

    fun readPayload(context: Context): JSONObject? = widgetSnapshot(context, "HomeWidget")

    fun widgets(payload: JSONObject?): List<JSONObject> {
      val array = payload?.optJSONArray("widgets") ?: return emptyList()
      return (0 until array.length()).mapNotNull { array.optJSONObject(it) }
        .filter { it.optString("key").isNotBlank() }
    }

    /** The chosen widget, or the newest until the user chooses. */
    fun shown(widgets: List<JSONObject>, selectedKey: String?): JSONObject? =
      if (selectedKey != null) {
        widgets.firstOrNull { it.optString("key") == selectedKey }
      } else {
        widgets.maxByOrNull { it.optString("updatedAt") }
      }

    /** A counter's pending value when it was tapped under the same label. */
    fun counterEdit(counters: JSONObject?, element: Int, label: String): Long? =
      counters?.optJSONObject("$element")
        ?.takeIf { it.optString("label") == label && it.has("value") }
        ?.optLong("value")

    fun updateAll(context: Context) {
      val manager = AppWidgetManager.getInstance(context)
      val ids = manager.getAppWidgetIds(ComponentName(context, HomeWidgetProvider::class.java))
      for (id in ids) update(context, manager, id)
    }

    fun update(context: Context, manager: AppWidgetManager, widgetId: Int) {
      val payload = readPayload(context)
      manager.updateAppWidget(
        widgetId,
        responsiveViews(manager, widgetId) { draw(context, payload, widgetId, it) },
      )
    }

    private fun draw(context: Context, payload: JSONObject?, widgetId: Int, size: SizeF): RemoteViews {
      val views = RemoteViews(context.packageName, R.layout.widget_home)
      val colors = WidgetPalette(payload?.optJSONObject("theme"))
      views.tint(context, R.id.home_widget_background, colors.background)

      val all = widgets(payload)
      val selectedKey = selections(context).getString(widgetId.toString(), null)
      val widget = shown(all, selectedKey)

      views.removeAllViews(R.id.home_widget_elements)
      // The launcher draws over the previous state, so both outcomes set every visibility.
      val filled = if (widget == null) View.GONE else View.VISIBLE
      views.setViewVisibility(R.id.home_widget_header, filled)
      views.setViewVisibility(R.id.home_widget_elements, filled)
      views.setViewVisibility(R.id.home_widget_message, if (widget == null) View.VISIBLE else View.GONE)
      if (widget == null) {
        val message = when {
          selectedKey != null && payload != null ->
            widgetText(payload, "deleted") ?: "This widget was deleted. Tap to choose another."
          else -> widgetText(payload, "empty") ?: context.getString(R.string.widget_home_empty)
        }
        views.text(context, R.id.home_widget_message, message, colors.secondary)
        // Android 8–11 can't reconfigure a placed widget, so a deleted choice opens the chooser.
        views.setOnClickPendingIntent(
          R.id.home_widget_root,
          if (selectedKey != null) chooser(context, widgetId) else openApp(context, widgetId + 20_000, HOME_URL),
        )
        return views
      }

      val small = size.width < SMALL_WIDTH_DP
      views.text(context, R.id.home_widget_title, widget.optString("title"), colors.secondary)
      val updated = if (small) null else updatedText(context, payload, widget)
      views.text(context, R.id.home_widget_updated, updated.orEmpty(), colors.secondary)

      val content = contentSize(size)
      var room = content.height - lineHeight(context, 12f) - 4
      var added = 0
      /** False once something doesn't fit, so a widget never shows half a button. */
      fun add(view: RemoteViews, height: Float): Boolean {
        if (added == MAX_ELEMENT_VIEWS || (added > 0 && height > room)) return false
        views.addView(R.id.home_widget_elements, view)
        room -= height
        added++
        return true
      }

      val target = Target.of(context, widgetId, widget)
      val listLimit = if (small) 3 else if (size.height < TALL_DP) 4 else 8
      val doneLabel = widgetText(payload, "done") ?: "Done"
      val elements = widget.optJSONArray("elements") ?: JSONArray()
      elements@ for (i in 0 until elements.length()) {
        val element = elements.optJSONObject(i) ?: continue
        when (element.optString("type")) {
          "list" -> {
            val items = element.optJSONArray("items") ?: continue
            for (j in 0 until minOf(items.length(), listLimit)) {
              val item = items.optJSONObject(j) ?: continue
              val toggle = if (element.optBoolean("toggleable")) i to j else null
              val detail = item.optString("detail").takeIf { it.isNotBlank() && !small }
              val height = lineHeight(context, 13f) + 4 +
                (if (detail != null) lineHeight(context, 11f) else 0f)
              if (!add(listItem(context, item, detail, doneLabel, colors, target, toggle), height)) break@elements
            }
          }
          "row" -> {
            val cells = element.optJSONArray("items") ?: continue
            val count = minOf(cells.length(), 4)
            val leaves = (0 until count).mapNotNull { j ->
              val item = cells.optJSONObject(j) ?: return@mapNotNull null
              leaf(context, item, colors, target, "$i.$j")?.let { item to it }
            }
            // Two columns of text don't fit a narrow widget, so there each cell gets its own line.
            if (small) {
              for ((item, view) in leaves) {
                if (!add(view, leafHeight(context, item, content.width))) break@elements
              }
              continue
            }
            val height = leaves.maxOfOrNull { leafHeight(context, it.first, content.width / count) }
              ?: continue
            val row = RemoteViews(context.packageName, R.layout.widget_home_row)
            for ((_, view) in leaves) {
              val cell = RemoteViews(context.packageName, R.layout.widget_home_cell)
              cell.addView(R.id.home_cell, view)
              row.addView(R.id.home_row, cell)
            }
            if (!add(row, height)) break
          }
          "counter" -> {
            val height = lineHeight(context, 12f) + 40
            if (!add(counter(context, element, colors, target, i), height)) break
          }
          else -> {
            val view = leaf(context, element, colors, target, "$i") ?: continue
            if (!add(view, leafHeight(context, element, content.width))) break
          }
        }
      }

      views.setOnClickPendingIntent(
        R.id.home_widget_root,
        openApp(context, widgetId + 20_000, appUrl(widget.optString("link")) ?: HOME_URL),
      )
      return views
    }

    private fun updatedText(context: Context, payload: JSONObject?, widget: JSONObject): String? {
      val at = runCatching { Instant.parse(widget.optString("updatedAt")).toEpochMilli() }.getOrNull()
        ?: return null
      val time = if (DateUtils.isToday(at)) {
        DateFormat.getTimeFormat(context).format(Date(at))
      } else {
        DateUtils.formatDateTime(context, at, DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_ABBREV_ALL)
      }
      return (widgetText(payload, "updated") ?: "{time}").replace("{time}", time)
    }

    private fun leafHeight(context: Context, element: JSONObject, width: Float): Float =
      when (element.optString("type")) {
        "gauge" -> lineHeight(context, 12f) + 13
        "button" -> 34f
        else -> {
          val style = element.optString("style", "body")
          if (style == "metric") {
            40f
          } else {
            textHeight(
              context, element.optString("text"), textSize(style), width, if (style == "title") 2 else 3,
            ) + 2
          }
        }
      }

    private fun textSize(style: String) = when (style) {
      "title" -> 15f
      "caption" -> 11f
      else -> 13f
    }

    private fun leaf(
      context: Context,
      element: JSONObject,
      colors: WidgetPalette,
      target: Target,
      path: String,
    ): RemoteViews? =
      when (element.optString("type")) {
        "text" -> textView(context, element, colors)
        "gauge" -> gauge(context, element, colors)
        "button" -> button(context, element, colors, target, path)
        else -> null
      }

    private fun button(
      context: Context,
      element: JSONObject,
      colors: WidgetPalette,
      target: Target,
      path: String,
    ): RemoteViews {
      val view = RemoteViews(context.packageName, R.layout.widget_home_button)
      val action = element.optJSONObject("action")
      val pending = action?.let { buttonIntent(context, it, target, path) }
      val tint = colors.tone(element.optString("tone", "accent"))
      view.text(
        context, R.id.home_button, element.optString("label"), if (pending != null) tint else colors.secondary,
      )
      view.tint(context, R.id.home_button_background, tint, FILL_ALPHA)
      if (pending != null) view.setOnClickPendingIntent(R.id.home_button_root, pending)
      return view
    }

    /** Null when the action cannot run here, such as a prompt on a widget with no thread. */
    private fun buttonIntent(
      context: Context,
      action: JSONObject,
      target: Target,
      path: String,
    ): PendingIntent? {
      val requestCode = "${target.widgetId}:button:$path".hashCode()
      return when (action.optString("type")) {
        "url" -> {
          val url = action.optString("url").takeIf { it.startsWith("https://") } ?: return null
          PendingIntent.getActivity(
            context,
            requestCode,
            Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
          )
        }
        "prompt" -> {
          val threadId = target.threadId ?: return null
          val text = action.optString("text").takeIf { it.isNotBlank() } ?: return null
          HomeWidgetActionActivity.pendingIntent(
            context,
            requestCode,
            JSONObject()
              .put("action", "sendMessage")
              .put("environmentId", target.environmentId ?: return null)
              .put("threadId", threadId)
              .put("text", text),
          )
        }
        "runTask" -> {
          val taskId = action.optString("scheduledTaskId").takeIf { it.isNotBlank() } ?: return null
          HomeWidgetActionActivity.pendingIntent(
            context,
            requestCode,
            JSONObject()
              .put("action", "runScheduledTask")
              .put("environmentId", target.environmentId ?: return null)
              .put("taskId", taskId),
          )
        }
        else -> null
      }
    }

    private fun counter(
      context: Context,
      element: JSONObject,
      colors: WidgetPalette,
      target: Target,
      index: Int,
    ): RemoteViews {
      val view = RemoteViews(context.packageName, R.layout.widget_home_counter)
      val stored = element.optLong("value", 0L)
      val label = element.optString("label")
      val value = target.counterValue(index, label, stored)
      val step = element.optLong("step", 1L).coerceAtLeast(1L)
      val tint = colors.tone(element.optString("tone", "accent"))
      view.text(context, R.id.home_counter_label, label, colors.secondary)
      view.text(context, R.id.home_counter_value, value.toString(), colors.foreground)
      for (id in intArrayOf(R.id.home_counter_minus_background, R.id.home_counter_plus_background)) {
        view.tint(context, id, tint, FILL_ALPHA)
      }
      for (id in intArrayOf(R.id.home_counter_minus_icon, R.id.home_counter_plus_icon)) {
        view.tint(context, id, tint)
      }
      view.setContentDescription(R.id.home_counter_minus, "$label −$step")
      view.setContentDescription(R.id.home_counter_plus, "$label +$step")
      view.setOnClickPendingIntent(
        R.id.home_counter_minus,
        HomeWidgetEditReceiver.counterIntent(context, target, index, label, stored, -step),
      )
      view.setOnClickPendingIntent(
        R.id.home_counter_plus,
        HomeWidgetEditReceiver.counterIntent(context, target, index, label, stored, step),
      )
      return view
    }

    private fun textView(context: Context, element: JSONObject, colors: WidgetPalette): RemoteViews {
      val style = element.optString("style", "body")
      val view = RemoteViews(
        context.packageName,
        when (style) {
          "metric" -> R.layout.widget_home_text_metric
          "title" -> R.layout.widget_home_text_strong
          else -> R.layout.widget_home_text
        },
      )
      val tone = element.optString("tone", if (style == "caption") "secondary" else "primary")
      view.text(context, R.id.home_text, element.optString("text"), colors.tone(tone))
      if (style != "metric") {
        view.setTextViewTextSize(R.id.home_text, TypedValue.COMPLEX_UNIT_SP, textSize(style))
      }
      return view
    }

    private fun gauge(context: Context, element: JSONObject, colors: WidgetPalette): RemoteViews {
      val view = RemoteViews(context.packageName, R.layout.widget_home_gauge)
      val value = element.optDouble("value", 0.0).let { if (it.isNaN()) 0.0 else it }
        .coerceIn(0.0, 1.0)
      view.text(context, R.id.home_gauge_label, element.optString("label"), colors.secondary)
      val valueText = element.optString("valueText").takeIf { it.isNotBlank() }
        ?: "${Math.round(value * 100)}%"
      view.text(context, R.id.home_gauge_value, valueText, colors.foreground)
      view.meter(context, value, null, colors.tone(element.optString("tone", "accent")), colors)
      return view
    }

    private fun listItem(
      context: Context,
      item: JSONObject,
      detail: String?,
      doneLabel: String,
      colors: WidgetPalette,
      target: Target,
      toggle: Pair<Int, Int>?,
    ): RemoteViews {
      val view = RemoteViews(context.packageName, R.layout.widget_home_list_item)
      val text = item.optString("text")
      val stored = if (item.has("done")) item.optBoolean("done") else null
      val done = if (toggle != null) {
        target.itemDone(toggle.first, toggle.second, text, stored ?: false)
      } else {
        stored
      }
      if (toggle != null) {
        view.setOnClickPendingIntent(
          R.id.home_item_root,
          HomeWidgetEditReceiver.toggleIntent(
            context, target, toggle.first, toggle.second, text, done != true,
          ),
        )
      }
      if (done != null) {
        view.setViewVisibility(R.id.home_item_check, View.VISIBLE)
        view.setImageViewResource(
          R.id.home_item_check,
          if (done) R.drawable.ic_pierre_circle_check_fill else R.drawable.ic_pierre_circle,
        )
        view.setContentDescription(R.id.home_item_check, if (done) doneLabel else "")
        view.tint(context, R.id.home_item_check, if (done) colors.tone("success") else colors.secondary)
      }
      if (done == true) {
        val struck = SpannableString(text)
        struck.setSpan(StrikethroughSpan(), 0, text.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        view.text(context, R.id.home_item_text, struck, colors.secondary)
      } else {
        view.text(context, R.id.home_item_text, text, colors.foreground)
      }
      if (detail != null) {
        view.setViewVisibility(R.id.home_item_detail, View.VISIBLE)
        view.text(context, R.id.home_item_detail, detail, colors.secondary)
      }
      return view
    }

    private fun WidgetPalette.tone(name: String): DayNight = when (name) {
      "secondary" -> secondary
      "danger" -> danger
      "accent" -> fixed(ACCENT)
      "success" -> fixed(SUCCESS)
      "warning" -> fixed(WARNING)
      else -> foreground
    }

    private fun chooser(context: Context, widgetId: Int): PendingIntent =
      PendingIntent.getActivity(
        context,
        widgetId + 30_000,
        Intent(context, HomeWidgetConfigureActivity::class.java)
          .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
  }

  /** The placed widget's entry, with taps the app has not synced yet. */
  class Target(
    val widgetId: Int,
    val key: String,
    val environmentId: String?,
    val threadId: String?,
    private val edits: JSONObject?,
  ) {
    fun itemDone(element: Int, item: Int, text: String, stored: Boolean): Boolean =
      edits?.optJSONObject("items")?.optJSONObject("$element.$item")
        ?.takeIf { it.optString("text") == text && it.has("done") }
        ?.optBoolean("done")
        ?: stored

    fun counterValue(element: Int, label: String, stored: Long): Long =
      counterEdit(edits?.optJSONObject("counters"), element, label) ?: stored

    companion object {
      fun of(context: Context, widgetId: Int, widget: JSONObject): Target {
        val key = widget.optString("key")
        return Target(
          widgetId = widgetId,
          key = key,
          environmentId = widget.optString("environmentId").takeIf { it.isNotBlank() },
          threadId = widget.optString("threadId").takeIf { it.isNotBlank() },
          edits = T3AndroidHomeWidgetEdits.read(context).optJSONObject(key),
        )
      }
    }
  }
}
