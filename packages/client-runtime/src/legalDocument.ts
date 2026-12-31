import { LEGAL_URL } from "@t3tools/shared/legalLinks";

export function isLegalDocumentUrl(value: string, documentUrl = LEGAL_URL): boolean {
  try {
    const url = new URL(value);
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}` === documentUrl;
  } catch {
    return false;
  }
}
