// Under the title of a record: what Catalyst did at its words, what he left there, the wish to look again, and one
// question (amemo/catalyst/marks.py). An answer stands in the place of its question for a moment, with «Вернуть».
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { addStrings } from "../../app/i18n";
import { Unfold } from "../../ui/Fold";
import { IconButton } from "../../ui/IconButton";
import { Leaving } from "../../ui/Leaving";
import { pickText } from "../../ui/lang";
import { useKeeper } from "../keeper/power";
import { landOwnSaves } from "../write/afterOwnSaves";
import { failed, remark, UNDO_MS } from "../write/submitQueue";
import { CatalystLine, type Rec } from "./CatalystLine";
import en from "./notes-i18n/en.json";
import ru from "./notes-i18n/ru.json";
import type { Payload } from "./Properties";
import { PickWindow, type Question, RecordQuestion, type Said } from "./RecordQuestion";
import "./notes.css";

addStrings({ ru, en });

type S = components["schemas"];

/** The names of what an undo left as it is now: more than these make no line. */
const NAMED = 3;

function PendingCheck() {
  const { t } = useTranslation();
  const { power } = useKeeper(false);
  if (power.state === "none") return t("notes.disconnected");
  if (power.state === "off") return t("keeper.idle");
  return t("notes.waits");
}

