// «⋯» of a record (FINAL 11.2): where it stands, what can be made of it, and what takes it away.
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../api/client";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { refreshAfterMerge, undoMergeOf } from "../../api/queries/duplicates";
import type { components } from "../../api/schema";
import { Leaving } from "../../ui/Leaving";
import { type MenuRow, StepMenu } from "../../ui/StepMenu";
import { useCrystal } from "../crystals/choice";
import { recordPath } from "../records/RecordLinks";
import { PublishDialog } from "../team/lazy";
import { publishTargets } from "../team/state";
import { tidied } from "../text/textForm";
import { useTidy } from "../text/useTidy";
import { SendVersion } from "../versions/lazy";
import { landOwnSaves } from "../write/afterOwnSaves";
import { cardOf } from "../write/card";
import { sessionLine } from "../write/session";
import { failed, remark } from "../write/submitQueue";
import { useZoteroOn } from "../zotero/useZoteroOn";
import { useAway } from "./away";
import { copyText } from "./copyText";
import { type Picked, PickRecord } from "./PickRecord";
import { titleOf } from "./RecordBody";
import type { Rights } from "./rights";
import { textRows } from "./textRows";
import type { useWriting } from "./useWriting";
import "./i18n/load";

const MergeDialog = lazy(() => import("./MergeDialog"));
const CardDeed = lazy(() => import("../documents/card/CardDeed"));

type View = components["schemas"]["RecordView"];

/** Something can go to a registry: a DOI, an arXiv id, an ISBN or a title. */
function lookable(bib: Record<string, unknown>): boolean {
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : Array.isArray(v) ? v.join("").trim() : "");
  return [bib.DOI, bib.arxiv, bib.ISBN].some((v) => text(v)) || text(bib.title).length >= 3;
}

