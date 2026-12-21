// oxlint-disable effecttsgo/node-builtin-import -- lstat proves no managed component is a link.
import type * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

export type AntigravityManagedPathState =
  | { readonly kind: "present"; readonly path: string; readonly info: NodeFS.Stats }
  | { readonly kind: "absent" }
  | { readonly kind: "unreadable" };

/**
 * Proves a native runtime entry is at its literal path below the canonical profile: every
 * component exists with the expected type and none is a link. A link could point at another
 * child's transcript or another session's database under the same profile.
 */
export async function antigravityManagedPathState(
  profileRoot: string,
  segments: ReadonlyArray<string>,
  kind: "file" | "directory",
): Promise<AntigravityManagedPathState> {
  let current = profileRoot;
  let info: NodeFS.Stats | undefined;
  for (const [index, segment] of segments.entries()) {
    const parent = current;
    const parentInfo = info;
    current = NodePath.join(current, segment);
    try {
      info = await NodeFSP.lstat(current);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
        return { kind: "unreadable" };
      }
      if (parentInfo !== undefined) {
        const checkedParent = await NodeFSP.lstat(parent).catch(() => undefined);
        if (
          checkedParent === undefined ||
          checkedParent.isSymbolicLink() ||
          !checkedParent.isDirectory() ||
          checkedParent.dev !== parentInfo.dev ||
          checkedParent.ino !== parentInfo.ino
        ) {
          return { kind: "unreadable" };
        }
      }
      if ((await NodeFSP.realpath(parent).catch(() => undefined)) !== parent) {
        return { kind: "unreadable" };
      }
      return { kind: "absent" };
    }
    const expectFile = kind === "file" && index === segments.length - 1;
    if (info.isSymbolicLink() || (expectFile ? !info.isFile() : !info.isDirectory())) {
      return { kind: "unreadable" };
    }
  }
  if (info === undefined) return { kind: "unreadable" };
  return (await NodeFSP.realpath(current).catch(() => undefined)) === current
    ? { kind: "present", path: current, info }
    : { kind: "unreadable" };
}

export async function antigravityManagedPath(
  profileRoot: string,
  segments: ReadonlyArray<string>,
  kind: "file" | "directory",
): Promise<{ readonly path: string; readonly info: NodeFS.Stats } | undefined> {
  const state = await antigravityManagedPathState(profileRoot, segments, kind);
  return state.kind === "present" ? { path: state.path, info: state.info } : undefined;
}

export const antigravityProfileRoot = (profileDirectory: string) =>
  NodeFSP.realpath(profileDirectory).catch(() => undefined);
