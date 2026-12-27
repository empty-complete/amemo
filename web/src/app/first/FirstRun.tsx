// The first launch of the own amemo: «Ваша Pass Card», then the step of programs (ConnectionWizardGate) as before.
// Small and in the main chunk; the card step loads lazily. GET /identity says whether the card is due: a new person,
// or one who worked with 0.1.0a19 and has no key yet, sees it once. A person with a key, a member in the browser of
// a team server and a service that does not answer go straight on.
import { useQuery } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { type ComponentType, lazy, Suspense, useEffect, useLayoutEffect, useState } from "react";
import { useAuthNeeded } from "../../api/auth";
import { api, data } from "../../api/client";
import { q } from "../../api/queries";
import { ConnectionWizardGate } from "../../features/connections/WizardGate";
import { editorUnsaved } from "../../features/write/drafts";
import { Leaving } from "../../ui/Leaving";
import { setFirstShown } from "./shown";

type StepProps = { onDone: () => void };
/** The step did not load (an old page after an update): nobody is held up, it comes at the next start. */
function Skip({ onDone }: StepProps) {
  useEffect(onDone, [onDone]);
  return null;
}
const CardStep = lazy<ComponentType<StepProps>>(() =>
  import("./CardStep").then(
    (m) => ({ default: m.CardStep }),
    () => ({ default: Skip }),
  ),
);

export function FirstRun() {
  // like the gate behind it: reads the session others loaded and never asks for it itself
  const { data: session } = useQuery({ ...q.session(), enabled: false });
  const own = !!session?.local && session.agent.startsWith("person:") && !!session.owner && !session.role;
  const [stage, setStage] = useState<"ask" | "card" | "done">("ask");
  const me = useQuery({
    queryKey: ["identity"],
    queryFn: async () => data(await api.GET("/identity")),
    retry: false,
    enabled: own && stage === "ask",
  });
  const step = me.data?.card_step;
  const due = step === "due" || step === "cannot";
  // a sign-in and a text nobody saved come first; the text is looked at again on every page
  const signIn = useAuthNeeded();
  useRouterState({ select: (s) => s.location.href });
  // decided once: with the key made card_step is «passed» already, and the step still shows the signed card
  if (own && stage === "ask") {
    if (me.isError || (me.data && !due)) setStage("done");
    else if (due && !signIn && !editorUnsaved()) setStage("card");
  }
  const passed = !own || stage === "done";

  // before the paint: a window that opens by itself in the same moment is never seen
  useLayoutEffect(() => {
    setFirstShown(!passed);
    return () => setFirstShown(false);
  }, [passed]);

  return (
    <>
      <Leaving>
        {stage === "card" && (
          <Suspense fallback={null}>
            <CardStep onDone={() => setStage("done")} />
          </Suspense>
        )}
      </Leaving>
      {passed && <ConnectionWizardGate />}
    </>
  );
}
