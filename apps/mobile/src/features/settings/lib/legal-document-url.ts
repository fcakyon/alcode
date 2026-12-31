import { LEGAL_URL as DEFAULT_LEGAL_URL } from "@t3tools/shared/legalLinks";
import { isLegalDocumentUrl as matchesDocument } from "@t3tools/client-runtime/legal-document";

function legalUrl(override: string | undefined): string {
  if (!override?.trim()) return DEFAULT_LEGAL_URL;
  try {
    const url = new URL(override);
    if (url.protocol !== "https:" && url.protocol !== "http:") return DEFAULT_LEGAL_URL;
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}/legal`;
  } catch {
    return DEFAULT_LEGAL_URL;
  }
}

export const LEGAL_URL = legalUrl(process.env.EXPO_PUBLIC_MARKETING_SITE_URL);
export const isLegalDocumentUrl = (value: string) => matchesDocument(value, LEGAL_URL);
