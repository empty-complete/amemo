// Merging, as a step in the same pane (no new dialog): the service joins what one side changed and lists only the
// places both changed after the base; nothing is chosen in advance and saving waits until every place has a choice.
// One call writes the merged revision. If a version moved meanwhile, nothing is written: the preview is read again
// and the choices of places that did not change stay.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  refreshVersions,
  type VersionActionResult,
  type VersionChoice,
  type VersionMergePreview,
  type VersionPlace,
  versionsApi,
  versionsQ,
} from "../../api/queries/versions";
import { Fold } from "../../ui/Fold";
import { Radios } from "../../ui/Radios";
import { RegionState } from "../../ui/RegionState";
import { DiffFields } from "../review/DiffFields";
import { fromServiceChanges } from "../review/diff";
import { landOwnSaves } from "../write/afterOwnSaves";
import { Exposure, needsExposure } from "./Exposure";
import { codeOf, versionError } from "./words";

type Take = VersionChoice["take"];
interface Picked {
  take: Take;
  text?: string;
  /** The texts of the place when it was chosen: a choice stays only while they are the same. */
  mine: string | null;
  other: string | null;
}

export type MergeAim =
  | { kind: "merge"; recordRef: string; other: string; otherName: string; base?: "taken" }
  | { kind: "proposal"; recordRef: string; item: string; otherName: string }
  /** An unsaved draft against the text saved since it was started: nothing is written here; the merged body goes
   * back to the editor (onMerged) and is saved by the ordinary save. */
  | {
      kind: "draft";
      recordRef: string;
      base: string;
      payload: Record<string, unknown>;
      otherName: string;
      onMerged: (payload: Record<string, unknown>, current: string) => void;
    };

/** A place id without its end «~<digest>»: the same place keeps it when the texts around it moved. */
const placeKey = (id: string) => {
  const i = id.lastIndexOf("~");
  return i < 0 ? id : id.slice(0, i);
};

/** The choices that still fit a new preview: the same place (id up to «~») and the same two texts. */
export function keptChoices(old: Record<string, Picked>, places: VersionPlace[]): Record<string, Picked> {
  const byKey = new Map(Object.entries(old).map(([id, c]) => [placeKey(id), c]));
  const out: Record<string, Picked> = {};
  for (const p of places) {
    const c = byKey.get(placeKey(p.id));
    if (c && c.mine === p.mine && c.other === p.other) out[p.id] = c;
  }
  return out;
}

