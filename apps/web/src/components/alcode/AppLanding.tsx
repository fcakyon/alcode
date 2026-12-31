import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Link } from "@tanstack/react-router";
import { T } from "gt-react";
import { useState } from "react";

import { useCloudAuth } from "~/cloud/cloudAuth";
import { CloudEnvironmentConnectRows } from "../cloud/CloudEnvironmentConnectList";
import { HostedLanding, type HostedLandingProps } from "./HostedLanding";

const SettingsLink: HostedLandingProps["SettingsLink"] = (props) => (
  <Link to="/settings/connections" {...props} />
);

function Computers() {
  // The connection runtime adds compatible computers by itself, which unmounts this page.
  // A checkbox adds one it left out: a computer removed on this device earlier.
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<EnvironmentId>>(() => new Set());
  return (
    <CloudEnvironmentConnectRows
      primaryEnvironmentId={null}
      savedEnvironments={[]}
      refreshWhileEmpty
      selection={{
        selectedIds,
        onChange: (environmentId, selected) =>
          setSelectedIds((current) => {
            const next = new Set(current);
            if (selected) next.add(environmentId);
            else next.delete(environmentId);
            return next;
          }),
      }}
      empty={
        <p className="text-muted-foreground">
          <T>Waiting for your computer…</T>
        </p>
      }
    />
  );
}

/** The landing page inside the running app, with the live account and its computers. */
export default function AppLanding() {
  return (
    <HostedLanding auth={useCloudAuth()} computers={<Computers />} SettingsLink={SettingsLink} />
  );
}
