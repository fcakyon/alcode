// oxlint-disable effecttsgo/global-date -- Hermes pins Intl default zone at build time, so re-read it periodically.
import type { PullRequestCommit } from "@t3tools/contracts/pullRequest";
import { normalizeCommitMessageBody } from "@t3tools/source-control-core/shared/commitMessage";
import { msg, part, plural, type M } from "gt-i18n";

const ZONE_RECHECK_MS = 1_000;
let cachedFormatter: { readonly timeZone: string; readonly format: Intl.DateTimeFormat } | null =
  null;
let zoneCheckedAt = 0;

function currentCommitTimestampFormatter(): Intl.DateTimeFormat {
  const now = Date.now();
  if (cachedFormatter && Math.abs(now - zoneCheckedAt) < ZONE_RECHECK_MS) {
    return cachedFormatter.format;
  }
  zoneCheckedAt = now;
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (!cachedFormatter || cachedFormatter.timeZone !== timeZone) {
    cachedFormatter = {
      timeZone,
      format: new Intl.DateTimeFormat(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZone,
      }),
    };
  }
  return cachedFormatter.format;
}

export function commitMessageBody(commit: Pick<PullRequestCommit, "messageBody">): string | null {
  return normalizeCommitMessageBody(commit.messageBody) ?? null;
}

export function commitFullMessage(
  commit: Pick<PullRequestCommit, "messageHeadline" | "messageBody">,
  normalizedBody: string | null = commitMessageBody(commit),
): string {
  const headline = commit.messageHeadline.trimEnd();
  if (normalizedBody === null) return headline;
  return headline === "" ? normalizedBody : `${headline}\n\n${normalizedBody}`;
}

export function commitAuthorSummary(commit: Pick<PullRequestCommit, "authors">): string | null {
  const seen = new Set<string>();
  const labels: Array<string> = [];
  for (const author of commit.authors ?? []) {
    const label = author.name?.trim() || author.login.trim();
    if (label === "" || seen.has(label)) continue;
    seen.add(label);
    labels.push(label);
  }
  return labels.length > 0 ? labels.join(", ") : null;
}

export function formatCommitTimestamp(isoDate: string): string | null {
  const timestamp = Date.parse(isoDate);
  if (Number.isNaN(timestamp)) return null;
  return currentCommitTimestampFormatter().format(timestamp);
}

export function formatCommitMetadata(
  commit: Pick<PullRequestCommit, "authors" | "committedDate" | "changedFiles">,
  resolve: M,
): string {
  return [
    commitAuthorSummary(commit),
    formatCommitTimestamp(commit.committedDate),
    commit.changedFiles === undefined
      ? null
      : resolve(
          msg`${plural(
            { count: commit.changedFiles },
            {
              one: part`${{ count: commit.changedFiles }} file`,
              other: part`${{ count: commit.changedFiles }} files`,
            },
          )}`,
        ),
  ]
    .filter(Boolean)
    .join(" · ");
}
