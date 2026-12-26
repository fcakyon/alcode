import { mSource } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import {
  commitAuthorSummary,
  commitFullMessage,
  commitMessageBody,
  formatCommitMetadata,
  formatCommitTimestamp,
} from "./pullRequestCommit.ts";

describe("pullRequestCommit", () => {
  it("normalizes commit message bodies while keeping indentation", () => {
    expect(commitMessageBody({})).toBeNull();
    expect(commitMessageBody({ messageBody: "  \r\n\t\n  " })).toBeNull();
    expect(
      commitMessageBody({ messageBody: "\r\n  \r\n  indented line\r\nsecond line  \r\n" }),
    ).toBe("  indented line\nsecond line");
  });

  it("joins headline and body into the full commit message", () => {
    expect(commitFullMessage({ messageHeadline: "feat: add item", messageBody: "  \n" })).toBe(
      "feat: add item",
    );
    expect(
      commitFullMessage({
        messageHeadline: "feat: add item  ",
        messageBody: "\nBody paragraph.\n\n- bullet",
      }),
    ).toBe("feat: add item\n\nBody paragraph.\n\n- bullet");
    expect(commitFullMessage({ messageHeadline: "", messageBody: "Body only" })).toBe("Body only");
  });

  it("deduplicates author names and falls back to logins", () => {
    expect(commitAuthorSummary({})).toBeNull();
    expect(
      commitAuthorSummary({
        authors: [
          { login: "octocat", name: "Octo Cat", avatarUrl: null },
          { login: "octocat-2", name: "Octo Cat", avatarUrl: null },
          { login: "pair", name: "  ", avatarUrl: null },
        ],
      }),
    ).toBe("Octo Cat, pair");
  });

  it("formats valid timestamps and returns null for invalid dates", () => {
    expect(formatCommitTimestamp("not-a-date")).toBeNull();
    const formatted = formatCommitTimestamp("2026-07-05T14:30:00Z");
    expect(formatted).not.toBeNull();
    expect(formatted).toContain("2026");
  });

  it("joins expanded commit metadata", () => {
    const metadata = formatCommitMetadata(
      {
        authors: [{ login: "octocat", name: "Octo Cat", avatarUrl: null }],
        committedDate: "2026-07-05T14:30:00Z",
        changedFiles: 1,
      },
      mSource,
    );
    expect(metadata).toContain("Octo Cat");
    expect(metadata).toContain("2026");
    expect(metadata).toContain("1 file");
  });
});
