// «Команда» on the team server itself: the signed-in member's role and uid come from the session.
import { useQuery } from "@tanstack/react-query";
import { Suspense } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../../api/queries";
import { TeamSection } from "../../team/lazy";
import { PageHead } from "../PageHead";
import { GrayRows } from "../Row";
import "../../team/i18n/load";

const SERVER = { kind: "server" } as const;

export function TeamPage() {
  const { t } = useTranslation();
  const session = useQuery(q.session());
  return (
    <>
      <PageHead lead={t("team.section.lead")} />
      <Suspense fallback={<GrayRows />}>
        <TeamSection
          place={SERVER}
          teamRole={session.data?.role ?? null}
          me={session.data?.person?.uid ?? null}
        />
      </Suspense>
    </>
  );
}
