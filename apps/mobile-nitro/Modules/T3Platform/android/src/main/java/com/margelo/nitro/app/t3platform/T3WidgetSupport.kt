package com.margelo.nitro.app.t3platform

import android.content.Context
import android.content.res.Configuration
import android.graphics.Color
import android.os.Build
import android.widget.RemoteViews
import org.json.JSONObject

// What the notification card here and the app's Home Screen widgets share.

/** A light and a dark color. Android 12 and later switch between them without a redraw. */
class DayNight(val light: Int, val dark: Int) {
  constructor(light: String, dark: String) : this(Color.parseColor(light), Color.parseColor(dark))

  fun resolve(context: Context): Int {
    val night = (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
      Configuration.UI_MODE_NIGHT_YES
    return if (night) dark else light
  }

  companion object {
    // The iOS widgets' status colors.
    val ACTIVE = DayNight("#0060C0", "#62B0FF")
    val ATTENTION = DayNight("#985200", "#FFB340")
    val SUCCESS = DayNight("#1B7534", "#5FD37A")
    val FAILED = DayNight("#C4261D", "#FF7A70")
  }
}

fun RemoteViews.color(context: Context, id: Int, method: String, color: DayNight) {
  if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
    setColorInt(id, method, color.light, color.dark)
  } else {
    setInt(id, method, color.resolve(context))
  }
}

/** The last snapshot the app published for a widget kind. */
fun widgetSnapshot(context: Context, kind: String): JSONObject? =
  context.getSharedPreferences(T3AndroidWidgetStore.PREFS_NAME, Context.MODE_PRIVATE)
    .getString(kind, null)
    ?.let { runCatching { JSONObject(it) }.getOrNull() }

/** A translated string the app sent with a snapshot. */
fun widgetText(snapshot: JSONObject?, key: String): String? =
  snapshot?.optJSONObject("text")?.optString(key)?.takeIf { it.isNotBlank() }

/** This module is compiled without resources of its own, so the app holds them. */
internal fun resource(context: Context, type: String, name: String): Int =
  context.resources.getIdentifier(name, type, context.packageName)