export function RecordMenu({
  view,
  saved,
  rights,
  writing,
  card,
  linked,
  onDetails,
  onNear,
  onVoice,
  onMerge,
}: {
  view: View;
  /** The stored record: only its own text is tidied. */
  saved: View;
  rights: Rights;
  writing: Pick<
    ReturnType<typeof useWriting>,
    "idle" | "waiting" | "own" | "writing" | "lost" | "copy" | "download" | "discard"
  >;
  /** A document whose bibliography a registry or a program may fill. */
  card: boolean;
  /** It has links: there is something to see on the map. Without them the near ones stand on the page itself. */
  linked: boolean;
  onDetails: () => void;
  onNear: () => void;
  onVoice?: () => void;
  /** The places both sides changed are to be joined before a version is sent. */
  onMerge: () => void;
}) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { crystals } = useCrystal();
  const tidy = useTidy();
  const away = useAway(view.ref);
  const [merging, setMerging] = useState<Picked | null>(null);
  const zotero = useZoteroOn(card);
  const [deed, setDeed] = useState<"look" | "fill" | "zotero" | null>(null);
  /** The crystal «Отправить копию в ›» goes to, and what leaves: a new record there, or my text as a version. */
  const [send, setSend] = useState<{ into: string; version?: { id: string; name: string } } | null>(null);
  const { ref, versions, crystal } = view;
  const { own, waiting, lost } = writing;
  const gone = !!view.merge?.into || !!view.away_at;
  const title = titleOf(view, i18n.language);
  // the records marked as not the same stand among the near ones, also when this one has no links
  const near = linked || !!view.distinct?.length;
  const other = versions?.other;
  // the crystal that holds an older text of this record takes mine as its new version
  const maySend = versions?.can.send && versions.send_off !== "reader";
  const newer = other && !other.mine && other.state === "mine_newer" && maySend ? other.crystal : null;

  const separate = async () => {
    try {
      await undoMergeOf(ref);
      refreshAfterMerge(qc);
    } catch (e) {
      failed(errorText(e, t("region.offline")));
    }
  };
  /** Catalyst is to look at the new text: what still waits to be written goes first. */
  const look = async () => {
    try {
      await landOwnSaves(ref);
      await api.POST("/records/{ref}/marks", { params: { path: { ref } }, body: { kind: "again" } });
      await qc.invalidateQueries({ queryKey: q.record(ref).queryKey });
    } catch (e) {
      failed(errorText(e, t("region.offline")));
    }
  };
  // a text on its way to the record is not put away: it lands, or its line says why it did not
  const { waits, draft, seen, server } = waiting;
  const dropped = !!waits && sessionLine(waits, draft?.session?.why, { seen, server }).drop;

  const rows = (): MenuRow[] => {
    const row = (on: unknown, id: string, label: string, rest: Omit<MenuRow, "id" | "label">): MenuRow[] =>
      on ? [{ id, label, ...rest }] : [];
    const { copy, download, discard } = writing;
    const typed = textRows(t, { lost: !!lost, drops: dropped, copy, download, discard });
    if (writing.writing) return typed;
    const to = [
      ...row(newer, `version ${newer?.id}`, newer?.name ?? "", {
        run: () => newer && setSend({ into: newer.id, version: newer }),
      }),
      ...(rights.canSend ? publishTargets(crystals as never, versions?.held ?? []) : []).map((c) => ({
        id: c.id,
        label: c.name,
        run: () => {
          setSend({ into: c.id });
          // a record of another crystal goes on as the person's own version of it
          if (rights.team.remote && !rights.own) own.ask("publish");
        },
      })),
    ];
    const main = crystals.find((c) => c.main);
    const into = view.merge?.into;
    // counted now, not while the page is read; a text of a cloud crystal is changed in the editor, with the signature
    // of its author
    const plain = rights.person && !rights.serverPage && !rights.team.remote && !gone;
    const loose = plain && writing.idle() && !!tidied(saved.payload);
    const groups = [
      [
        ...row(linked, "map", t("page.map"), {
          run: () => navigate({ to: "/", search: { center: ref } as never }),
        }),
        ...row(near && !gone, "near", t("page.similar"), { run: onNear }),
        ...row(true, "details", t("page.details"), { run: onDetails }),
        ...row(rights.canLook && !gone, "look", t("record.look_again"), { run: () => void look() }),
      ],
      [
        ...row(onVoice, "voice", t("settings.key_voice"), { run: () => onVoice?.() }),
        ...row(card && lookable(cardOf(saved.payload).bib), "find", t("page.look_up"), {
          run: () => setDeed("look"),
        }),
        ...row(card && saved.sources.some((s) => !s.quote), "fill", t("page.fill"), {
          run: () => setDeed("fill"),
        }),
        ...row(zotero, "zotero", t("page.to_zotero"), { run: () => setDeed("zotero") }),
        ...row(loose, "tidy", t("page.tidy"), { run: () => tidy(saved) }),
        ...row(rights.canDeviate && !gone, "deviation", t("page.deviation"), {
          run: () => navigate({ to: "/new", search: { kind: "deviation", was: ref } as never }),
        }),
        ...row(true, "copy", t("page.copy_link"), { run: () => void copyText(ref, t("page.link_copied")) }),
        ...row(to.length && !gone, "send", t("page.send"), { step: to }),
        ...row(main && rights.canOwn && !gone, "own", t("page.copy_to", { name: main?.name }), {
          disabled: own.busy,
          run: () => own.ask("own"),
        }),
        ...row(rights.canMerge && !gone, "merge", t("page.merge"), {
          disabled: rights.blocked,
          step: (close) => (
            <PickRecord
              kinds={[rights.kind]}
              crystal={crystal?.id}
              without={new Set([ref])}
              onPick={(picked) => {
                close();
                setMerging(picked);
              }}
            />
          ),
        }),
      ],
      [
        ...typed,
        ...row(
          rights.person && (into?.undoable || into?.why),
          "separate",
          t("page.separate"),
          into?.undoable
            ? { run: () => void separate() }
            : { step: () => <p className="stepmenu__why">{t(`merge.why.${into?.why}`)}</p> },
        ),
        ...row(rights.canPutAway && !gone, "away", t("page.put_away"), {
          disabled: away.busy,
          run: away.put,
        }),
        ...row(rights.canBring && view.away_at, "back", t("page.bring"), {
          disabled: away.busy,
          run: away.bring,
        }),
      ],
    ].filter((group) => group.length);
    return groups.flatMap((group, i) => group.map((x, j) => (i && !j ? { ...x, apart: true } : x)));
  };

  const sent = own.publish ?? (rights.team.remote ? rights.own : ref);
  const closeSend = () => {
    setSend(null);
    own.setPublish(null);
  };
  return (
    <>
      <StepMenu label={t("page.more")} rows={rows} />
      <Suspense fallback={null}>
        <Leaving>{deed && <CardDeed deed={deed} recordRef={ref} onClose={() => setDeed(null)} />}</Leaving>
        <Leaving>
          {merging && (
            <MergeDialog
              current={{ ref, label: title || ref }}
              other={merging}
              kind={rights.kind}
              onClose={() => setMerging(null)}
              onMerged={(done) => {
                if (done.survivor !== ref) navigate(recordPath(done.survivor));
              }}
            />
          )}
        </Leaving>
        <Leaving>
          {send?.version && (
            <SendVersion
              recordRef={ref}
              label={title}
              crystal={send.version}
              head={view.revision_id ?? ""}
              onClose={closeSend}
              onDone={remark}
              onMerge={onMerge}
            />
          )}
        </Leaving>
        <Leaving>
          {send && !send.version && sent && (
            <PublishDialog
              refs={[sent]}
              label={title || ref}
              held={versions?.held}
              into={send.into}
              onClose={closeSend}
              onDone={remark}
            />
          )}
        </Leaving>
      </Suspense>
    </>
  );
}
