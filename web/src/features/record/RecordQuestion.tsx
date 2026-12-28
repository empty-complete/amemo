// What Catalyst asks at a record: who a name means, or what to link to. One question, at most four buttons, one press.
// Not answering costs nothing: there is no «Позже».
import { Button } from "@heroui/react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { components } from "../../api/schema";
import { Window } from "../../ui/Window";
import { RecordPick } from "../team-work/RecordPick";
import type { Rec } from "./CatalystLine";

type Mark = components["schemas"]["NoteMark"];
export type Question = Mark & { kind: "who" | "which" | "link" };
export interface Said {
  answer: "bound" | "new" | "not_person" | "nothing";
  to?: Rec;
  /** Of the new person, when it is not the name of the question. */
  name?: string;
}

/** The candidates beside «Другой…» and «Не человек»: with them four buttons. */
const NEAR = 2;
const PICK = { who: "notes.choose", which: "notes.other", link: "notes.find" };

export function RecordQuestion({
  mark,
  onAnswer,
}: {
  mark: Question;
  onAnswer: (said: Said) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [picking, setPicking] = useState(false);
  const link = mark.kind === "link";
  const name = mark.name ?? mark.word ?? "";
  const question = t(`notes.ask.${mark.kind}`, { name });
  const say = (said: Said) => {
    setPicking(false);
    onAnswer(said);
  };
  return (
    <section className="catask" aria-labelledby={id}>
      <p id={id}>{question}</p>
      <div className="catask__acts">
        {(mark.options ?? []).slice(0, NEAR).map((o) => (
          <Button key={o.ref} size="sm" variant="secondary" onPress={() => say({ answer: "bound", to: o })}>
            {o.label}
            {o.hint && <span className="muted">{o.hint}</span>}
          </Button>
        ))}
        {mark.kind === "who" && (
          <Button size="sm" variant="secondary" onPress={() => say({ answer: "new" })}>
            {t("notes.new")}
          </Button>
        )}
        <Button size="sm" variant="secondary" onPress={() => setPicking(true)}>
          {t(PICK[mark.kind])}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onPress={() => say({ answer: link ? "nothing" : "not_person" })}
        >
          {t(link ? "notes.nothing" : "notes.nobody")}
        </Button>
      </div>
      <PickWindow
        title={question}
        start={name}
        person={!link}
        open={picking}
        onClose={() => setPicking(false)}
        onPick={(to) => say({ answer: "bound", to })}
        onNew={(typed) => say({ answer: "new", name: typed })}
      />
    </section>
  );
}

/** One record out of all, or one person; the last row makes a new person with the typed name. */
export function PickWindow({
  title,
  start = "",
  person,
  open = true,
  onClose,
  onPick,
  onNew,
}: {
  title: string;
  start?: string;
  person?: boolean;
  open?: boolean;
  onClose: () => void;
  onPick: (picked: Rec) => void;
  onNew: (name: string) => void;
}) {
  const { t } = useTranslation();
  const field = useId();
  const search = t(person ? "notes.find_person" : "notes.find_record");
  return (
    <Window title={title} isOpen={open} onOpenChange={(on) => !on && onClose()}>
      <label htmlFor={field} className="sr-only">
        {search}
      </label>
      <RecordPick
        id={field}
        value={null}
        onChange={(picked) => picked && onPick(picked)}
        search={search}
        kind={person ? "person" : undefined}
        start={start}
        add={person ? { label: (name) => t("notes.add", { name }), onAdd: onNew } : undefined}
      />
    </Window>
  );
}
