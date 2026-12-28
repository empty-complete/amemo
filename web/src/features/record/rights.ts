import { useQuery } from "@tanstack/react-query";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { useCrystal } from "../crystals/choice";
import { useRecordTeam } from "../team/RecordSync";
import { publishTargets, writeGate } from "../team/state";
import { mayDeviate, useKindsOf } from "../team-work/allowed";
import { mayAnswer } from "../team-work/answer";
import { namesThing } from "../write/SameNameHint";

type View = components["schemas"]["RecordView"];

/** The person may not write there any more, or never could. */
const CLOSED = ["reader", "revoked", "detached"];
/** The kinds a deviation is written from (FINAL 11.2). */
const DEVIATES = ["decision", "requirement", "parameter"];
const LIVE = ["draft", "needs_review", "auto_verified", "verified"];

/** What this person may do with a record here. The service checks each of them again. */
export function useRights(view: View) {
  const session = useQuery(q.session());
  const who = session.data;
  const home = view.crystal?.id;
  const team = useRecordTeam(view.ref, home);
  const vocab = useQuery(q.vocab("kind", home));
  const allowed = useKindsOf(home);
  const { crystals } = useCrystal();
  const kind = String((view.payload as { kind?: string }).kind ?? "");
  // a person changes any record: an edit is a new revision in their name, and the old ones stay
  const writer = !!who?.can_write && who.agent.startsWith("person:");
  // a team crystal: a reader writes nothing; without the server, a record the server knows does not change
  const person = writer && !team.read;
  const blocked = !!team.change;
  const live = LIVE.includes(view.status);
  const { create } = writeGate(team.remote);
  const entry = (vocab.data as { code: string; naming?: string; family?: string }[] | undefined)?.find(
    (e) => e.code === kind,
  );
  const { versions } = view;
  const own = team.remote && versions?.other?.mine ? versions.other.ref : null;
  // a cloud crystal that takes new records from this person and holds no version of the record yet (net-2)
  const free = publishTargets(crystals as never, versions?.held ?? []).length > 0;
  return {
    session: who,
    team,
    kind,
    writer,
    person,
    blocked,
    /** Its text and links may be changed now. */
    may: person && !blocked,
    /** A page of a server: nobody has records of their own there. */
    serverPage: !!who?.role,
    /** The grey words «только чтение». */
    readOnly: !!who && (!writer || CLOSED.includes(team.change ?? "")),
    /** The person's own record of this one of a crystal. */
    own,
    /** Only a duplicate of a thing with a name is joined with another record. */
    canMerge: person && live && namesThing(entry),
    canDeviate: DEVIATES.includes(kind) && mayDeviate({ person, live, kind, create, allowed }),
    canAnswer: kind === "question" && mayAnswer({ person, live, create, allowed }),
    canSend: free && (team.remote ? writer && (!!own || !!versions?.can.own) : person),
    /** «Скопировать в «Основной»»: a record of a crystal that has no own version yet. Every role, a person of the app. */
    canOwn:
      !!who?.agent.startsWith("person:") &&
      (versions ? versions.can.own : !!team.remote && live && !!who.can_write),
    /** Records of a crystal with a server are put away there, not here. */
    canPutAway: person && !who?.role && !team.remote && live,
    canBring: person && !who?.role && !team.remote,
  };
}
export type Rights = ReturnType<typeof useRights>;
