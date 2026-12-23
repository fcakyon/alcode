import type { AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useImageAssetUrlState } from "../../state/assets.ts";
import { Markdown, type MarkdownProps } from "./Markdown.tsx";
import { rewriteInlineMarkdownImageUrls } from "./markdownDocument.ts";

export interface InlineAssetEntry {
  readonly href: string;
  readonly resource: AssetResource;
  readonly srcFragment: string;
}

/** Resolves one inline/nested image URL inside a list, blockquote, or table for T3MarkdownView. */
function InlineImageAssetResolver(props: {
  readonly environmentId: EnvironmentId;
  readonly href: string;
  readonly resource: AssetResource;
  readonly srcFragment: string;
  readonly onResolved: (href: string, signedUrl: string | null) => void;
}) {
  const state = useImageAssetUrlState(props.environmentId, props.resource);
  const signedUrl = state._tag === "Success" ? state.url + props.srcFragment : null;
  const { href, onResolved } = props;
  useEffect(() => {
    onResolved(href, signedUrl);
  }, [href, onResolved, signedUrl]);
  return null;
}

/**
 * Markdown whose images inside lists, blockquotes, or tables need a signed server URL. The native
 * view downloads those itself, so their destinations are rewritten before it gets the text, and the
 * callbacks get the destination the author wrote back.
 */
export function InlineResolvedMarkdown(
  props: Omit<MarkdownProps, "onImagePress"> & {
    readonly onImagePress?: (url: string, signed: boolean) => void;
    readonly environmentId: EnvironmentId;
    readonly inlineAssets: ReadonlyArray<InlineAssetEntry>;
  },
) {
  const { environmentId, inlineAssets, onImagePress, renderImage, ...markdown } = props;
  const [signedByHref, setSignedByHref] = useState<ReadonlyMap<string, string>>(() => new Map());
  const onResolved = useCallback((href: string, signedUrl: string | null) => {
    setSignedByHref((prev) => {
      if (signedUrl === null) {
        if (!prev.has(href)) return prev;
        const next = new Map(prev);
        next.delete(href);
        return next;
      }
      if (prev.get(href) === signedUrl) return prev;
      const next = new Map(prev);
      next.set(href, signedUrl);
      return next;
    });
  }, []);

  const rewrittenText = useMemo(
    () => rewriteInlineMarkdownImageUrls(props.text, signedByHref),
    [props.text, signedByHref],
  );
  const hrefBySigned = useMemo(
    () => new Map([...signedByHref].map(([href, signed]) => [signed, href])),
    [signedByHref],
  );
  const pressImage = useMemo(
    () =>
      onImagePress &&
      ((url: string) => onImagePress(hrefBySigned.get(url) ?? url, hrefBySigned.has(url))),
    [onImagePress, hrefBySigned],
  );
  // The same image can also stand on its own line, where the caller draws it.
  const drawImage = useMemo<MarkdownProps["renderImage"]>(
    () =>
      renderImage &&
      ((image, index) =>
        renderImage({ ...image, url: hrefBySigned.get(image.url) ?? image.url }, index)),
    [renderImage, hrefBySigned],
  );

  return (
    <>
      {inlineAssets.map((entry) => (
        <InlineImageAssetResolver
          key={entry.href}
          environmentId={environmentId}
          href={entry.href}
          resource={entry.resource}
          srcFragment={entry.srcFragment}
          onResolved={onResolved}
        />
      ))}
      <Markdown
        {...markdown}
        text={rewrittenText}
        onImagePress={pressImage}
        renderImage={drawImage}
      />
    </>
  );
}
