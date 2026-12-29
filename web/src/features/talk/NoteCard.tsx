import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type KeyboardEvent, lazy, type RefObject, Suspense, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText, problemTitle } from "../../api/errors";
import { q } from "../../api/queries";
import { newNoteFolder } from "../../app/shell/folderTree";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { useAnew } from "../../ui/motion/useAnew";
import { type Crystal, useTarget } from "../crystals/choice";
import { sends, useEnterKey } from "../field/keys";
import { Body } from "../record/Body";
import { recordPath, wikiTarget } from "../record/ref";
import type { BodyEditorApi, Suggest } from "../write/BodyEditor";
import { remark } from "../write/submitQueue";
import { TITLE_MAX } from "../write/title";
import { useAutoGrow } from "../write/useAutoGrow";
import { leaveNote, writeNote } from "./api";
import { changeCard, comes, dropCard, type Words as Edited } from "./cards";
import { useArrival, useEdge, useSaid, useTall } from "./edge";
import { pathsOf, shortOf } from "./names";
import { Old } from "./Old";
import { Place } from "./Place";
import type { Offer, Turn } from "./rows";
import { historyKey, wrote } from "./sent";
import { coarse, useTools } from "./tools";

const BodyEditor = lazy(() => import("../write/BodyEditor"));

/** A card opened by a press takes no second one for a yes. */
const HASTY = 600;
const none: Suggest = { records: async () => [], objects: async () => [], tags: async () => [] };

/** Esc gives the words back that stood there when the cursor came. */
function useWords(value: string, change: (value: string) => void, write: () => void) {
  const hint = useEnterKey();
  const before = useRef(value);
  return {
    onFocus: () => {
      before.current = value;
    },
    onKeyDownCapture: (e: KeyboardEvent) => {
      const back = e.key === "Escape" && value !== before.current;
      if (!back && !sends(e.nativeEvent, hint)) return;
      e.preventDefault();
      e.stopPropagation();
      if (back) change(before.current);
      else if (!e.repeat) write();
    },
  };
}

function Title({ card, change, write }: Edits) {
  const { t } = useTranslation();
  const ref = useRef<HTMLTextAreaElement>(null);
  const keys = useWords(card.title, (title) => change({ title }), write);
  useAutoGrow(ref, card.title, 1, 4);
  return (
    <textarea
      ref={ref}
      className="tnote__t"
      rows={1}
      maxLength={TITLE_MAX}
      aria-label={t("talk.note.title")}
      placeholder={t("talk.note.title")}
      value={card.title}
      onChange={(e) => change({ title: e.target.value.replace(/\s*\n\s*/g, " ") })}
      onFocus={keys.onFocus}
      onKeyDownCapture={(e) => {
        keys.onKeyDownCapture(e);
        // a title has one line
        if (e.key === "Enter" && !e.nativeEvent.isComposing) e.preventDefault();
      }}
    />
  );
}

type Edits = {
  card: Offer;
  change: (patch: Partial<Edited>) => void;
  write: () => void;
};
/** Where the cursor goes in the text: to the letter that was pressed, or to its end. */
type Spot = { x: number; y: number } | "end";

function repeatsTitle({ title, text }: Offer) {
  return text.trim().replace(/\.$/, "") === title.trim().replace(/\.$/, "");
}

/** The text as a record shows it; where one presses it, it is written in. pen: the pencil of the card. */
function Text({ card, change, write, pen }: Edits & { pen: RefObject<(() => void) | null> }) {
  const { t } = useTranslation();
  const [edit, setEdit] = useState(false);
  const editor = useRef<BodyEditorApi>(null);
  const at = useRef<Spot>(undefined);
  const keys = useWords(card.text, (text) => change({ text }), write);
  const begin = () => {
    keys.onFocus();
    setEdit(true);
  };
  pen.current = () => {
    at.current = "end";
    if (editor.current) editor.current.focus("end");
    else begin();
  };
  const label = t("talk.note.text");
  const read = (
    <div inert>
      <Body text={card.text} target={wikiTarget} />
    </div>
  );
  if (edit)
    return (
      <div className="tnote__x" onKeyDownCapture={keys.onKeyDownCapture}>
        <Suspense fallback={read}>
          <BodyEditor
            ref={editor}
            value={card.text}
            onChange={(text) => change({ text })}
            label={label}
            placeholder=""
            suggest={none}
            live
            onReady={() => editor.current?.focus(at.current)}
          />
        </Suspense>
      </div>
    );
  if (repeatsTitle(card)) return null;
  return (
    // biome-ignore lint/a11y/useSemanticElements: the text of a record with its links and lists
    <div
      className="tnote__x"
      role="textbox"
      aria-multiline="true"
      aria-label={label}
      tabIndex={0}
      onPointerDown={(e) => {
        at.current = { x: e.clientX, y: e.clientY };
      }}
      onFocus={begin}
    >
      {read}
    </div>
  );
}

