declare const __AKYON_RELAY_URL__: string;

/** The Akyon Connect issuer and relay. Its root page manages the account. */
export const RELAY_URL =
  typeof __AKYON_RELAY_URL__ === "undefined"
    ? "https://connect.akyonlabs.com"
    : __AKYON_RELAY_URL__;
