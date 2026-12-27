// The one strip on a record (screen 1 of the spec «Версии одной записи»): at most one, in the place of the old sync
// strip, in this order — not accepted by the server; lost on the server; a suggestion waits; apart; newer in the
// cloud; mine newer; no connection. The version states come with the record (RecordView.versions: the service
// decides state and rights) and are drawn by the lazy VersionStrip with its words; the states of the exchange stay
// with RecordSyncBanner. This file is in the main chunk: it only decides which strip, and keeps the line after an
// action (its undo) when the strip itself is gone. The line of who edits («Сейчас», `live`) stands before the
// failed exchange and the version: unsaved text; who edits; a failed exchange; the version.
import { type ReactNode, Suspense, useState } from "react";
import type { components } from "../../api/schema";
import { RecordSyncBanner, type useRecordTeam } from "../team/RecordSync";
import { VersionStrip } from "./lazy";

type View = components["schemas"]["RecordView"];
type Versions = NonNullable<View["versions"]>;

/** After an action: its sentence and, when it can be undone, the undo (which answers with its own sentence). */
export interface Done {
  text: string;
  undo?: { label: string; run: () => Promise<string> };
}

/** Does the record show a version strip: a state that asks something of the person, never after «Оставить мою»
 * (then only the dot on the versions icon), never «same», «gone» or a retired own record. */
export function stripShown(v: Versions | undefined): boolean {
  const o = v?.other;
  if (!v || !o) return false;
  if (o.mine) return true;
  if (o.kept) return false;
  switch (o.state) {
    case "newer":
    case "apart_clean":
    case "apart_same":
    case "retired":
    case "unknown":
    case "suggested_mine":
    case "suggested_other":
      return true;
    case "mine_newer":
      // a member who may send; never a reader
      return v.send_off !== "reader" && (v.can.send || v.can.keep);
    default:
      return false;
  }
}

export function VersionBar({
  view,
  label,
  team,
  onEdit,
  onVersions,
  live,
}: {
  view: View;
  /** The record's title, for the dialogs of the sync strip. */
  label: string;
  team: ReturnType<typeof useRecordTeam>;
  onEdit: () => void;
  /** Open the screen «Версии», at a dot when given. */
  onVersions: (at?: string, step?: "merge", base?: "taken") => void;
  /** Who edits the record now (features/live): first in the strip. */
  live?: ReactNode;
}) {
  const [done, setDone] = useState<Done | null>(null);
  const [busy, setBusy] = useState(false);
  const syncFirst = team.rec?.state === "rejected" || team.rec?.state === "lost";
  const strip = !syncFirst && stripShown(view.versions);
  const line = done && (
    <p className="recsync__status vstrip__done" role="status">
      {done.text}
      {done.undo && (
        <button
          type="button"
          className="linkbtn"
          disabled={busy}
          onClick={async () => {
            const undo = done.undo;
            if (!undo) return;
            setBusy(true);
            try {
              setDone({ text: await undo.run() });
            } finally {
              setBusy(false);
            }
          }}
        >
          {done.undo.label}
        </button>
      )}
    </p>
  );
  if (strip)
    return (
      <>
        {live}
        <Suspense fallback={null}>
          <VersionStrip view={view} onVersions={onVersions} onDone={setDone} />
        </Suspense>
        {line}
      </>
    );
  return (
    <>
      {live}
      {view.crystal && (
        <RecordSyncBanner
          recordRef={view.ref}
          label={label}
          crystal={view.crystal}
          remote={team.remote}
          rec={team.rec}
          why={team.change}
          onEdit={onEdit}
          onCompare={() => onVersions()}
        />
      )}
      {line}
    </>
  );
}
