// The joining of two texts (FINAL 7), without its look (Joining.tsx): the service lays them along their common text and
// names what only one side changed (taken) and what both did (places); nothing is chosen in advance. One call writes the
// result shown. When a text moved meanwhile, nothing is written: the places are read again, and the choices that still
// fit stay.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import {
  refreshVersions,
  type VersionActionResult,
  type VersionChoice,
  type VersionPlace,
  versionsApi,
  versionsQ,
} from "../../api/queries/versions";
import { type LangString, pickText } from "../../ui/lang";
import { landOwnSaves } from "../write/afterOwnSaves";
import { authorOf } from "../write/drafts";
import { needsExposure } from "./Exposure";
import {
  type Choices,
  joinKey,
  keepChoices,
  keptChoices,
  type Picked,
  type Settle,
  settleChoices,
  type Take,
  typedAt,
  useKept,
  without,
} from "./kept";
import { codeOf, versionError } from "./words";

export type JoinAim = {
  /** The record whose page joins: its choices are kept until the joining is saved. */
  page: string;
  /** The record the joined text goes into. */
  recordRef: string;
  /** «Объединение: Анна Белова и Михаил Орлов». */
  names: { mine: string; other: string };
  /** The crystal others read, when the joined text goes there at once: «Сохранить в «Стройка»». */
  into?: string;
} & (
  | { kind: "merge"; other: string; base?: "taken" }
  | { kind: "proposal"; item: string }
  /** What is typed and not saved, against the text saved since: the caller writes the joined text, and says what became
   * of it (settle). false: the record has moved on, and the two are laid together again. */
  | {
      kind: "draft";
      base: string;
      payload: Record<string, unknown>;
      onJoined: (payload: Record<string, unknown>, current: string, settle: Settle) => Promise<boolean>;
    }
);

const previewOf = (aim: JoinAim) =>
  aim.kind === "merge"
    ? versionsQ.mergePreview(aim.recordRef, aim.other, aim.base)
    : aim.kind === "draft"
      ? versionsQ.draftPreview(aim.recordRef, aim.base, aim.payload)
      : versionsQ.proposalPreview(aim.recordRef, aim.item);

const isMade = (c: Picked | undefined) => !!c && (c.take !== "text" || !!c.text?.trim());

/** settle: for the way back (kept.ts). */
export type OnJoined = (made?: VersionActionResult, settle?: Settle) => void;

/** «Свой текст» begins with mine, without that side with the other one. */
const begun = (x: VersionPlace) => (x.mine?.trim() ? x.mine : (x.other ?? "")).trimEnd();
/** The empty lines after a paragraph belong to it: a text of one's own keeps them, or two paragraphs become one. */
const gapOf = (x: VersionPlace) => /\n\s*$/.exec(x.mine || x.other || "")?.[0] ?? "";

/** The title a short text repeats on both sides: one question answers for the two. */
const titleOf = (x: VersionPlace, places: readonly VersionPlace[]) =>
  x.field === "summary_plain"
    ? places.find((y) => y.field === "label" && y.slot === x.slot && y.mine === x.mine && y.other === x.other)
    : undefined;

