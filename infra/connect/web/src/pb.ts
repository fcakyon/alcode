import PocketBase, { type RecordModel } from "pocketbase";
import { createPBAuthClient } from "pocketbase-auth";
import { createPBOAuthClient } from "pocketbase-auth/oauth";
import { useEffect, useState } from "react";

export const pb = new PocketBase(window.location.origin);
export const auth = createPBAuthClient(pb);
export const oauth = createPBOAuthClient(pb, { pbAuth: auth });

/** PocketBase deserializes a new record on each read. Update React only on auth changes. */
export function useUser(): RecordModel | null {
  const [user, setUser] = useState(oauth.currentUser);
  useEffect(() => pb.authStore.onChange(() => setUser(oauth.currentUser()), true), []);
  return user;
}
