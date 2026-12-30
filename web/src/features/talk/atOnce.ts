// «Записать» on words that have just been read: a card would only show them a second time, so they are written at once.
// The message over the field says where to and takes them back.
import type { QueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { newNoteFolder } from "../../app/shell/folderTree";
import { langOf, textLang } from "../../ui/lang";
import type { Crystal } from "../crystals/choice";
import { remark, say } from "../write/submitQueue";
import { titleOf } from "../write/title";
import { submitBatch } from "../write/useSubmit";
import { leaveNote, writeNote } from "./api";
import { withoutTitle } from "./cards";
import { pathsOf, shortOf } from "./names";
import { restOf, type Turn, tied } from "./rows";
import { wrote } from "./sent";

/** crystal: where a new thought of the person goes. */
type Who = { qc: QueryClient; t: TFunction; crystal: Crystal | null };

/** «Записано в «Идеи»» */
async function writtenTo({ qc, t, crystal }: Who, folder: string | null) {
  if (!crystal) return t("talk.note.written");
  const inside = folder?.includes("/");
  const tree = inside && (await qc.ensureQueryData(q.folders({ crystal: crystal.id })).catch(() => null));
  return t("talk.note.written_to", { name: shortOf(crystal, folder, tree ? pathsOf(tree.folders) : []) });
}

/** The words of the person, letter for letter. */
export async function writeMine(text: string, language: string, who: Who) {
  const title = titleOf(text);
  const slot = textLang(text, langOf(language));
  const label = { [slot]: title };
  const payload = {
    ref: "@n0",
    kind: "note",
    basis: "author",
    label,
    summary_plain: label,
    body: { [slot]: text },
  };
  const toast = await writtenTo(who, newNoteFolder() || null);
  submitBatch(
    who.qc,
    who.crystal?.id ?? null,
    { proposals: [{ target: "atom", payload, record_id: null }] },
    { label: title, what: title, kind: "note", about: [], toast, talk: true },
  );
}

const going = new Set<string>();

/** An answer: its theme is the title and is not said again in the text; its lists, tables and links stay. */
export async function writeAnswer(turn: Turn, put: (turn: Turn) => void, who: Who) {
  const { qc, t, crystal } = who;
  if (going.has(turn.id)) return;
  going.add(turn.id);
  const sorry = (e: unknown) => remark(errorText(e, t("talk.note.offline")), true);
  try {
    const text = tied(turn.answer, turn.sources);
    const title = turn.theme?.trim() ?? "";
    const folder = newNoteFolder();
    const next = await writeNote(turn.id, {
      title,
      text: withoutTitle(text, title),
      links: restOf(text, turn.sources).rest.map((source) => source.ref),
      ...(crystal ? { crystal: crystal.id } : {}),
      ...(folder ? { folder } : {}),
    });
    put(next);
    wrote(qc);
    const back = async () => {
      const old = await leaveNote(turn.id, false);
      put(old);
      wrote(qc);
      // it has changed since: what goes is seen on its page
      if (old.offer?.state === "written") remark(t("talk.note.page"), true);
    };
    const toast = await writtenTo(who, next.offer?.folder ?? null);
    say(turn.id, toast, t("talk.note.undo"), () => void back().catch(sorry), true);
  } catch (e) {
    sorry(e);
  } finally {
    going.delete(turn.id);
  }
}