/** «Записано в «Идеи» ✓»: where the record is. */
function Written({ crystal, folder }: { crystal: Crystal | null; folder: string | null }) {
  const { t } = useTranslation();
  // another folder of this name can only be there when this one lies in some folder itself
  const inside = !!crystal && !!folder?.includes("/");
  const tree = useQuery({ ...q.folders({ crystal: crystal?.id }), enabled: inside });
  const name = crystal && shortOf(crystal, folder, pathsOf(tree.data?.folders ?? []));
  return (
    <span className="tnote__ok">
      <span>{name ? t("talk.note.written_to", { name }) : t("talk.note.written")}</span>
      <Icon name="tick" />
    </span>
  );
}

/** One frame, that of the field under it, and in it a small page of a record: title, text, what it is linked to. It
 * is as open to writing as the field, and nothing is written before the round arrow. */
function Frame({ turn, card, tall }: { turn: Turn; card: Offer; tall: RefObject<number> }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const tools = useTools();
  const { usual, crystals } = useTarget();
  const [busy, setBusy] = useState<"write" | "other" | null>(null);
  // his words were to be written at once, and the service has said no
  const [error, setError] = useState(() =>
    card.refused ? problemTitle(card.refused, 0, t("talk.note.left")) : "",
  );
  const box = useRef<HTMLElement>(null);
  const foot = useRef<HTMLDivElement>(null);
  const yes = useRef<HTMLButtonElement>(null);
  const pen = useRef<(() => void) | null>(null);
  const id = turn.id;
  const born = useArrival(id, box, yes);
  useEdge(box, `${card.state} ${!!error}`);
  useAnew(foot, card.state);
  useTall(box, tall);
  useSaid(box, error);

  const open = card.state === "offered";
  // a crystal that is no more has no name to say where the record is
  const crystal = crystals.find((c) => c.id === card.crystal) ?? (card.crystal && !open ? null : usual);
  const folder = card.folder ?? (card.crystal || !open ? null : newNoteFolder() || null);
  const change = (patch: Partial<Edited>) => {
    setError("");
    changeCard(id, patch);
  };
  // «Отменить» opens the card once more: one goes on from its arrow
  const again = useRef(false);
  useLayoutEffect(() => {
    if (!open || !again.current) return;
    again.current = false;
    born.current = Date.now();
    if (!coarse()) yes.current?.focus({ preventScroll: true });
  }, [open, born]);
  /** What was pressed may be gone by now: the cursor goes on, unless the person is somewhere else already. */
  const onward = (to: () => void) =>
    requestAnimationFrame(() => {
      const at = document.activeElement;
      if (!at || at === document.body || box.current?.contains(at)) to();
    });
  /** One thing at a time; what went wrong is said on the card. work: true — the card asks for nothing more. */
  const deed = async (what: "write" | "other", work: () => Promise<boolean>) => {
    if (busy) return;
    setBusy(what);
    setError("");
    let done = false;
    try {
      done = await work();
    } catch (e) {
      setError(errorText(e, t(what === "write" ? "talk.note.offline" : "region.offline")));
    } finally {
      setBusy(null);
    }
    onward(done ? tools.field : () => yes.current?.focus({ preventScroll: true }));
  };
  const write = () => {
    if (Date.now() - born.current < HASTY || !card.text.trim()) return;
    void deed("write", async () => {
      const next = await writeNote(id, {
        title: card.title.trim(),
        text: card.text,
        links: card.links.map((link) => link.ref),
        ...(crystal ? { crystal: crystal.id } : {}),
        ...(folder ? { folder } : {}),
      });
      dropCard(id);
      tools.put(next);
      wrote(qc);
      return true;
    });
  };
  const no = () =>
    void deed("other", async () => {
      tools.put(await leaveNote(id, true));
      return true;
    });
  /** Its record goes, and the card stands open again with what was written in it. */
  const undo = () =>
    void deed("other", async () => {
      const next = await leaveNote(id, false);
      const written = next.offer?.state === "written";
      again.current = !written;
      tools.put(next);
      wrote(qc);
      // it has changed since: what goes is seen on its page
      if (written) setError(t("talk.note.page"));
      return written;
    });
  /** It was deleted on its page, and is wanted after all. */
  const restore = () =>
    void deed("other", async () => {
      const { offer } = turn;
      if (!offer?.record) return false;
      const { done, skipped } = data(await api.POST("/records/back", { body: { refs: [offer.record] } }));
      // somebody has done it before: the card says so too
      const there = done.length > 0 || skipped[0]?.why === "already";
      if (there) tools.put({ ...turn, offer: { ...offer, state: "written" } });
      else setError(t("talk.note.failed"));
      void qc.invalidateQueries({ queryKey: historyKey(tools.scope, turn.thread) });
      wrote(qc);
      return there;
    });
  return (
    <section
      ref={box}
      className="tnote"
      aria-label={t("talk.note.new")}
      aria-busy={busy === "write" || undefined}
      data-state={card.state}
    >
      {open ? (
        <div inert={busy === "write"}>
          <Title card={card} change={change} write={write} />
          <span className="tnote__top">
            <IconButton
              icon="pencil"
              label={t("talk.note.edit")}
              placement="top"
              onPress={() => pen.current?.()}
            />
            <IconButton
              icon="close"
              label={t("talk.note.no")}
              placement="top"
              isDisabled={!!busy}
              onPress={no}
            />
          </span>
          <Text card={card} change={change} write={write} pen={pen} />
        </div>
      ) : (
        <div>
          <p className="tnote__t">
            {card.state === "written" && card.record ? (
              <Link {...recordPath(card.record)}>{card.title}</Link>
            ) : (
              card.title
            )}
          </p>
          {!repeatsTitle(card) && (
            <div className="tnote__x">
              <Body text={card.text} target={wikiTarget} />
            </div>
          )}
        </div>
      )}
      {card.links.length > 0 && (
        <ul className="tnote__links" aria-label={t("talk.note.links")}>
          {card.links.map((link) => (
            <li key={link.ref}>
              <Link className="tnote__link" {...recordPath(link.ref)}>
                <Icon name="link" />
                <span>{link.label}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p className="tnote__bad" role="alert">
          {error}
        </p>
      )}
      <div ref={foot} className="tnote__foot">
        {open ? (
          <>
            {crystal && (
              <span className="tnote__to">
                {t("talk.note.into")}{" "}
                <Place
                  crystal={crystal}
                  folder={folder}
                  crystals={crystals}
                  busy={!!busy}
                  change={(to, path) => change({ crystal: to, folder: path })}
                />
              </span>
            )}
            <IconButton
              ref={yes}
              className="tnote__yes"
              icon="sendUp"
              label={t("talk.note.yes")}
              placement="top"
              isDisabled={!card.text.trim()}
              isPending={busy === "write"}
              onPress={write}
            />
          </>
        ) : (
          <>
            {card.state === "written" ? (
              <Written crystal={crystal} folder={folder} />
            ) : (
              <span className="tnote__ok">{t("talk.note.gone")}</span>
            )}
            {!card.settled && (
              <IconButton
                className="tic"
                icon="undo"
                label={t(card.state === "written" ? "talk.note.undo" : "talk.note.back")}
                placement="top"
                isDisabled={!!busy}
                onPress={card.state === "written" ? undo : restore}
              />
            )}
          </>
        )}
      </div>
    </section>
  );
}

/** What becomes a record, under the words it came of. */
export function NoteCard({ turn, card }: { turn: Turn; card: Offer }) {
  const { t } = useTranslation();
  const tools = useTools();
  const tall = useRef(0);
  const back = async () => tools.put(await leaveNote(turn.id, false));
  if (card.state !== "left") return <Frame turn={turn} card={card} tall={tall} />;
  return (
    <Old
      words={t("talk.note.left")}
      tall={tall}
      back={() => {
        comes(turn.id, true);
        back().catch((e) => remark(errorText(e, t("region.offline")), true));
      }}
    />
  );
}
