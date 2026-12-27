// «Кристаллы» of one agent: a right for all own crystals, one for all cloud ones, and below only the crystals that
// differ. The same control for Catalyst, a program, a site and a key: saved at once. In the window where a site or a
// new key is about to be let in nothing is saved: the choices go to the caller, and the list shows them.
import { Button } from "@heroui/react";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { RegionState } from "../../ui/RegionState";
import { Select } from "../../ui/Select";
import { Group, Row } from "../settings/Row";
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
  useRights,
} from "./rights";
import "./i18n/load";

/** So many names stand under a group; more are counted. */
const NAMES = 3;
/** So many separate rows need no search. */
const ROWS = 8;

type Save = (choice: Choice, done?: { onSuccess?: (now: Rights) => void; onError?: () => void }) => void;

/** who — an agent with rights of its own. draft — rights that are not given yet, with the choices made so far. */
export function RightsList(props: { who: string } | { draft: Rights; onChoose: (choice: Choice) => void }) {
  if ("who" in props) return <Saved who={props.who} />;
  const { draft, onChoose } = props;
  return (
    <Lists
      rights={draft}
      failure={null}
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
    return <Lists rights={rights} failure={failure} save={(choice, done) => save.mutate(choice, done)} />;
  if (query.error)
    return (
      <RegionState
        state="error"
        message={errorText(query.error, t("region.offline"))}
        retry={() => void query.refetch()}
      />
    );
  return <RegionState state="loading" />;
}

function Lists({
  rights,
  save,
  failure,
}: {
  rights: Rights;
  save: Save;
  failure: ReturnType<typeof useRights>["failure"];
}) {
  const { t } = useTranslation();
  const { who } = rights;
  const root = useRef<HTMLDivElement>(null);
  const said = useId();
  const [find, setFind] = useState("");
  // the crystal of «Ещё кристалл»: its row stands with the menu open; closed without a choice it goes again
  const [picked, setPicked] = useState<string | null>(null);
  const decided = useRef(false);
  // the crystal that has just gone back to its group, with the right it had: the way back stands in its row until the
  // next choice. Not in a toast: it lies under the window of the settings, where it is neither read nor pressed
  const [left, setLeft] = useState<{ crystal: string; mode: Mode } | null>(null);
  const leftRow = useRef<HTMLDivElement>(null);

  const shown = rights.crystals.filter((c) => apart(rights, c) || c.id === picked);
  const alone = new Set(shown.map((c) => c.id));
  const gone = left && !alone.has(left.crystal) ? left : null;
  // a crystal alone in its sort is what the group says; one of several can be set apart
  const others = rights.crystals.filter(
    (c) => !alone.has(c.id) && rights.crystals.some((x) => x.sort === c.sort && x.id !== c.id),
  );
  const long = shown.length > ROWS;
  const needle = long ? find.trim().toLowerCase() : "";

  const count = useRef(shown.length);
  useEffect(() => {
    const more = shown.length - count.current;
    count.current = shown.length;
    // the control with the focus went away: the one in its place takes it, else the place where a crystal is set apart
    if (!more || (more > 0 && !left) || document.activeElement !== document.body) return;
    const at = leftRow.current ?? root.current?.querySelector(".rights__more");
    at?.querySelector("button")?.focus({ preventScroll: true });
  }, [shown.length, left]);

  const pick = (id: string) => {
    decided.current = false;
    setLeft(null);
    setPicked(id || null);
  };
  const choose = (c: RightsCrystal, mode: Mode) => {
    decided.current = true;
    const next = chosen(rights, { crystal: c.id, mode });
    const follows = next.crystals.some((x) => x.id === c.id && !apart(next, x));
    setLeft(follows && mode !== c.mode ? { crystal: c.id, mode: c.mode } : null);
    save(
      { crystal: c.id, mode },
      {
        onSuccess: (now) => {
          if (c.id === picked && now.crystals.some((x) => x.id === c.id && !apart(now, x))) setPicked(null);
        },
        onError: () => setLeft(null),
      },
    );
  };

  const refused = (at: string) =>
    failure?.at === at && (
      <span className="fielderr" role="alert">
        {errorText(failure.error, t("region.offline"))}
      </span>
    );
  const names = (list: RightsCrystal[]) =>
    list.length > NAMES ? t("rights.crystals", { count: list.length }) : list.map((c) => c.name).join(", ");
  const place = (c: RightsCrystal) => {
    if (c.server !== "service") return t(`rights.server_${c.server}`);
    if (c.memory && who === CATALYST) return t("rights.memory");
    return c.folder ? t("rights.folder", { name: c.folder }) : t(`rights.one_${c.sort}`);
  };
  const own = isProgram(who) ? "rights.program_info" : "rights.own_info";
  return (
    <div ref={root}>
      <Group>
        {SORTS.map((sort) => {
          const all = rights.crystals.filter((c) => c.sort === sort);
          if (sort === "cloud" && !all.length) return null;
          const label = t(`rights.${sort}`);
          const shared = sort === "cloud" && rights.cloud.mode === "service";
          return (
            <Row
              key={sort}
              label={label}
              info={sort === "own" ? t(own) : shared ? t("rights.cloud_info") : undefined}
              tone={shared ? "warning" : undefined}
              hint={refused(sort) || names(all.filter((c) => !alone.has(c.id)))}
            >
              <Select
                label={label}
                value={rights[sort].mode}
                onChange={(mode) => {
                  setLeft(null);
                  save({ sort, mode: mode as Mode });
                }}
              >
                {rightOptions(t, "service", sort === "cloud" && who === CATALYST)}
              </Select>
            </Row>
          );
        })}
      </Group>
      {(shown.length > 0 || others.length > 0 || gone) && (
        <Group title={t("rights.apart")}>
          {long && (
            <div className="setblock">
              <input
                className="fld"
                type="search"
                aria-label={t("rights.find")}
                placeholder={t("rights.find")}
                value={find}
                onChange={(e) => setFind(e.target.value)}
              />
            </div>
          )}
          {rights.crystals
            .filter((c) => alone.has(c.id) || c.id === gone?.crystal)
            .filter((c) => c.id === picked || c.name.toLowerCase().includes(needle))
            .map((c) =>
              c.id === gone?.crystal ? (
                <Row
                  key={c.id}
                  ref={leftRow}
                  label={c.name}
                  hint={
                    refused(c.id) || (
                      <span id={said} role="status">
                        {t(`rights.back_${c.sort}`)}
                      </span>
                    )
                  }
                >
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={`${t("rights.undo")}: ${c.name}`}
                    aria-describedby={said}
                    onPress={() => save(gone, { onSuccess: () => setLeft(null) })}
                  >
                    {t("rights.undo")}
                  </Button>
                </Row>
              ) : (
                <Row
                  key={c.id}
                  ref={c.id === left?.crystal ? leftRow : undefined}
                  label={c.name}
                  hint={refused(c.id) || place(c)}
                >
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
                    {rightOptions(t, c.server, c.sort === "cloud" && who === CATALYST)}
                  </Select>
                </Row>
              ),
            )}
          {others.length > 0 && (
            <Row label={t("rights.another")}>
              <Select className="rights__more" label={t("rights.another")} value="" onChange={pick}>
                <option value="">{t("rights.choose")}</option>
                {others.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </Row>
          )}
        </Group>
      )}
    </div>
  );
}
