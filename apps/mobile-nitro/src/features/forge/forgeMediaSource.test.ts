import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";
import {
  forgeGalleryIndex,
  forgeInlineAssets,
  forgeMediaSource,
  forgeMediaUri,
} from "./forgeMediaSource.ts";

describe("forgeMediaSource", () => {
  it("falls back to direct URL when unproxied or when server signing fails", () => {
    const location = {
      environmentId: EnvironmentId.make("env-1"),
      cwd: "/repo",
      repository: "owner/repo",
    };
    expect(forgeMediaSource("https://example.com/pic.png", location)).toEqual({
      url: "https://example.com/pic.png",
    });

    expect(forgeMediaUri("https://example.com/pic.png", true, { _tag: "Failure" }, true)).toEqual({
      uri: "https://example.com/pic.png",
      proxied: false,
      unavailable: false,
    });
    // The server is away: private media has to wait for it.
    expect(forgeMediaUri("https://example.com/pic.png", true, { _tag: "Failure" }, false)).toEqual({
      uri: null,
      proxied: true,
      unavailable: false,
    });

    expect(
      forgeMediaUri(
        "https://github.com/user-attachments/assets/abc",
        true,
        {
          _tag: "Success",
          url: "https://env/signed/abc",
          expiresAt: 1_700_000_000_000,
          imageDimensions: undefined,
        },
        false,
      ),
    ).toEqual({
      uri: "https://env/signed/abc",
      proxied: true,
      unavailable: false,
    });
  });

  it("loads protocol-relative forge media over https", () => {
    const location = { environmentId: EnvironmentId.make("env-1"), cwd: "/repo" };
    const url = "//github.com/user-attachments/assets/abc";
    const source = forgeMediaSource(url, location);
    expect("resource" in source).toBe(true);
    expect(source).toEqual(forgeMediaSource(`https:${url}`, location));
    expect(forgeMediaUri(url, false, { _tag: "Failure" }, false).uri).toBe(`https:${url}`);

    expect(forgeMediaSource("///repo/pic.png", location)).toEqual({ url: "///repo/pic.png" });
    expect(forgeMediaUri("///repo/pic.png", false, { _tag: "Failure" }, false).uri).toBe(
      "///repo/pic.png",
    );
  });

  it("opens a tapped image that is not a gallery page on its own", () => {
    const first = "https://github.com/user-attachments/assets/first";
    const second = "https://github.com/user-attachments/assets/second";
    const gallery = {
      items: [{ title: "first" }, { title: "second" }],
      indexByUrl: new Map([
        [first, 0],
        [second, 1],
      ]),
    };
    expect(forgeGalleryIndex(gallery, second)).toBe(1);
    expect(forgeGalleryIndex(gallery, "https://example.com/inline.png")).toBeUndefined();
    expect(forgeGalleryIndex({ ...gallery, items: [{ title: "first" }] }, first)).toBeUndefined();
  });

  it("authorizes the private images a table draws, not the ones drawn on their own line", () => {
    const location = {
      environmentId: EnvironmentId.make("env-1"),
      cwd: "/repo",
      repository: "owner/repo",
    };
    const asset = (id: string) => `https://github.com/user-attachments/assets/${id}`;
    const text = [
      `![Alone](${asset("alone")})`,
      "",
      "| Before | After |",
      "| --- | --- |",
      `| ![Before](${asset("before")}) | [![After](${asset("after")})](https://example.com) |`,
      `| ![Before](${asset("before")}) | ![Badge](https://img.shields.io/badge/a-b-green.svg) |`,
      "| ![File](/owner/repo/raw/main/shot.png) | |",
    ].join("\n");
    const resolveUrl = (url: string) => (url.startsWith("/") ? `https://github.com${url}` : url);
    const assets = forgeInlineAssets(text, location, resolveUrl, true);
    expect(
      assets.map(({ href, resource }) => [href, "url" in resource ? resource.url : null]),
    ).toEqual([
      [asset("before"), asset("before")],
      [asset("after"), asset("after")],
      [
        "/owner/repo/raw/main/shot.png",
        "https://raw.githubusercontent.com/owner/repo/main/shot.png",
      ],
    ]);
    expect(
      forgeInlineAssets(text, location, resolveUrl, false).map(({ href }) => href),
    ).not.toContain(asset("after"));
  });
});
