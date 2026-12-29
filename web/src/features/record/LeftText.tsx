// A record that is not here for this person any more, and the text they typed over it before: nothing else is known of
// the record. The text has the line and the deeds it has on the page of a record (FINAL 21).
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { RegionState } from "../../ui/RegionState";
import { StepMenu } from "../../ui/StepMenu";
import type { OwnTextNow } from "../live/fields";
import { writeGate } from "../team/state";
import { draftMark, draftText, loadDraft, saveTextFile, useDraft } from "../write/drafts";
import { type Draft, NEW_REF, toProposal } from "../write/proposal";
import { asRead, lostBy, lostWords, setAside } from "../write/session";
import { say } from "../write/submitQueue";
import { Beside, useBeside } from "./Beside";
import { copyText } from "./copyText";
import { Frame } from "./Frame";
import { SourcePage } from "./SourcePage";
import { sourceName } from "./Sources";
import { type Said, StateLine } from "./StateLine";
import { Tools } from "./Tools";
import { TypedText } from "./TypedText";
import { taken, wholeOf } from "./takeHome";
import { textRows } from "./textRows";
import { useOwnVersion } from "./useOwnVersion";
import "./record.css";

type View = components["schemas"]["RecordView"];

const nothing = () => {};

export default function LeftText({
  recordRef,
  at,
  closed,
  otherwise,
}: {
  recordRef: string;
  /** The place of the text (drafts.editKeyOf). */
  at: string;
  /** The service does not let this person in; else it has no such record. */
  closed: boolean;
  /** There is no text to show. */
  otherwise: ReactNode;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { draft } = useDraft(at);
  const text = useMemo(() => draft && (asRead(draft) ?? draft), [draft]);
  const who = useQuery(q.session()).data;
  const list = useQuery(q.crystals());
  const home = list.data?.crystals.find((c) => c.id === draft?.session?.crystal);
  const forms = useQuery({ ...q.templates("atom", home?.id), enabled: !list.isPending });
  const whole = useRef<Draft | null>(null);
  const own = useOwnVersion({ ref: recordRef }, () => taken(at, whole.current));
  const beside = useBeside<View["sources"][number]>();
  if (!who || forms.isPending) return <RegionState state="loading" />;
  const state = draft?.session?.state;
  // on a page of a server nobody knows whose a text of 0.1.0a19 is (typed.ts)
  const mine = !!draft?.session || !who.role || who.can_write;
  if (!text || !mine || state === "written" || state === "shared") return <>{otherwise}</>;

  const lost = closed || lostBy(writeGate(home?.remote).change) === "closed" ? "closed" : "record_closed";
  const name = who.role || home?.remote ? home?.name : undefined;
  const said: Said = { words: t("session.lost"), why: lostWords(lost, name), warn: true };
  const textNow = () => draftText(draftMark(at) ?? "");
  const copy = () => void copyText(textNow().text, t("record.copied"));
  const download = () => {
    const file = textNow();
    saveTextFile(file.name, file.text);
  };
  const discard = () => {
    const back = setAside(at, draftMark(at), "removed");
    if (back) say(recordRef, t("session.removed"), t("session.back"), back);
  };
  const ownText: OwnTextNow = async () => {
    const left = loadDraft(at);
    if (!left) return null;
    const goes = await wholeOf(qc, left, forms.data);
    whole.current = goes;
    const form = forms.data?.find((x) => x.code === goes.kind);
    const { payload } = toProposal(goes, form, { recordId: NEW_REF }).proposal;
    return { payload, base: left.session?.base?.id || null };
  };
  // on a page of a server nobody has a crystal of their own
  const takes = who.can_write && who.agent.startsWith("person:") && !who.role;
  const way = takes
    ? {
        word: t("session.own"),
        hint: own.main && t("session.own_hint", { crystal: own.main }),
        busy: own.busy,
        run: () => own.ask({ text: ownText }),
      }
    : { word: t("session.copy"), run: copy };
  const rows = () => textRows(t, { lost: true, drops: true, copy, download, discard });
  return (
    <Frame
      of={recordRef}
      name={text.label}
      label="rec-title"
      beside={
        beside.place && (
          <Beside name={sourceName(beside.place, t)} onFold={beside.close}>
            <SourcePage source={beside.place} />
          </Beside>
        )
      }
      state={<StateLine said={said} again />}
      tools={
        <Tools
          writes={false}
          shut
          editing={false}
          finishing={false}
          opening={false}
          way={way}
          onToggle={nothing}
        >
          <StepMenu label={t("page.more")} rows={rows} />
        </Tools>
      }
    >
      <TypedText
        draft={text}
        forms={forms.data}
        line={
          <div className="rec__meta">
            <span className="meta__part meta__need">
              <StateLine said={said} />
            </span>
          </div>
        }
        onSource={beside.open}
      />
    </Frame>
  );
}
