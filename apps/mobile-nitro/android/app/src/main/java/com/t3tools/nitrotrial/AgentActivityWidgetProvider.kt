package com.t3tools.nitrotrial

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.os.Bundle
import android.util.SizeF
import android.view.View
import android.widget.RemoteViews
import com.margelo.nitro.app.t3platform.ActivityPhase
import com.margelo.nitro.app.t3platform.DayNight
import com.margelo.nitro.app.t3platform.widgetSnapshot
import com.margelo.nitro.app.t3platform.widgetText
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant

class AgentActivityWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(
    context: Context,
    appWidgetManager: AppWidgetManager,
    appWidgetIds: IntArray,
  ) {
    for (widgetId in appWidgetIds) {
      updateWidget(context, appWidgetManager, widgetId)
    }
  }

  override fun onAppWidgetOptionsChanged(
    context: Context,
    appWidgetManager: AppWidgetManager,
    appWidgetId: Int,
    newOptions: Bundle,
  ) = updateWidget(context, appWidgetManager, appWidgetId)

  private fun updateWidget(
    context: Context,
    manager: AppWidgetManager,
    widgetId: Int,
  ) {
    val payload = widgetSnapshot(context, "AgentActivity")
    val views = responsiveViews(manager, widgetId) { draw(context, payload, widgetId, it) }
    manager.updateAppWidget(widgetId, views)
  }

  private fun draw(context: Context, payload: JSONObject?, widgetId: Int, size: SizeF): RemoteViews {
    val views = RemoteViews(context.packageName, R.layout.widget_agent_activity)
    val palette = WidgetPalette(null)
    views.tint(context, R.id.activity_widget_background, palette.background)
    val small = size.width < SMALL_WIDTH_DP

    val textObj = payload?.optJSONObject("text")
    fun text(key: String) = widgetText(payload, key)
    fun counted(table: String, count: Int) =
      textObj?.optJSONObject(table)?.optString("$count")?.takeIf { it.isNotBlank() }
    val outOfDateLabel = text("outOfDate") ?: "Out of date"
    val updatedMs = payload?.optString("updatedAt")?.let {
      runCatching { Instant.parse(it).toEpochMilli() }.getOrNull()
    }
    val stale = updatedMs != null && System.currentTimeMillis() - updatedMs >= STALE_AFTER_MS

    val activitiesArr = payload?.optJSONArray("activities") ?: JSONArray()
    val rows = ArrayList<Row>()
    for (i in 0 until activitiesArr.length()) {
      val obj = activitiesArr.optJSONObject(i) ?: continue
      val rawPhase = obj.optString("phase", "running")
      val isTerminal = rawPhase == "completed" || rawPhase == "failed"
      rows.add(
        Row(
          threadTitle = obj.optString("threadTitle", ""),
          projectTitle = obj.optString("projectTitle", ""),
          phase = if (stale && !isTerminal) "stale" else rawPhase,
          status = if (stale && !isTerminal) outOfDateLabel else obj.optString("status", ""),
          deepLink = obj.optString("deepLink", "/"),
        ),
      )
    }
    rows.sortBy { phasePriority(it.phase) }

    val attentionCount = rows.count {
      it.phase == "waiting_for_approval" || it.phase == "waiting_for_input"
    }
    val workingCount = rows.count { it.phase == "running" || it.phase == "starting" }
    val activeCount = payload?.optInt("activeCount", workingCount) ?: workingCount

    val summary = when {
      attentionCount > 0 -> counted(if (small) "needYou" else "needAttention", attentionCount)
        ?: "$attentionCount need${if (attentionCount == 1) "s" else ""} ${if (small) "you" else "attention"}"
      workingCount > 0 -> counted("active", activeCount) ?: "$activeCount active"
      rows.any { it.phase == "stale" } -> outOfDateLabel
      rows.any { it.phase == "failed" } -> text("failed") ?: "Failed"
      rows.isNotEmpty() -> text("done") ?: "Done"
      else -> ""
    }
    views.text(
      context,
      R.id.activity_widget_summary,
      summary,
      rows.firstOrNull()?.let { phaseColor(it.phase, palette) } ?: palette.foreground,
    )

    views.removeAllViews(R.id.activity_widget_rows)
    val content = contentSize(size)
    var room = content.height - HEADER_DP
    val stacked = lineHeight(context, 13f) + lineHeight(context, 11f) + 8
    // Two threads leave room for the project on its own line. A narrow widget has no other place.
    val detailed = small || (rows.size <= 2 && rows.size * stacked <= room)
    for ((index, row) in rows.withIndex()) {
      room -= when {
        small -> textHeight(context, row.threadTitle, 13f, content.width - ICON_DP, 2) +
          lineHeight(context, 11f) + 8
        detailed -> stacked
        else -> lineHeight(context, 13f) + 6
      }
      if (index > 0 && room < 0) break
      views.addView(R.id.activity_widget_rows, rowView(context, row, widgetId, detailed, small, palette))
    }
    views.setViewVisibility(
      R.id.activity_widget_empty,
      if (rows.isEmpty()) View.VISIBLE else View.GONE,
    )
    val empty = if (payload == null) {
      "Open T3 Code to load agent activity"
    } else {
      payload.optString("subtitle").takeIf { it.isNotBlank() } ?: text("noActiveAgents")
        ?: "No active agents"
    }
    views.text(context, R.id.activity_widget_empty, empty, palette.secondary)

    val targetUrl = rows.firstOrNull()?.let { appUrl(it.deepLink) } ?: "t3nitro://"
    views.setOnClickPendingIntent(
      R.id.activity_widget_root,
      openApp(context, widgetId + 10_000, targetUrl),
    )
    return views
  }

  private fun rowView(
    context: Context,
    row: Row,
    widgetId: Int,
    detailed: Boolean,
    small: Boolean,
    palette: WidgetPalette,
  ): RemoteViews {
    val view = RemoteViews(
      context.packageName,
      if (detailed) R.layout.widget_agent_activity_row_stacked else R.layout.widget_agent_activity_row,
    )
    val color = phaseColor(row.phase, palette)
    view.setImageViewResource(R.id.activity_row_icon, activityPhase(row.phase).iconRes(context))
    view.tint(context, R.id.activity_row_icon, color)
    view.text(context, R.id.activity_row_title, row.threadTitle, palette.foreground)
    if (small) {
      view.setInt(R.id.activity_row_title, "setMaxLines", 2)
      view.setViewVisibility(R.id.activity_row_status_inline, View.VISIBLE)
      view.setViewVisibility(R.id.activity_row_status, View.GONE)
    }
    val project = if (small && row.projectTitle.isNotBlank()) " · ${row.projectTitle}" else row.projectTitle
    view.text(context, R.id.activity_row_project, project, palette.secondary)
    view.text(
      context, if (small) R.id.activity_row_status_inline else R.id.activity_row_status, row.status, color,
    )
    // The root intent covers the whole widget, so each row opens its own thread.
    appUrl(row.deepLink)?.let {
      view.setOnClickPendingIntent(R.id.activity_row_root, openApp(context, widgetId + 10_000, it))
    }
    return view
  }

  private data class Row(
    val threadTitle: String,
    val projectTitle: String,
    val phase: String,
    val status: String,
    val deepLink: String,
  )

  private fun phasePriority(phase: String): Int = when (phase) {
    "waiting_for_approval", "waiting_for_input" -> 0
    "failed" -> 1
    "running", "starting" -> 2
    else -> 3
  }

  private fun phaseColor(phase: String, palette: WidgetPalette): DayNight =
    if (phase == "stale") palette.secondary else activityPhase(phase).color

  private fun activityPhase(key: String) = ActivityPhase.forKey(key) ?: ActivityPhase.RUNNING

  companion object {
    private const val STALE_AFTER_MS = 10 * 60 * 1000L
    private const val HEADER_DP = 23f
    private const val ICON_DP = 24f
  }
}
