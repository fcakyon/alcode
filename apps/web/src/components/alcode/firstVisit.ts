import { DATABASE_NAME } from "~/connection/databaseName";

/**
 * Whether this is the hosted site's front page in a browser that never opened the app, so the
 * landing page can show without it. The app creates its connection database when it first starts.
 */
export async function isFirstHostedVisit(): Promise<boolean> {
  const { VITE_HOSTED_APP_CHANNEL, VITE_T3CODE_RELAY_URL, VITE_CLERK_PUBLISHABLE_KEY } = import.meta
    .env;
  if (!VITE_HOSTED_APP_CHANNEL || !VITE_T3CODE_RELAY_URL || VITE_CLERK_PUBLISHABLE_KEY) {
    return false;
  }
  // Pairing links put their code in the query or the hash.
  if (!/^\/(#[a-z]*)?$/.test(location.pathname + location.search + location.hash)) return false;
  try {
    const databases = await indexedDB.databases();
    return databases.every(({ name }) => name !== DATABASE_NAME);
  } catch {
    // Without a way to tell, the app decides what to show.
    return false;
  }
}
