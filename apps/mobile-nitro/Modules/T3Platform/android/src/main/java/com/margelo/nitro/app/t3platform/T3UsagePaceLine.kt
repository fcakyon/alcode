package com.margelo.nitro.app.t3platform

import android.content.Context
import android.text.format.DateFormat
import java.util.Date
import kotlin.math.roundToInt
import org.json.JSONObject

/**
 * The account furthest behind an even usage pace, when it is used up or more than 5 points behind,
 * as the iOS Live Activity shows it. It comes from the usage widget's snapshot, not the push, so
 * the line names the time it was checked and an expired reading is left out.
 */
internal fun usagePaceLine(context: Context): String? {
  val snapshot = widgetSnapshot(context, "SubscriptionUsage") ?: return null
  val paces = snapshot.optJSONArray("paces") ?: return null
  val now = System.currentTimeMillis()
  // The app sorts the accounts worst first.
  val pace = (0 until paces.length()).mapNotNull { paces.optJSONObject(it) }
    .firstOrNull { it.optLong("expiresAt") > now } ?: return null
  val (period, urgency) = listOf("session", "weekly", "monthly")
    .mapNotNull { key -> pace.optJSONObject(key)?.let { key to urgency(it) } }
    .minByOrNull { it.second } ?: return null
  if (urgency >= -5) return null
  val label = widgetText(snapshot, period) ?: period.replaceFirstChar(Char::uppercase)
  val asOf = (widgetText(snapshot, "asOf") ?: "As of {time}")
    .replace("{time}", DateFormat.getTimeFormat(context).format(Date(pace.optLong("checkedAt"))))
  val remaining = pace.getJSONObject(period).optDouble("remaining", 0.0).roundToInt()
  // The widgets show the margin beside a meter. Alone it would read as a mystery number.
  val left = (widgetText(snapshot, "windowPercentLeft") ?: "{window} · {remaining}% left")
    .replace("{window}", label).replace("{remaining}", "$remaining")
  return listOf(pace.optString("label"), pace.optString("scope"), left, asOf)
    .filter { it.isNotBlank() }.joinToString(" · ")
}

/** Lower comes first, as `urgency` in packages/client-runtime/src/usagePaces.ts. */
private fun urgency(window: JSONObject): Double =
  window.optDouble("margin").takeUnless { it.isNaN() }
    ?: if (window.optDouble("remaining", 0.0) <= 0) -100.0 else 101.0