export function MergeStep({
  aim,
  crystal,
  onDone,
  onCancel,
}: {
  aim: MergeAim;
  /** The name of the other side's crystal, for the warning about readers of my crystal. */
  crystal: string;
  onDone: (r: VersionActionResult, what: "merge" | "accept" | "take_whole") => void;
  /** Back to the comparison; absent in the review queue, where the step is the whole pane. */
  onCancel?: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const ids = useId();
  // the heading takes the focus once, when the places are there
  const focused = useRef(false);
  const preview = useQuery(
    aim.kind === "merge"
      ? versionsQ.mergePreview(aim.recordRef, aim.other, aim.base)
      : aim.kind === "draft"
        ? versionsQ.draftPreview(aim.recordRef, aim.base, aim.payload)
        : versionsQ.proposalPreview(aim.recordRef, aim.item),
  );
  const [choices, setChoices] = useState<Record<string, Picked>>({});
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [asking, setAsking] = useState(false);
  const p: VersionMergePreview | undefined = preview.data;
  const list: VersionChoice[] = (p?.places ?? []).flatMap((x): VersionChoice[] => {
    const c = choices[x.id];
    if (!c || (c.take === "text" && !c.text)) return [];
    return c.take === "text"
      ? [{ id: x.id, take: "text", text: c.text ?? "" }]
      : [{ id: x.id, take: c.take }];
  });
  const allChosen = !!p && list.length === p.places.length;
  // with every place chosen, the result is asked again with the choices: that text and its digest are written
  const asked = useQuery({
    ...versionsQ.mergeResult(
      aim.recordRef,
      aim.kind === "merge"
        ? { with: aim.other, ...(aim.base ? { base: aim.base } : {}) }
        : { item: aim.kind === "proposal" ? aim.item : "" },
      list,
      p?.digest ?? "",
    ),
    enabled: !!p && aim.kind !== "draft" && p.places.length > 0 && allChosen,
  });
  // a draft's result before the choices is not the text that goes back to the editor: none is shown while it has places
  const shown = p && (p.places.length === 0 ? p : aim.kind === "draft" ? undefined : asked.data);
  // a refused result is said next to the buttons: a moved text reads the places again, anything else can be retried
  const askedError = asked.error;
  const [askFailed, setAskFailed] = useState(false);
  useEffect(() => {
    if (!askedError) return;
    if (codeOf(askedError) === "version_moved") {
      setFailure(t("versions.merge.moved"));
      setAskFailed(false);
      void preview.refetch();
    } else {
      setFailure(versionError(askedError, t));
      setAskFailed(true);
    }
  }, [askedError, t, preview.refetch]);
  // a new preview (after «version moved») keeps only the choices that still fit
  useEffect(() => {
    if (p) setChoices((old) => keptChoices(old, p.places));
  }, [p]);

  if (preview.isPending) return <RegionState state="loading" />;
  if (preview.isError || !p)
    return (
      <div className="vmerge">
        <RegionState state="error" message={versionError(preview.error, t)} retry={() => preview.refetch()} />
        {onCancel && (
          <div className="vmerge__acts">
            <Button size="sm" variant="ghost" onPress={onCancel}>
              {t("versions.cancel")}
            </Button>
          </div>
        )}
      </div>
    );

  const open = p.places.filter(
    (x) => !choices[x.id] || (choices[x.id]?.take === "text" && !choices[x.id]?.text),
  );
  // a draft is merged by its own call with the choices; the others wait for the result asked with them
  const ready =
    open.length === 0 && (aim.kind === "draft" || p.places.length === 0 || asked.data?.result.open === 0);
  const fieldName = (x: VersionPlace) => t(`review.field.${x.field}`, { defaultValue: x.field });
  // the field, then the property or value by its name, the language and the line: «Свойства · Цена · строка 2»
  const placeName = (x: VersionPlace) =>
    [
      fieldName(x),
      x.name,
      x.lang?.toUpperCase(),
      x.part != null ? t("versions.merge.line", { part: x.part }) : null,
    ]
      .filter(Boolean)
      .join(" · ");
  const show = (s: string | null) => (s?.trim() ? s : t("versions.merge.empty"));
  // the write carries the digest of the result shown with these choices
  const written = shown?.result.digest ?? p.digest;
  const run = async (what: "merge" | "accept" | "take_whole") => {
    setBusy(true);
    setFailure("");
    try {
      if (aim.kind === "draft") {
        const merged = await versionsApi.draftApply(aim.recordRef, aim.base, aim.payload, list, p.digest);
        if (merged.places.length) {
          // the texts changed since the preview: show the new places
          setFailure(t("versions.merge.moved"));
          refreshVersions(qc, aim.recordRef);
          void preview.refetch();
        } else aim.onMerged(merged.result.payload, merged.heads.other);
        return;
      }
      // my save that still waits goes first: the head it makes brings the places again, with the choices that fit
      await landOwnSaves(aim.recordRef);
      const r =
        aim.kind === "merge"
          ? await versionsApi.merge(aim.recordRef, aim.other, p.heads, list, written, aim.base)
          : await versionsApi.answer(
              aim.recordRef,
              aim.item,
              what === "take_whole" ? "take" : "accept",
              p.heads,
              what === "take_whole" ? undefined : list,
              what === "take_whole" ? p.digest : written,
            );
      refreshVersions(qc, aim.recordRef);
      onDone(r, what);
    } catch (e) {
      // a head moved: nothing was written; read the places again, the fitting choices stay
      if (codeOf(e) === "version_moved") {
        setFailure(t("versions.merge.moved"));
        void preview.refetch();
      } else {
        // any other refusal says its cause; the heads are read again so the next try starts from now
        setFailure(versionError(e, t));
        refreshVersions(qc, aim.recordRef);
        void preview.refetch();
      }
    } finally {
      setBusy(false);
    }
  };
  const save = () => {
    if (needsExposure(p.exposes) && aim.kind === "merge") setAsking(true);
    else void run(aim.kind === "merge" ? "merge" : "accept");
  };

  return (
    <section className="vmerge" aria-labelledby={`${ids}-h`}>
      <h2
        id={`${ids}-h`}
        tabIndex={-1}
        className="vpane__h"
        ref={(el) => {
          if (el && !focused.current) {
            focused.current = true;
            el.focus();
          }
        }}
      >
        {t("versions.merge.title")}
      </h2>
      <p className="vmerge__count">
        {p.places.length
          ? t("versions.merge.count", { done: p.joined, open: open.length, all: p.places.length })
          : t("versions.merge.clean", { done: p.joined })}
      </p>
      {!p.base && <p className="vmerge__note">{t("versions.merge.no_base")}</p>}
      {p.places.map((x, i) => {
        const c = choices[x.id];
        const pick = (take: Take) =>
          setChoices((old) => ({
            ...old,
            [x.id]: { take, text: old[x.id]?.text ?? x.mine ?? "", mine: x.mine, other: x.other },
          }));
        return (
          <div key={x.id} className="vmerge__place">
            <p id={`${ids}-${i}`} className="vmerge__name">
              {placeName(x)}
            </p>
            <Radios<Take>
              labelledBy={`${ids}-${i}`}
              value={c?.take ?? null}
              onChange={pick}
              options={[
                // «Моё» only for my text: in a suggestion my side is the main text of now
                {
                  value: "mine",
                  label: aim.kind === "proposal" ? t("versions.merge.now") : t("versions.merge.mine"),
                  detail: show(x.mine),
                },
                { value: "other", label: aim.otherName, detail: show(x.other) },
                ...(x.both_allowed ? [{ value: "both" as const, label: t("versions.merge.both") }] : []),
                ...(x.own_text ? [{ value: "text" as const, label: t("versions.merge.text") }] : []),
              ]}
            />
            {c?.take === "text" && (
              <label className="vmerge__own">
                <span className="sr-only">{t("versions.merge.text_label")}</span>
                <textarea
                  className="fld"
                  rows={3}
                  aria-label={`${placeName(x)}: ${t("versions.merge.text_label")}`}
                  value={c.text ?? ""}
                  onChange={(e) =>
                    setChoices((old) => ({
                      ...old,
                      [x.id]: { ...(old[x.id] as Picked), text: e.target.value },
                    }))
                  }
                />
              </label>
            )}
          </div>
        );
      })}
      <span role="status" className="sr-only">
        {p.places.length > 0 &&
          (open.length ? t("versions.merge.left", { count: open.length }) : t("versions.merge.all_chosen"))}
      </span>
      <Fold
        level={3}
        summary={t("versions.merge.result")}
        defaultOpen={ready && !!shown}
        key={ready && shown ? "open" : "closed"}
      >
        {!shown ? (
          asked.isError ? (
            <p className="crymerge__error">{versionError(asked.error, t)}</p>
          ) : (
            !(aim.kind === "draft" && allChosen) && (
              <p className="muted">
                {allChosen ? t("versions.merge.reading") : t("versions.merge.choose_first")}
              </p>
            )
          )
        ) : shown.result.changes.length ? (
          <DiffFields changes={fromServiceChanges(shown.result.changes)} />
        ) : (
          <p className="muted">{t("versions.same")}</p>
        )}
      </Fold>
      {aim.kind === "proposal" && !!p.take_whole?.length && (
        <div className="vmerge__whole">
          <p className="vmerge__note">{t("versions.merge.take_whole_loses")}</p>
          <DiffFields changes={fromServiceChanges(p.take_whole)} />
        </div>
      )}
      {asking && (
        <Exposure
          exposes={p.exposes}
          crystal={crystal}
          busy={busy}
          onCancel={() => setAsking(false)}
          onOk={() => {
            setAsking(false);
            void run("merge");
          }}
        />
      )}
      {failure && (
        <p className="crymerge__error" role="alert">
          {failure}
          {askFailed && (
            <>
              {" "}
              <button
                type="button"
                className="linkbtn"
                onClick={() => {
                  setFailure("");
                  setAskFailed(false);
                  void asked.refetch();
                }}
              >
                {t("region.retry")}
              </button>
            </>
          )}
        </p>
      )}
      <div className="vmerge__acts">
        {onCancel && (
          <Button size="sm" variant="ghost" onPress={onCancel} isDisabled={busy}>
            {t("versions.cancel")}
          </Button>
        )}
        {aim.kind === "proposal" && (
          <Button size="sm" variant="outline" isDisabled={busy} onPress={() => void run("take_whole")}>
            {t("versions.merge.take_whole")}
          </Button>
        )}
        <Button size="sm" isDisabled={!ready || busy || asking} isPending={busy} onPress={save}>
          {aim.kind === "merge"
            ? t("versions.merge.save")
            : aim.kind === "draft"
              ? t("versions.merge.go_on")
              : t("versions.merge.accept")}
        </Button>
      </div>
    </section>
  );
}
