// The grey line under the title (FINAL 3.2): place · author · date · versions, or place · the one thing that needs the
// person.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { type ReactNode, type Ref, useState } from "react";
import { Button } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { refreshTeam, remoteApi } from "../../api/queries/team";
import { versionsQ } from "../../api/queries/versions";
import type { components } from "../../api/schema";
import { PersonName, Writer } from "../../ui/Author";
import { isAmemo } from "../../ui/format";
import { Tip } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { drawTitle } from "../../ui/textMarks";
import { useCrystal } from "../crystals/choice";
import { usePeopleOn } from "../people/store";
import { recordPath } from "../records/RecordLinks";
import { ownLine, visible } from "../versions/tree";
import { personName, shortDate } from "../versions/words";
import { failed } from "../write/submitQueue";
import { useAway } from "./away";
import type { Need, OtherText } from "./need";
import type { Room } from "./room";
import "./i18n/load";

type View = components["schemas"]["RecordView"];
type Label = components["schemas"]["RefLabel"];
type Person = Parameters<typeof PersonName>[0]["person"];
type LinkView = components["schemas"]["LinkView"];

/** The thing a record belongs to: the one it is a part of, else the first it is about. */
export function thingOf(view: View, links: readonly LinkView[] | undefined): Label | undefined {
  const parent = links?.find((l) => l.rel === "part_of" && l.direction === "out")?.other;
  return parent ?? (view.about?.length ? view.about[0] : view.ancestors?.at(-1));
}

/** «сегодня», «вчера», «10 дек.», with the year when it is not this one. */
export function dayWord(at: string, t: TFunction, lang: string): string {
  const day = (back: number) => {
    const d = new Date();
    d.setDate(d.getDate() - back);
    return d.toDateString();
  };
  const that = new Date(at).toDateString();
  if (that === day(0)) return t("page.today");
  return that === day(1) ? t("page.yesterday") : shortDate(at, lang);
}

/** Who wrote the text on the page and when. An update of amemo that only changed its form is looked through. */
function useWritten(view: View): { agent?: string | null; person?: Person; at: string } {
  // a writer the credit does not know stays unknown: the one who brought the record did not write it
  const agent = view.credit ? view.credit.writer : view.agent;
  const form = isAmemo(agent);
  const graph = useQuery({ ...versionsQ.graph(view.ref), enabled: form }).data;
  const node = graph && visible(graph.nodes, ownLine(graph, view.ref)?.head);
  if (!form) return { agent, person: view.credit?.person ?? view.person, at: view.recorded_at };
  if (!node) return { at: view.recorded_at };
  const { who, at } = node;
  return { agent: who.agent ?? "person:", person: { ...who, uid: who.uid ?? undefined }, at };
}

function By({ agent, person }: { agent?: string | null; person?: Person }) {
  const me = useQuery(q.session()).data?.person?.uid;
  const people = usePeopleOn();
  // the name of somebody else goes to their page
  const goes = people && !!agent?.startsWith("person:") && !!person?.uid && person.uid !== me;
  return goes ? <PersonName person={person} /> : <Writer agent={agent} person={person} />;
}

