import "./i18n/load";
import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { auth } from "../../api/auth";
import { q } from "../../api/queries";

export const TeamBuilder = lazy(() => import("./TeamBuilder").then((m) => ({ default: m.TeamBuilder })));

export function TeamEntry({ scope, initial = "" }: { scope: unknown[]; initial?: string }) {
  const { t } = useTranslation();
  const generation = useSyncExternalStore(auth.subscribe, auth.generation, auth.generation);
  const session = useQuery({ ...q.session(), enabled: false });
  const ownerScope = [session.data?.base, session.data?.agent, generation, ...scope];
  const [open, setOpen] = useState(false);
  return (
    <section>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {t("teamBuilder.title")}
      </button>
      {open && (
        <Suspense fallback={null}>
          <TeamBuilder key={JSON.stringify(ownerScope)} scope={ownerScope} initial={initial} />
        </Suspense>
      )}
    </section>
  );
}
