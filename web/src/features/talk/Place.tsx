import { useQuery } from "@tanstack/react-query";
import { Suspense, useState } from "react";
import { Focusable } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { atButton, FrameMenu, type MenuPlace, type MenuRow } from "../../app/shell/FrameMenu";
import { Tip } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { Leaving } from "../../ui/Leaving";
import { type Crystal, sortCrystals } from "../crystals/choice";
import { writeGate } from "../team/state";
import { MoveDialog } from "../write/move";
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
  const [choosing, choose] = useState(false);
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
  const rows = whole
    ? sortCrystals(choices, i18n.language).map(
        (c): MenuRow => ({
          id: c.id,
          label: c.name,
          mark: c.remote ? "cloud" : "crystal",
          current: c.id === crystal.id,
          run: () => c.id !== crystal.id && change(c.id, null),
        }),
      )
    : [];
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
            aria-haspopup={whole ? "menu" : "dialog"}
            aria-expanded={whole ? !!menu : choosing}
            onClick={(e) => (whole ? setMenu(menu ? null : atButton(e)) : choose(true))}
          >
            {words}
            <Icon name="down" size={12} />
          </button>
        </Focusable>
      </Tip>
      {whole ? (
        <FrameMenu
          place={menu}
          label={t("talk.note.where")}
          rows={rows}
          onClose={() => setMenu(null)}
          className="fmenu--place"
        />
      ) : (
        <Suspense fallback={null}>
          <Leaving>
            {choosing && (
              <MoveDialog
                of={{ place: { crystal: crystal.id, path: folder ?? "" } }}
                placeTitle={t("talk.note.where")}
                onClose={() => choose(false)}
                onMove={(path, id) => {
                  if (id && !busy) change(id, path);
                }}
              />
            )}
          </Leaving>
        </Suspense>
      )}
    </>
  );
}
