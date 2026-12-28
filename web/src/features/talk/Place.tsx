import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Focusable } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { atButton, FrameMenu, type MenuPlace, type MenuRow, type MenuRows } from "../../app/shell/FrameMenu";
import { Tip } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { type Crystal, sortCrystals } from "../crystals/choice";
import { writeGate } from "../team/state";
import { pathsOf, shortOf, wholeOf } from "./names";

/** Where the card is written to: the name of the place is the button, the whole way there its hint. */
export function Place({
  crystal,
  folder,
  whole,
  crystals,
  busy,
  change,
}: {
  crystal: Crystal;
  folder: string | null;
  /** A crystal as a whole: its folders are not asked about. */
  whole?: boolean;
  crystals: readonly Crystal[];
  busy?: boolean;
  change: (crystal: string, folder: string | null) => void;
}) {
  const { t, i18n } = useTranslation();
  const [menu, setMenu] = useState<MenuPlace | null>(null);
  const tree = useQuery({ ...q.folders({ crystal: crystal.id }), enabled: !whole });
  const folders = whole ? [] : pathsOf(tree.data?.folders ?? []);
  const choices = crystals.filter(
    (c) => c.id === crystal.id || (c.purpose !== "catalyst" && !writeGate(c.remote).create),
  );
  const words = (
    <>
      {crystal.remote && <Icon name="cloud" />}
      <span>{t("talk.note.name", { name: shortOf(crystal, folder, folders) })}</span>
    </>
  );
  if (choices.length < 2 && !folders.length) return <span className="tnote__place">{words}</span>;
  const row = (path: string | null): MenuRow => ({
    id: path ?? "-",
    label: path === null ? t("talk.note.root") : path.split("/").join(" › "),
    current: path === folder,
    run: () => change(crystal.id, path),
  });
  const rows: MenuRows =
    choices.length < 2
      ? []
      : sortCrystals(choices, i18n.language).map(
          (c): MenuRow => ({
            id: c.id,
            label: c.name,
            mark: c.remote ? "cloud" : "crystal",
            current: c.id === crystal.id,
            // its folders come under it
            stays: true,
            run: () => c.id !== crystal.id && change(c.id, null),
          }),
        );
  if (folders.length) rows.push(...(rows.length ? (["-"] as const) : []), row(null), ...folders.map(row));
  const way = wholeOf(crystal, folder);
  return (
    <>
      <Tip text={way} placement="top">
        <Focusable>
          <button
            type="button"
            className="tnote__place"
            disabled={busy}
            aria-label={t("talk.note.place", { name: way })}
            aria-haspopup="menu"
            aria-expanded={!!menu}
            onClick={(e) => setMenu(menu ? null : atButton(e))}
          >
            {words}
            <Icon name="down" size={12} />
          </button>
        </Focusable>
      </Tip>
      <FrameMenu place={menu} label={t("talk.note.where")} rows={rows} onClose={() => setMenu(null)} />
    </>
  );
}
