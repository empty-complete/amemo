// The connection wizard's gate in the shell: small and in the main chunk; the wizard itself loads lazily.
// By itself the wizard opens only when it has a step to offer: a program to connect or cloud access. Otherwise it
// stays closed and is recorded as seen for this version, so a later update that finds something opens it once more.
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useProfileConsent } from "../keeper/profile";
import {
  cloudStep,
  toConnect,
  useCanConnect,
  useCloudAccess,
  useConnectionActions,
  useConnections,
} from "./connections";
import { closeWizard, setWizardShown, useWizardOpen } from "./wizardStore";

const ConnectionWizard = lazy(() =>
  import("./ConnectionWizard").then((m) => ({ default: m.ConnectionWizard })),
);

/** Mounted once in the shell: opens itself when the service says wizard_due and a step exists, or by hand. */
export function ConnectionWizardGate() {
  const can = useCanConnect(true);
  const list = useConnections(can);
  const manual = useWizardOpen();
  const [dismissed, setDismissed] = useState(false);
  const due = !!list.data?.wizard_due && !dismissed;
  const cloud = useCloudAccess(can && due && !manual);
  const consent = useProfileConsent(can && due && !manual);
  const act = useConnectionActions();
  const marked = useRef(false);
  const nothing =
    due &&
    !manual &&
    !!list.data &&
    toConnect(list.data.programs).length === 0 &&
    cloud.data !== undefined &&
    !cloudStep(cloud.data) &&
    !!consent.data &&
    consent.data.epoch !== 0; // 404, or no helper and no own address: no cloud step. A failed check marks nothing
  useEffect(() => {
    if (!nothing || marked.current) return;
    marked.current = true;
    act.finishWizard.mutate({});
  }, [nothing, act.finishWizard]);
  const hidden =
    !can ||
    !list.data ||
    (!manual && (!due || nothing || cloud.isPending || cloud.isError || consent.isPending));
  useEffect(() => {
    setWizardShown(!hidden);
    return () => setWizardShown(false);
  }, [hidden]);
  if (hidden) return null;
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
