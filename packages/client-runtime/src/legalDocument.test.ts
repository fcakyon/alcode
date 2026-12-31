import { describe, expect, it } from "vite-plus/test";

import { isLegalDocumentUrl } from "./legalDocument.ts";

describe("isLegalDocumentUrl", () => {
  it("keeps navigation between legal sections inside the web view", () => {
    expect(isLegalDocumentUrl("https://alcode.akyonlabs.com/legal#security")).toBe(true);
  });
  it.each([
    "https://example.com/legal",
    "https://t3.codes/legal",
    "https://alcode.akyonlabs.com/settings",
  ])("rejects a URL outside the legal-document allowlist: %s", (url) => {
    expect(isLegalDocumentUrl(url)).toBe(false);
  });
});
