// «Кристаллы» of one agent: a right for all own crystals, one for all cloud ones, and below only the crystals that
// differ. The same control for Catalyst and for every program; saved at once.
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { RegionState } from "../../ui/RegionState";
import { Select } from "../../ui/Select";
import { Group, Row } from "../settings/Row";
import { enqueue } from "../write/submitQueue";
import {
  apart,
  CATALYST,
  MODES,
  type Mode,
  type Rights,
  type RightsCrystal,
  SORTS,
  useRights,
  wider,
} from "./rights";
import "./i18n/load";

/** So many names stand under a group; more are counted. */
const NAMES = 3;
/** So many separate rows need no search. */
const ROWS = 8;

export function RightsList({ who }: { who: string }) {
  const { t } = useTranslation();
  const state = useRights(who);
  if (state.rights) return <Lists who={who} rights={state.rights} state={state} />;
  if (state.query.error)
    return (
      <RegionState
        state="error"
        message={errorText(state.query.error, t("region.offline"))}
        retry={() => void state.query.refetch()}
      />
    );
  return <RegionState state="loading" />;
}

function Lists({
  who,
  rights,
  state: { save, failure, restore },
}: {
  who: string;
  rights: Rights;
  state: ReturnType<typeof useRights>;
}) {
  const { t } = useTranslation();
  const root = useRef<HTMLDivElement>(null);
  const [find, setFind] = useState("");
  // the crystal of «Ещё кристалл»: its row stands with the menu open; closed without a choice it goes again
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

  const rows = useRef(shown.length);
  useEffect(() => {
    // the row went away together with its menu: the focus goes to where a crystal is set apart
    if (shown.length < rows.current && document.activeElement === document.body)
      root.current?.querySelector<HTMLElement>(".rights__more button")?.focus({ preventScroll: true });
    rows.current = shown.length;
  }, [shown.length]);

  const pick = (id: string) => {
    decided.current = false;
    setPicked(id || null);
  };
  const choose = (c: RightsCrystal, mode: Mode) => {
    decided.current = true;
    const back = { crystal: c.id, mode: c.mode };
    save.mutate(
      { crystal: c.id, mode },
      {
        onSuccess: (now) => {
          const saved = now.crystals.find((x) => x.id === c.id);
          if (!saved || apart(now, saved)) return;
          if (c.id === picked) setPicked(null);
          // the row has gone: say where the crystal is now, with the way back
          const what = t(`rights.back_${c.sort}`, { name: c.name });
          enqueue({
            label: c.id,
            what,
            toast: what,
            kind: "rights",
            about: [],
            body: { proposals: [], links: [] },
            apply: async () => {},
            revert: () => restore(back),
          });
        },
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
  // Catalyst only reads cloud crystals as yet: the service refuses more (amemo/rights.py, choose)
  const options = (cloud: boolean, server: Mode) =>
    MODES.map((mode) => (
      <option
        key={mode}
        value={mode}
        disabled={wider(mode, server) || (mode === "service" && cloud && who === CATALYST)}
      >
        {t(`rights.${mode}`)}
      </option>
    ));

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
              info={sort === "own" ? t("rights.own_info") : shared ? t("rights.cloud_info") : undefined}
              tone={shared ? "warning" : undefined}
              hint={refused(sort) || names(all.filter((c) => !alone.has(c.id)))}
            >
              <Select
                label={label}
                value={rights[sort].mode}
                onChange={(mode) => save.mutate({ sort, mode: mode as Mode })}
              >
                {options(sort === "cloud", "service")}
              </Select>
            </Row>
          );
        })}
      </Group>
      {(shown.length > 0 || others.length > 0) && (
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
          {shown
            .filter((c) => c.id === picked || c.name.toLowerCase().includes(needle))
            .map((c) => (
              <Row key={c.id} label={c.name} hint={refused(c.id) || place(c)}>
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
                  {options(c.sort === "cloud", c.server)}
                </Select>
              </Row>
            ))}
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
