// Apart from cliRelease.ts so the hosted landing page loads them without Effect.
export const CLI_RELEASE_REPOSITORY = "fcakyon/alcode";
export const CLI_RELEASES_PAGE_URL = `https://github.com/${CLI_RELEASE_REPOSITORY}/releases`;
/** The newest AlCode release, whose notes open with the installers. */
export const LATEST_RELEASE_PAGE_URL = `${CLI_RELEASES_PAGE_URL}/latest`;
export const IOS_APP_URL = "https://testflight.apple.com/join/RPrt86Cp";
export const ANDROID_APP_URL = `${CLI_RELEASES_PAGE_URL}/download/android-nightly/AlCode-android.apk`;

const INSTALLER = "https://alcode.akyonlabs.com/install";
export const CLI_INSTALL_SCRIPT = `${INSTALLER}.sh`;
export const CLI_INSTALL_COMMAND = `curl -fsSL ${CLI_INSTALL_SCRIPT} | sh`;
export const WINDOWS_INSTALL_COMMAND = `irm ${INSTALLER}.ps1 | iex`;
