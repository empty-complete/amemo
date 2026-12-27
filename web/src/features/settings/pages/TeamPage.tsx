// «Команда» on the team server itself: the signed-in member's role and uid come from the session.
import { useQuery } from "@tanstack/react-query";
import { Suspense } from "react";
import { q } from "../../../api/queries";
import { RegionState } from "../../../ui/RegionState";
import { TeamSection } from "../../team/lazy";
import { Group } from "../Row";

const SERVER = { kind: "server" } as const;

export function TeamPage() {
  const session = useQuery(q.session());
  return (
    <Group>
      <div className="setblock">
        <Suspense fallback={<RegionState state="loading" />}>
          <TeamSection
            place={SERVER}
            teamRole={session.data?.role ?? null}
            me={session.data?.person?.uid ?? null}
          />
        </Suspense>
      </div>
    </Group>
  );
}
