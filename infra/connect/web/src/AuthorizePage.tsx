import { OAuthConsentCard } from "pocketbase-auth/oauth";
import { BrandMark } from "./Brand";
import { oauth } from "./pb";

export function AuthorizePage() {
  return (
    <OAuthConsentCard client={oauth} appName="Akyon Connect" appIcon={<BrandMark size={24} />} />
  );
}
