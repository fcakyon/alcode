import PocketBase, { type RecordModel } from "pocketbase";
import { createPBAuthClient } from "pocketbase-auth";
import { createPBOAuthClient } from "pocketbase-auth/oauth";
import { useSyncExternalStore } from "react";

export const pb = new PocketBase(window.location.origin);
export const auth = createPBAuthClient(pb);
export const oauth = createPBOAuthClient(pb, { pbAuth: auth });

const subscribe = (onChange: () => void) => pb.authStore.onChange(onChange);
const snapshot = () => oauth.currentUser();

/** useUser returns the signed-in PocketBase record and re-renders on sign-in and sign-out. */
export const useUser = (): RecordModel | null => useSyncExternalStore(subscribe, snapshot);
