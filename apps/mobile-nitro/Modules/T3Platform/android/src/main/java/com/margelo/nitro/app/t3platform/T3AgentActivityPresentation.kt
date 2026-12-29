package com.margelo.nitro.app.t3platform

import android.content.Context
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.text.style.StyleSpan
import androidx.core.app.NotificationCompat

internal data class ActivityRow(val status: String, val title: String, val project: String) {
  val working get() = ActivityPhase.forStatus(status)?.working == true
}

internal enum class ActivityPhase(
  val status: String,
  val heading: String,
  val chip: String,
  val lightColorHex: String,
  val darkColorHex: String,
) {
  STARTING("Connecting", "Starting", "Working", "#0284C7", "#7DD3FC"),
  RUNNING("Working", "Working", "Working", "#0284C7", "#7DD3FC"),
  APPROVAL("Approval", "Approval needed", "Approve", "#D97706", "#FCD34D"),
  INPUT("Input", "Question for you", "Answer", "#4F46E5", "#A5B4FC"),
  STALE("Waiting", "Waiting for an update", "Waiting", "#64748B", "#94A3B8"),
  COMPLETED("Done", "Finished", "Done", "#059669", "#6EE7B7"),
  FAILED("Failed", "Failed", "Failed", "#DC2626", "#FCA5A5");

  val needsUser get() = this == APPROVAL || this == INPUT
  val finished get() = this == COMPLETED || this == FAILED
  val working get() = this == STARTING || this == RUNNING

  fun colorFor(context: Context): Int {
    val night = (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
      Configuration.UI_MODE_NIGHT_YES
    return Color.parseColor(if (night) darkColorHex else lightColorHex)
  }

  companion object {
    fun forStatus(status: String) = entries.firstOrNull { it.status == status }
  }
}

/** The relay orders rows and their deep link together; never reorder them in the client. */
internal fun activityRows(data: Map<String, String>) = (0..4).mapNotNull {
  val parts = data["activity_line_$it"]?.split('\t', limit = 3) ?: return@mapNotNull null
  if (parts.size != 3 || parts[1].isBlank()) {
    null
  } else {
    ActivityRow(parts[0].take(40), parts[1].take(120), parts[2].take(120))
  }
}

internal fun activityPhase(data: Map<String, String>, rows: List<ActivityRow>): ActivityPhase? =
  when (data["activity_phase"]?.takeIf { it.isNotBlank() }) {
    "starting" -> ActivityPhase.STARTING
    "running" -> ActivityPhase.RUNNING
    "waiting_for_approval" -> ActivityPhase.APPROVAL
    "waiting_for_input" -> ActivityPhase.INPUT
    "stale" -> ActivityPhase.STALE
    "completed" -> ActivityPhase.COMPLETED
    "failed" -> ActivityPhase.FAILED
    else -> rows.firstOrNull()?.let { ActivityPhase.forStatus(it.status) }
  }

private const val OUT_OF_DATE = "Out of date"

/** Whether the host must keep reporting for this card to stay true. Waiting threads send nothing. */
internal fun hasWorkingRow(data: Map<String, String>) = activityRows(data).any { it.working }

/** `stale` means the host went quiet: working rows read as out of date, the rest stand. */
internal class ActivityPresentation(
  data: Map<String, String>,
  private val active: Boolean,
  private val stale: Boolean = false,
) {
  private val reported = activityRows(data)
  private val rows = reported.map {
    if (stale && it.working) it.copy(status = OUT_OF_DATE) else it
  }
  private val hero = rows.firstOrNull()
  val phase = activityPhase(data, reported)
    ?.let { if (stale && it.working) ActivityPhase.STALE else it }
  private val activeCount = data["activity_active_count"]?.toIntOrNull()?.coerceAtLeast(0)
    ?: rows.count { ActivityPhase.forStatus(it.status)?.finished != true }
  private val attentionCount = data["activity_attention_count"]?.toIntOrNull()?.coerceAtLeast(0)
    ?: rows.count { ActivityPhase.forStatus(it.status)?.needsUser == true }
  private val failedCount = rows.count { it.status == ActivityPhase.FAILED.status }
  val threadCount =
    activeCount + rows.count { ActivityPhase.forStatus(it.status)?.finished == true }
  private val singleProject = rows.map { it.project }.distinct().size == 1
  private val legacyBody = (0..4).mapNotNull { data["activity_line_$it"]?.take(300) }
    .takeIf { it.isNotEmpty() }?.joinToString("\n")
    ?: data["activity_body"].orEmpty().take(240)

  val summary = when {
    hero == null -> data["activity_title"]?.takeIf { it.isNotBlank() }?.take(120)
      ?: "Agent activity"
    rows.size == 1 -> hero.title
    attentionCount == 1 -> "1 needs you"
    attentionCount > 1 -> "$attentionCount need you"
    stale && phase == ActivityPhase.STALE -> OUT_OF_DATE
    activeCount > 0 && failedCount > 0 -> "$failedCount failed"
    activeCount > 0 -> "$activeCount working"
    failedCount > 0 -> "Finished, $failedCount failed"
    else -> "All finished"
  }

  val chip = when {
    !active -> if (phase == ActivityPhase.FAILED) "Failed" else "Done"
    phase == null -> data["activity_chip"]?.takeIf { it.isNotBlank() }?.take(7) ?: "Active"
    phase == ActivityPhase.RUNNING && activeCount > 1 ->
      "${if (activeCount > 9) "9+" else activeCount} live"
    else -> phase.chip
  }

  val action = if (active) "Open" else null

  fun applyTo(builder: NotificationCompat.Builder, context: Context) {
    val tint = phase?.colorFor(context)
    if (tint != null) builder.setColor(tint)
    val tintedSummary = tint != null && rows.size > 1 && phase?.working != true
    builder.setContentTitle(if (tintedSummary) tinted(summary, tint!!) else summary)
    if (rows.size > 1) {
      builder.setSubText(
        listOfNotNull(
          hero!!.project.takeIf { singleProject && it.isNotBlank() },
          if (activeCount > 0 && !stale) "$activeCount active" else "$threadCount threads",
        ).joinToString(" · "),
      )
    }
    val body = body(context)
    val lineBreak = body.indexOf('\n')
    val firstLine = if (lineBreak >= 0) body.subSequence(0, lineBreak) else body
    builder.setContentText(firstLine).setStyle(NotificationCompat.BigTextStyle().bigText(body))
    builder.setShowWhen(false).setUsesChronometer(false)
  }

  private fun body(context: Context): CharSequence = when {
    hero == null -> legacyBody
    rows.size == 1 -> statusLine(context, hero.copy(title = hero.project), "")
    else -> SpannableStringBuilder().apply {
      rows.forEachIndexed { index, row ->
        if (index > 0) append("\n")
        append(statusLine(context, row, row.project.takeUnless { singleProject }.orEmpty()))
      }
    }
  }

  private fun statusLine(context: Context, row: ActivityRow, trailing: String): CharSequence =
    SpannableStringBuilder().apply {
      val status = ActivityPhase.forStatus(row.status)
      val color = (status ?: ActivityPhase.STALE).colorFor(context)
      append(tinted(row.status, color, bold = true))
      append(" · ").append(row.title)
      if (trailing.isNotBlank()) {
        val start = length
        append(" · ").append(trailing)
        setSpan(
          ForegroundColorSpan(ActivityPhase.STALE.colorFor(context)),
          start,
          length,
          Spanned.SPAN_EXCLUSIVE_EXCLUSIVE,
        )
      }
    }

  private fun tinted(text: String, color: Int, bold: Boolean = false) =
    SpannableStringBuilder(text).apply {
      setSpan(ForegroundColorSpan(color), 0, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      if (bold) setSpan(StyleSpan(Typeface.BOLD), 0, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }
}
