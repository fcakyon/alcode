declare module "virtual:provider-marks" {
  import type { ProviderIcon } from "@t3tools/provider-core/client";

  const marks: ReadonlyArray<{ readonly label: string; readonly icon: ProviderIcon }>;
  export default marks;
}
