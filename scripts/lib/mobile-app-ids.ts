export const MOBILE_IDS = { ios: "com.akyonlabs.alcode", android: "com.akyonlabs.t3code" } as const;

export const MOBILE_DEV_IDS = {
  ios: `${MOBILE_IDS.ios}.dev`,
  android: `${MOBILE_IDS.android}.dev`,
} as const;