export function useJoin(aim: JoinAim, onDone: OnJoined) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const preview = useQuery(previewOf(aim));
  // whose choices they are is known first
  const session = useQuery(q.session());
  const key = joinKey(aim.page, session.data ? authorOf(session.data) : "");
  const kept = useKept(key);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [asking, setAsking] = useState(false);
  // «Сохранить» was pressed before the result with the last choice came
  const [pressed, setPressed] = useState(false);
  const p = session.isPending ? undefined : preview.data;
  const places = useMemo(() => p?.places ?? [], [p]);
  const taken = useMemo(() => p?.taken ?? [], [p]);
  const choices = useMemo(() => {
    const found = keptChoices({ ...kept?.saved, ...kept?.choices }, [...places, ...taken]);
    for (const x of places) {
      const title = titleOf(x, places);
      const made = title && found[title.id];
      if (made) found[x.id] = made;
    }
    return found;
  }, [kept, places, taken]);
  // of a joining that was saved and taken back only what fits these texts goes on
  const all: Choices = kept?.saved ? { ...kept.choices, ...choices } : (kept?.choices ?? {});
  const change = (next: Choices) => {
    setFailure("");
    if (!p) return;
    const title = pickText(p.result.payload.label as LangString | undefined) || undefined;
    const way = aim.kind === "draft" ? "draft" : aim.kind === "merge" ? aim.base : undefined;
    keepChoices(key, p.heads, next, { title, way });
  };

  const shown = places.filter((x) => !titleOf(x, places));
  const open = shown.filter((x) => !isMade(choices[x.id]));
  const list = [...places, ...taken].flatMap((x): VersionChoice[] => {
    const c = choices[x.id];
    if (!c || !isMade(c)) return [];
    if (c.take !== "text") return [{ id: x.id, take: c.take }];
    return [{ id: x.id, take: "text", text: `${c.text?.trimEnd()}${gapOf(x)}` }];
  });
  // the result is asked again with the choices: that text and its digest are written
  const asks = !!p && aim.kind !== "draft" && !open.length && !!list.length;
  const asked = useQuery({
    ...versionsQ.mergeResult(
      aim.recordRef,
      aim.kind === "merge"
        ? { with: aim.other, ...(aim.base ? { base: aim.base } : {}) }
        : { item: aim.kind === "proposal" ? aim.item : "" },
      list,
      p?.digest ?? "",
    ),
    enabled: asks,
  });
  const result = asks ? asked.data?.result : p?.result;
  const ready = !!p && !open.length && (aim.kind === "draft" || result?.open === 0);

  const refused = (e: unknown) => {
    setFailure(codeOf(e) === "version_moved" ? t("versions.merge.moved") : versionError(e, t));
    void preview.refetch();
  };
  const { error } = asked;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a refused result is said once
  useEffect(() => {
    if (!error) return;
    setPressed(false);
    refused(error);
  }, [error]);

  const run = async () => {
    if (!p) return;
    setBusy(true);
    setFailure("");
    const settle = settleChoices(key, choices);
    try {
      if (aim.kind === "draft") {
        const { base, payload } = aim;
        const made = await versionsApi.draftApply(aim.recordRef, base, payload, list, p.digest);
        if (!made.places.length && (await aim.onJoined(made.result.payload, made.heads.other, settle)))
          return onDone();
        // the texts changed since the preview: the new places are shown
        setFailure(t("versions.merge.moved"));
        refreshVersions(qc, aim.recordRef);
        await preview.refetch();
        return;
      }
      // my save that still waits goes first: the head it makes brings the places again, with the choices that fit
      await landOwnSaves(aim.recordRef);
      const digest = result?.digest ?? "";
      const made =
        aim.kind === "merge"
          ? await versionsApi.merge(aim.recordRef, aim.other, p.heads, list, digest, aim.base)
          : await versionsApi.answer(aim.recordRef, aim.item, "accept", p.heads, list, digest);
      settle(true);
      refreshVersions(qc, aim.recordRef);
      onDone(made, settle);
    } catch (e) {
      if (codeOf(e) !== "version_moved") refreshVersions(qc, aim.recordRef);
      refused(e);
    } finally {
      setBusy(false);
    }
  };
  const save = () => {
    if (busy || open.length) return;
    if (!ready) {
      setPressed(true);
      if (asked.isError) void asked.refetch();
    } else if (aim.kind === "merge" && needsExposure(p?.exposes)) setAsking(true);
    else void run();
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: the result a press waited for
  useEffect(() => {
    if (!pressed || !ready) return;
    setPressed(false);
    save();
  }, [pressed, ready]);

  return {
    preview: p && { ...p, places: shown },
    loading: preview.isPending || session.isPending,
    /** The two texts could not be laid together. */
    failed: preview.isError && !p ? versionError(preview.error, t) : "",
    retry: () => void preview.refetch(),
    choices,
    open,
    /** Something was chosen, and is worth coming back to. */
    chosen: Object.keys(choices).length > 0,
    pick: (x: VersionPlace, take: Take, typed?: string) => {
      const last = typed ?? choices[x.id]?.text ?? typedAt(all, x);
      const text = take === "text" ? (last ?? begun(x)) : last;
      change({ ...without(all, x), [x.id]: { take, text, mine: x.mine, other: x.other } });
    },
    /** «Взять»: a piece that was left out comes back. */
    drop: (x: VersionPlace) => change(without(all, x)),
    save,
    busy: busy || pressed,
    failure,
    asking,
    answer: (yes: boolean) => {
      setAsking(false);
      if (yes) void run();
    },
  };
}
