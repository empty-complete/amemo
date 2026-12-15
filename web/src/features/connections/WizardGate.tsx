// The connection wizard's gate in the shell: small and in the main chunk; the wizard itself loads lazily.
import { lazy, Suspense, useState } from "react";
import { useCanConnect, useConnections } from "./connections";
import { closeWizard, useWizardOpen } from "./wizardStore";

const ConnectionWizard = lazy(() =>
  import("./ConnectionWizard").then((m) => ({ default: m.ConnectionWizard })),
);

/** Mounted once in the shell: opens itself when the service says wizard_due, or by hand. */
export function ConnectionWizardGate() {
  const can = useCanConnect(true);
  const list = useConnections(can);
  const manual = useWizardOpen();
  const [dismissed, setDismissed] = useState(false);
  const due = !!list.data?.wizard_due && !dismissed;
  if (!can || !list.data || !(due || manual)) return null;
  return (
    <Suspense fallback={null}>
      <ConnectionWizard
        onClose={() => {
          setDismissed(true);
          closeWizard();
        }}
      />
    </Suspense>
  );
}
