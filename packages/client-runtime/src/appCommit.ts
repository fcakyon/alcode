import { CLI_RELEASE_REPOSITORY } from "@t3tools/shared/releasePages";

/** Taps on the version that show the commit. Fewer than the 5 that check for an update. */
export const COMMIT_TAP_COUNT = 3;

export const appCommitUrl = (commit: string): string =>
  `https://github.com/${CLI_RELEASE_REPOSITORY}/commit/${commit}`;
