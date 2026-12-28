// The button and the window share a name. The window loads when opened.
import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { IconButton } from "../../ui/IconButton";
import { Leaving } from "../../ui/Leaving";
import type { Crystal } from "../crystals/choice";

const KindsDialog = lazy(() => import("./KindsDialog"));

/** Кто меняет виды: человек в своём кристалле, в подключённом — администратор. */
export const mayEditKinds = (crystal: Crystal, person: boolean) =>
  person && (!crystal.remote || crystal.remote.role === "admin");

export function KindsButton({ crystal, person }: { crystal: Crystal; person: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <IconButton icon="tag" label={t("teamwork.kinds.title")} onPress={() => setOpen(true)} />
      <Leaving>
        {open && (
          <Suspense fallback={null}>
            <KindsDialog
              crystal={crystal}
              editable={mayEditKinds(crystal, person)}
              onClose={() => setOpen(false)}
            />
          </Suspense>
        )}
      </Leaving>
    </>
  );
}
