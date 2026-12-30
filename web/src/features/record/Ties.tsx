// The links of a record while one writes it (FINAL 4.5): a row has ✕, or the way back, in the place of its menu, and
// «Связать с…» stands under them. What is done here waits in the draft and goes with the text (write/ties.ts).
import { useQuery } from "@tanstack/react-query";
import { type RefObject, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { lightUp } from "../../ui/motion/light";
import { StepMenu } from "../../ui/StepMenu";
import { useMayUnlink } from "../linkreview/unlink";
import type { Draft } from "../write/proposal";
import { tieTo } from "../write/ties";
import type { Line, Row } from "./grouping";
import { type Picked, PickRecord } from "./PickRecord";
import { unwritten } from "./useTie";

type View = components["schemas"]["RecordView"];

/** The text in the open editor. */
export interface Writing {
  draft: Draft;
  change: (next: Draft) => void;
}

export interface TieEdit {
  /** Taken away: struck through until the end of the writing. */
  gone: (row: Row) => boolean;
  /** ✕, or the way back; none: this link is not theirs to take away here. */
  turn: (row: Row) => (() => void) | undefined;
  /** The records of a line that stay. */
  left: (line: Line) => number;
  /** The record tied just now: its line opens, its row is lit. */
  fresh: string | null;
  add: (other: Picked) => void;
}

const some = <T,>(list: T[]) => (list.length ? list : undefined);

export function useTieEdit(view: View, writing: Writing | undefined): TieEdit | undefined {
  const may = useMayUnlink();
  const links = useQuery({ ...q.links(view.ref), enabled: !!writing });
  const forms = useQuery({ ...q.templates("atom", view.crystal?.id), enabled: !!writing });
  const [fresh, setFresh] = useState<string | null>(null);
  if (!writing) return undefined;
  const { draft, change } = writing;
  const { ties = [], untied = [] } = draft;
  const form = forms.data?.find((x) => x.code === draft.kind)?.form;
  const aboutKey = form?.find((f) => f.path === "about")?.key;
  const named = (view.about ?? []).map((a) => a.ref);
  const about = aboutKey ? ((draft.values[aboutKey] as string[] | undefined) ?? []) : named;
  const gone = ({ link, ref }: Row) =>
    link ? untied.some((x) => x.id === link.id) : named.includes(ref) && !about.includes(ref);
  const turn = (row: Row) => {
    const { link, ref } = row;
    if (!link) {
      if (!aboutKey || !named.includes(ref)) return undefined;
      const next = about.includes(ref) ? about.filter((x) => x !== ref) : [...about, ref];
      return () => change({ ...draft, values: { ...draft.values, [aboutKey]: next } });
    }
    const typed = ties.filter((x) => x.other.ref !== ref || x.rel !== link.rel);
    if (typed.length < ties.length && unwritten(link)) return () => change({ ...draft, ties: some(typed) });
    if (unwritten(link) || !may(link)) return undefined;
    const rest = untied.filter((x) => x.id !== link.id);
    const next = rest.length < untied.length ? rest : [...untied, { id: link.id, ref }];
    return () => change({ ...draft, untied: some(next) });
  };
  return {
    gone,
    turn,
    left: (line) => line.count - line.rows.filter(gone).length,
    fresh,
    add: (other) => {
      setFresh(other.ref);
      change({ ...draft, ties: [...ties, tieTo(other, draft.kind, links.data ?? [])] });
    },
  };
}

/** ✕ of a row. One that was tied just now goes at once: the hand comes back to «Связать с…». */
export function TieButton({ edit, row }: { edit: TieEdit; row: Row }) {
  const { t } = useTranslation();
  const turn = edit.turn(row);
  if (!turn) return null;
  const gone = edit.gone(row);
  return (
    <IconButton
      icon={gone ? "arrow" : "close"}
      label={t(gone ? "session.back" : "page.unlink")}
      className="tie"
      onPress={(e) => {
        const page = e.target.closest(".links");
        turn();
        if (row.link && unwritten(row.link)) page?.querySelector<HTMLElement>(".links__add")?.focus();
      }}
    />
  );
}

/** «Связать с…»: any record but those that stand here already (groups.standing). */
export function AddTie({ view, edit, stands }: { view: View; edit: TieEdit; stands: ReadonlySet<string> }) {
  const { t } = useTranslation();
  return (
    <StepMenu
      className="addprop links__add"
      label={t("page.link_add")}
      placement="bottom start"
      step={(close) => (
        <PickRecord
          without={new Set([...stands].map((x) => `atm:${x}`))}
          crystal={view.crystal?.id}
          onPick={(other) => {
            close();
            edit.add(other);
          }}
        />
      )}
    >
      <Icon name="plus" size={14} />
      {t("page.link_add")}
    </StepMenu>
  );
}

/** The row of the record tied just now is lit and has the focus, once it is there. */
export function useFresh(
  box: RefObject<HTMLElement | null>,
  fresh: string | null | undefined,
  there: boolean,
) {
  useEffect(() => {
    if (!fresh || !there) return;
    // after the menu it was picked in has given the focus back
    const frame = requestAnimationFrame(() => {
      const row = box.current?.querySelector<HTMLElement>(`[data-row="${fresh}"]`);
      row?.querySelector<HTMLElement>("a")?.focus();
      lightUp(row ?? null);
    });
    return () => cancelAnimationFrame(frame);
  }, [box, fresh, there]);
}
