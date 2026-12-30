package com.margelo.nitro.app.t3platform

import android.app.NotificationManager
import android.content.Context
import android.os.Build
import android.view.View
import android.widget.RemoteViews

/** Live Updates take only the system's own layouts. Everywhere else the card can look like the widget. */
internal fun canStyleActivityCard(context: Context) = Build.VERSION.SDK_INT < 36 ||
  !context.getSystemService(NotificationManager::class.java).canPostPromotedNotifications()

/** The expanded card: a row per thread with its icon and color, a summary of several, and the usage line. */
internal fun activityCard(
  context: Context,
  summary: String,
  phase: ActivityPhase?,
  rows: List<ActivityRow>,
  usage: String?,
): RemoteViews {
  fun id(name: String) = resource(context, "id", name)
  val card = RemoteViews(context.packageName, resource(context, "layout", "agent_activity_card"))
  card.setTextViewText(id("activity_card_summary"), summary)
  // The summary of a single thread is its title, which its row already shows.
  card.setViewVisibility(id("activity_card_summary"), if (rows.size > 1) View.VISIBLE else View.GONE)
  if (phase != null) card.color(context, id("activity_card_summary"), "setTextColor", phase.color)
  for (row in rows) {
    val rowPhase = ActivityPhase.forStatus(row.status) ?: ActivityPhase.STALE
    val view = RemoteViews(context.packageName, resource(context, "layout", "agent_activity_card_row"))
    view.setImageViewResource(id("activity_card_icon"), rowPhase.iconRes(context))
    view.color(context, id("activity_card_icon"), "setColorFilter", rowPhase.color)
    view.setTextViewText(id("activity_card_title"), row.title)
    view.setTextViewText(id("activity_card_project"), row.project)
    view.setTextViewText(id("activity_card_status"), row.status)
    view.color(context, id("activity_card_status"), "setTextColor", rowPhase.color)
    card.addView(id("activity_card_rows"), view)
  }
  card.setTextViewText(id("activity_card_usage"), usage.orEmpty())
  card.setViewVisibility(id("activity_card_usage"), if (usage == null) View.GONE else View.VISIBLE)
  return card
}
