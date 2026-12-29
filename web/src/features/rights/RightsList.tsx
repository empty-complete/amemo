// «Кристаллы» of one agent: a right for all own crystals, one for all cloud ones, and below only the crystals that
// differ. The same list for Catalyst, a program, a site and a key: saved at once. In the window where a site or a new
// key is about to be let in nothing is saved: the choices go to the caller, and the list shows them.
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { Icon } from "../../ui/icons";
import { RegionState } from "../../ui/RegionState";
import { Select } from "../../ui/Select";
import { SelectFind } from "../../ui/SelectFind";
import { GrayRows, Group, Item } from "../settings/Row";
import { hush, say } from "../write/submitQueue";
import { rightOptions } from "./options";
import {
  apart,
  CATALYST,
  type Choice,
  chosen,
  isProgram,
  type Mode,
  type Rights,
  type RightsCrystal,
  SORTS,
  type Sort,
  useRights,
} from "./rights";
import "./i18n/load";
import "./rights.css";

/** So many names stand under a group; more are counted. */
const NAMES = 3;
/** So many separate rows, and so many entries of a list, need no search. */
const ROWS = 8;

/** The line of a crystal that has gone back to its group (submitQueue.ts). */
const line = (crystal: string) => `rights ${crystal}`;

type Save = (choice: Choice, done?: { onSuccess?: (now: Rights) => void; onError?: () => void }) => void;

/** who — an agent with rights of its own. draft — rights that are not given yet, with the choices made so far. */
export function RightsList(props: { who: string } | { draft: Rights; onChoose: (choice: Choice) => void }) {
  if ("who" in props) return <Saved who={props.who} />;
  const { draft, onChoose } = props;
  return (
    <Lists
      rights={draft}
      failure={null}
      given={false}
      save={(choice, done) => {
        onChoose(choice);
        done?.onSuccess?.(chosen(draft, choice));
      }}
    />
  );
}

function Saved({ who }: { who: string }) {
  const { t } = useTranslation();
  const { query, rights, save, failure } = useRights(who);
  if (rights)
    return (
      <Lists rights={rights} failure={failure} given save={(choice, done) => save.mutate(choice, done)} />
    );
  if (query.error)
    return (
      <RegionState
        state="error"
        message={errorText(query.error, t("region.offline"))}
        retry={() => void query.refetch()}
      />
    );
  return <RegionState state="loading" skeleton={<GrayRows />} />;
}