export default function CatalystNotes({ view }: { view: S["RecordView"] }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  // one deed at a time: a second press does nothing, and no button loses the focus by it
  const busy = useRef(false);
  const [undoing, setUndoing] = useState<string>();
  const [done, setDone] = useState<{ text: string; changeset: string } | null>(null);
  // the question just answered: the record is read again a moment later
  const [answered, setAnswered] = useState("");
  // the person to name another one instead of
  const [wrong, setWrong] = useState<Rec | null>(null);
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const record = view.ref;
  const line = view.catalyst;
  const marks = view.marks ?? [];
  const look = marks.find((m) => m.kind === "again");
  const ask = marks.find((m): m is Question => m.kind !== "again" && m.id !== answered);

  useEffect(() => {
    if (!done) return;
    back.current?.focus();
    const timer = setTimeout(() => {
      leave(box.current);
      setDone(null);
    }, UNDO_MS);
    return () => clearTimeout(timer);
  }, [done]);

  const run = async (deed: () => Promise<unknown>, changeset?: string) => {
    if (busy.current) return;
    busy.current = true;
    setUndoing(changeset);
    try {
      await landOwnSaves(record);
      await deed();
    } catch (e) {
      failed(errorText(e, t("region.offline")));
      // answered in another window, or the text is another one by now
      if (e instanceof ApiError) void qc.invalidateQueries({ queryKey: q.record(record).queryKey });
    } finally {
      busy.current = false;
      setUndoing(undefined);
    }
  };
  const said = (r: S["NoteAnswered"], text: string) => {
    const many = r.records > 1 ? `, ${t("notes.in_records", { count: r.records })}` : "";
    setDone({ text: text + many, changeset: r.changeset });
    void qc.invalidateQueries();
  };
  const answer = (mark: Question, { answer, to, name }: Said) =>
    run(async () => {
      const r = data(
        await api.POST("/marks/{id}/answer", {
          params: { path: { id: mark.id } },
          body: { answer, ...(to ? { to: to.ref } : {}), ...(name ? { name } : {}) },
        }),
      );
      setAnswered(mark.id);
      const asked = mark.name ?? mark.word;
      // «a new one» was there already: no second card is made
      if (r.to) return said(r, t("notes.done.bound", { name: asked, to: r.to.label }));
      const key = answer === "bound" && mark.kind === "link" ? "link" : answer;
      said(r, t(`notes.done.${key}`, { name: name ?? asked, to: to?.label }));
    });
  /** He named the wrong person here: another one, a new one, or nobody. */
  const correct = (person: Rec, { answer, to, name }: Said) =>
    run(async () => {
      const r = data(
        await api.POST("/records/{ref}/person", {
          params: { path: { ref: record } },
          body: { person: person.ref, ...(to ? { to: to.ref } : {}), ...(name ? { name } : {}) },
        }),
      );
      said(r, t(`notes.done.${answer}`, { name: name ?? person.label, to: to?.label }));
    });
  const nameOf = async (ref: string) => {
    const other = await qc.fetchQuery(q.record(ref)).catch(() => null);
    const label = (other?.payload as unknown as Payload | undefined)?.label;
    return t("notes.quoted", { name: pickText(label, i18n.language) || ref });
  };
  /** The whole package goes. What was changed since stays as it is now, and its name is said. */
  const takeBack = (changeset: string) =>
    run(async () => {
      const r = data(
        await api.POST("/changesets/{id}/revert", { params: { path: { id: changeset } }, body: {} }),
      );
      const kept = new Set(r.skipped.filter((x) => x.why === "changed_later").map((x) => x.ref));
      const names = await Promise.all([...kept].slice(0, NAMED).map(nameOf));
      leave(box.current);
      setDone(null);
      setAnswered("");
      await qc.invalidateQueries();
      remark(names.length ? t("notes.undone_but", { names: names.join(", ") }) : t("notes.undone"));
    }, changeset);
  const again = () =>
    run(async () => {
      data(
        await api.POST("/records/{ref}/marks", {
          params: { path: { ref: record } },
          body: { kind: "again" },
        }),
      );
      leave(box.current);
      await qc.invalidateQueries({ queryKey: q.record(record).queryKey });
    });
  const notNeeded = (mark: string) =>
    run(async () => {
      await api.DELETE("/records/{ref}/marks/{id}", { params: { path: { ref: record, id: mark } } });
      leave(box.current);
      await qc.invalidateQueries({ queryKey: q.record(record).queryKey });
    });

  const left = new Set(line?.left.map((x) => t(`notes.left.${x.why}`, { say: x.say })));
  return (
    <div ref={box} className="catnotes">
      {line?.changeset && (
        <CatalystLine
          acts={line.acts}
          undoing={undoing === line.changeset}
          onUndo={() => line.changeset && takeBack(line.changeset)}
          onAgain={look?.state === "open" ? undefined : again}
          onOther={setWrong}
          onNobody={(person) => correct(person, { answer: "not_person" })}
        />
      )}
      {[...left].map((text) => (
        <p key={text} className="catline">
          {text}
        </p>
      ))}
      {look && (
        <p className="catline">
          {look.state === "open" ? <PendingCheck /> : t("notes.same")}
          {look.state === "open" && (
            <IconButton icon="cross" label={t("notes.not_needed")} onPress={() => notNeeded(look.id)} />
          )}
        </p>
      )}
      <Unfold open={!!done}>
        {done && (
          <p className="catask__done">
            <span id={id}>{done.text}</span>{" "}
            <span className="catline__acts">
              <button
                ref={back}
                type="button"
                className="smallbtn"
                aria-describedby={id}
                aria-busy={undoing === done.changeset || undefined}
                onClick={() => takeBack(done.changeset)}
              >
                {t("notes.undo")}
              </button>
            </span>
          </p>
        )}
      </Unfold>
      {ask && !done && <RecordQuestion key={ask.id} mark={ask} onAnswer={(it) => answer(ask, it)} />}
      <Leaving>
        {wrong && (
          <PickWindow
            title={t("notes.someone_else")}
            person
            onClose={() => setWrong(null)}
            onPick={(to) => {
              setWrong(null);
              void correct(wrong, { answer: "bound", to });
            }}
            onNew={(name) => {
              setWrong(null);
              void correct(wrong, { answer: "new", name });
            }}
          />
        )}
      </Leaving>
    </div>
  );
}

/** What had the focus goes: the title of the page takes it. */
function leave(box: HTMLElement | null) {
  if (box?.contains(document.activeElement)) document.getElementById("rec-title")?.focus();
}