/** The deed of a need: in the grey line, and in the bar when the title has gone. */
export function NeedDeed({ view, need, onAnswer }: { view: View; need: Need | null; onAnswer: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const away = useAway(view.ref);
  const [asking, setAsking] = useState(false);
  const crystal = view.crystal?.id;
  const deed = (text: string, run: () => void, busy = false) => (
    <button type="button" className="smallbtn" disabled={busy} onClick={run}>
      {text}
    </button>
  );
  if (need?.is === "away") return need.back ? deed(t("page.bring"), away.bring, away.busy) : null;
  if (need?.is === "answer") return deed(t("page.answer"), onAnswer);
  if (need?.is !== "offline" || !crystal) return null;
  const again = async () => {
    setAsking(true);
    try {
      await remoteApi.sync(crystal, { action: "now" });
    } catch (e) {
      failed(errorText(e, t("region.offline")));
    } finally {
      setAsking(false);
      refreshTeam(qc);
    }
  };
  return deed(t("page.retry"), () => void again(), asking);
}

function NeedWords({ need, onVersions }: { need: Need; onVersions: (at?: string) => void }) {
  const { t, i18n } = useTranslation();
  const go = (text: string, at?: string) => (
    <button type="button" className="golink meta__warn" onClick={() => onVersions(at)}>
      <span>{text}</span>
      <Icon name="chev" size={14} />
    </button>
  );
  switch (need.is) {
    case "away":
      return (
        <span className="meta__ink">{t("page.away", { date: dayWord(need.at, t, i18n.language) })}</span>
      );
    case "joined":
      return (
        <span className="meta__ink">
          {t("page.joined")} «
          <Link {...recordPath(need.into.ref)}>{drawTitle(need.into.label || need.into.ref)}</Link>»
        </span>
      );
    case "replaced": {
      const [before, after] = t("page.replaced", { name: "\n" }).split("\n");
      return (
        <span>
          {before}
          <Link {...recordPath(need.by.ref)}>{drawTitle(need.by.label)}</Link>
          {after}
        </span>
      );
    }
    case "signature":
      return go(t("page.signature"));
    case "proposal":
      return go(t("page.proposes", { name: personName(t, need.who) }), need.at);
    case "offline":
      return (
        <span className="meta__warn">
          {need.since
            ? t("page.offline", { date: dayWord(need.since, t, i18n.language) })
            : t("page.offline_plain")}
        </span>
      );
    case "answer":
      return null;
  }
}

/** The yellow word of these stands in the row it speaks of. */
const IN_ROWS = new Set<Need["is"]>(["signature", "proposal"]);

export function Meta({
  view,
  thing,
  room,
  need: asks,
  other,
  offer,
  readOnly,
  said,
  rows,
  tail,
  live,
  onVersions,
  onAnswer,
}: {
  view: View;
  /** The thing of the place (thingOf). */
  thing?: Label;
  room: Room;
  need: Need | null;
  /** «Есть другой текст ›»: only while nothing needs the person. */
  other: OtherText | null;
  /** What is only offered (a better title): when nothing else stands here. */
  offer?: ReactNode;
  readOnly: boolean;
  /** The state of the typed text, or of writing with somebody: it stands in place of a need. */
  said?: ReactNode;
  /** The history stands beside the text, or in the card of a phone: what its rows say is not said again. */
  rows?: "beside" | "card";
  /** The place at the end of the line for what counts the changes. */
  tail?: Ref<HTMLSpanElement>;
  /** «Анна правит»: while nothing needs the person. */
  live?: ReactNode;
  onVersions: (at?: string, step?: OtherText["step"]) => void;
  onAnswer: () => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const session = useQuery(q.session());
  const { crystals } = useCrystal();
  const written = useWritten(view);
  const { crystal, folder } = view;
  // one's own crystal is not said: everything lies there
  const shared = !!crystal && (!!session.data?.role || !!crystals.find((c) => c.id === crystal.id)?.remote);
  const place = [
    shared && (
      <Link key="crystal" to="/records" search={{ crystal: crystal.id } as never}>
        {crystal.name}
      </Link>
    ),
    folder && !(thing && room === "phone") && (
      <Link key="folder" to="/records" search={{ folder } as never}>
        {folder}
      </Link>
    ),
    thing && (
      <Link key="thing" {...recordPath(thing.ref)}>
        {drawTitle(thing.label)}
      </Link>
    ),
  ].filter((x) => !!x);
  const count = view.version_count ?? 0;
  const need = asks && rows === "beside" && IN_ROWS.has(asks.is) ? null : asks;
  // who and when the stored text was written is in its versions: beside another word it would be a second thing to read
  const tells = !!said || (!!need && need.is !== "answer");
  const deed = need && <NeedDeed view={view} need={need} onAnswer={onAnswer} />;
  return (
    <div className="rec__meta" data-tells={tells || undefined}>
      {place.length > 0 && (
        <span className="meta__part meta__place" data-tip={tells ? "" : undefined}>
          {place.flatMap((link, i) => (i ? [" / ", link] : [link]))}
        </span>
      )}
      {!tells && (
        <span className="meta__said">
          {written.agent && (
            <span className="meta__part">
              <By agent={written.agent} person={written.person} />
            </span>
          )}
          <span className="meta__part">{dayWord(written.at, t, lang)}</span>
          {readOnly && <span className="meta__part">{t("page.read_only")}</span>}
          {count > 1 && !rows && (!other || need) && (
            <span className="meta__part">
              <Tip text={`${t("page.panel.versions")} V`}>
                <Button className="golink" data-opens="versions" onPress={() => onVersions()}>
                  <span>{t("page.versions_n", { count })}</span>
                  <Icon name="chev" size={14} />
                </Button>
              </Tip>
            </span>
          )}
          {other && !rows && !need && (
            <span className="meta__part">
              <button
                type="button"
                className="golink meta__ink"
                data-opens="versions"
                onClick={() => onVersions(other.at, other.step)}
              >
                <span>
                  {other.crystal ? t("page.other_away", { crystal: other.crystal }) : t("page.other_text")}
                </span>
                <Icon name="chev" size={14} />
              </button>
            </span>
          )}
          {live && <span className="meta__part">{live}</span>}
          {offer && !other && !need && !live && <span className="meta__part">{offer}</span>}
        </span>
      )}
      {(said || need) && (
        <span className="meta__part meta__need">
          {said ?? (
            <>
              {need && <NeedWords need={need} onVersions={onVersions} />}
              {deed}
            </>
          )}
        </span>
      )}
      {tail && <span ref={tail} className="meta__part meta__tail" />}
    </div>
  );
}