function Lists({
  rights,
  save,
  failure,
  given,
}: {
  rights: Rights;
  save: Save;
  failure: ReturnType<typeof useRights>["failure"];
  /** These rights are in force; otherwise nothing of them is left when the window closes. */
  given: boolean;
}) {
  const { t } = useTranslation();
  const { who } = rights;
  const root = useRef<HTMLDivElement>(null);
  const [find, setFind] = useState("");
  // the crystal of «Отдельный кристалл»: its row stands with the menu open; closed without a choice it goes again
  const [picked, setPicked] = useState<string | null>(null);
  const decided = useRef(false);

  const shown = rights.crystals.filter((c) => apart(rights, c) || c.id === picked);
  const alone = new Set(shown.map((c) => c.id));
  // a crystal alone in its sort is what the group says; one of several can be set apart
  const others = rights.crystals.filter(
    (c) => !alone.has(c.id) && rights.crystals.some((x) => x.sort === c.sort && x.id !== c.id),
  );
  const long = shown.length > ROWS;
  const needle = long ? find.trim().toLowerCase() : "";

  const count = useRef(shown.length);
  useEffect(() => {
    const fewer = shown.length < count.current;
    count.current = shown.length;
    // the list with the focus went away with its row: the place where a crystal is set apart takes it
    if (!fewer || document.activeElement !== document.body) return;
    root.current?.querySelector<HTMLElement>(".rights__more button")?.focus({ preventScroll: true });
  }, [shown.length]);

  // the way back of a crystal stands until the next choice, and no longer than a list that is not given yet
  const back = useRef<string | null>(null);
  const settled = () => {
    if (back.current) hush(line(back.current));
    back.current = null;
  };
  useEffect(
    () => () => {
      if (!given && back.current) hush(line(back.current));
    },
    [given],
  );

  const pick = (id: string) => {
    decided.current = false;
    settled();
    setPicked(id || null);
  };
  const choose = (c: RightsCrystal, mode: Mode) => {
    decided.current = true;
    settled();
    save(
      { crystal: c.id, mode },
      {
        onSuccess: (now) => {
          if (now.crystals.some((x) => x.id === c.id && apart(now, x))) return;
          if (c.id === picked) setPicked(null);
          if (mode === c.mode) return;
          back.current = c.id;
          const again = () => save({ crystal: c.id, mode: c.mode });
          say(line(c.id), t(`rights.back_${c.sort}`), t("rights.undo"), again);
        },
      },
    );
  };

  const refused = (at: string) =>
    failure?.at === at && <span role="alert">{errorText(failure.error, t("region.offline"))}</span>;
  const names = (list: RightsCrystal[]) =>
    list.length > NAMES ? t("rights.crystals", { count: list.length }) : list.map((c) => c.name).join(", ");
  const place = (c: RightsCrystal) => {
    if (c.server !== "service") return t(`rights.server_${c.server}`);
    if (c.memory && who === CATALYST) return t("rights.memory");
    return c.folder ? t("rights.folder", { name: c.folder }) : t(`rights.one_${c.sort}`);
  };
  /** The mark after the name of a group and its words. */
  const info = (sort: Sort) => {
    if (sort === "cloud")
      return rights.cloud.mode === "service" && { info: t("rights.cloud_info"), tone: "warning" as const };
    // a program of this computer keeps to its right by itself: who chooses «Нет» must not take it for a lock
    if (isProgram(who)) return { info: t("rights.program_info"), tone: "warning" as const };
    return { info: t("rights.own_info") };
  };
  const both = SORTS.map((sort) => {
    const all = rights.crystals.filter((c) => c.sort === sort);
    if (sort === "cloud" && !all.length) return null;
    const label = t(`rights.${sort}`);
    return (
      <Item
        key={sort}
        mark={<Icon name={sort === "cloud" ? "cloud" : "crystal"} />}
        name={label}
        {...info(sort)}
        state={names(all.filter((c) => !alone.has(c.id)))}
        fault={refused(sort)}
        action={
          <Select
            label={label}
            value={rights[sort].mode}
            onChange={(mode) => {
              settled();
              save({ sort, mode: mode as Mode });
            }}
          >
            {rightOptions(t, "service")}
          </Select>
        }
      />
    );
  });
  const rows = shown
    .filter((c) => c.id === picked || c.name.toLowerCase().includes(needle))
    .map((c) => (
      <Item
        key={c.id}
        mark={<Icon name={c.sort === "cloud" ? "cloud" : "crystal"} />}
        name={c.name}
        state={place(c)}
        fault={refused(c.id)}
        action={
          <Select
            label={c.name}
            value={c.effective}
            disabled={c.server === "deny"}
            defaultOpen={c.id === picked}
            onOpenChange={(open) => {
              if (!open && c.id === picked && !decided.current) setPicked(null);
            }}
            onChange={(mode) => choose(c, mode as Mode)}
          >
            {rightOptions(t, c.server)}
          </Select>
        }
      />
    ));
  const more = others.length > 0 && (
    <Item
      mark={<Icon name="plus" />}
      name={t("rights.another")}
      action={
        <Select
          className="rights__more"
          placeholder={t("rights.choose")}
          label={t("rights.another")}
          value=""
          onChange={pick}
          around={
            others.length > ROWS
              ? (list) => <SelectFind label={t("rights.find")}>{list}</SelectFind>
              : undefined
          }
        >
          {others.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      }
    />
  );
  if (!long)
    return (
      <div ref={root}>
        <Group short>
          <ul className="setlist">
            {both}
            {rows}
            {more}
          </ul>
        </Group>
      </div>
    );
  return (
    <div ref={root}>
      <Group short>
        <ul className="setlist">{both}</ul>
      </Group>
      <input
        className="fld rights__find"
        type="search"
        aria-label={t("rights.find")}
        placeholder={t("rights.find")}
        value={find}
        onChange={(e) => setFind(e.target.value)}
      />
      <Group short>
        <ul className="setlist">
          {rows}
          {more}
        </ul>
      </Group>
    </div>
  );
}
