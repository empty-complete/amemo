// «Агенты» в строке кристалла: окно грузится отдельным куском, когда его открыли.
import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { IconButton } from "../../ui/IconButton";
import { Leaving } from "../../ui/Leaving";
import "./i18n/load";

const AgentsWindow = lazy(() => import("./CrystalAgents"));

type Named = { id: string; name: string };

/** The window itself, for a row that opens it from its menu. */
export function Agents({ of, open, onClose }: { of: Named; open: boolean; onClose: () => void }) {
  return (
    <Leaving>
      {open && (
        <Suspense fallback={null}>
          <AgentsWindow id={of.id} name={of.name} onClose={onClose} />
        </Suspense>
      )}
    </Leaving>
  );
}

export function AgentsButton({ of }: { of: Named }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <IconButton icon="agent" label={t("rights.agents")} onPress={() => setOpen(true)} />
      <Agents of={of} open={open} onClose={() => setOpen(false)} />
    </>
  );
}
