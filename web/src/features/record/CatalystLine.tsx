// «Каталист: связал с «Канатная дорога», тег #расчёт» and the buttons after it. The names are links; a person has
// a small menu, because there he may be wrong.
import { Dropdown, Label } from "@heroui/react";
import { Link, useNavigate } from "@tanstack/react-router";
import { Fragment, type ReactNode, useRef, useState } from "react";
import { Button } from "react-aria-components";
import { useTranslation } from "react-i18next";
import type { components } from "../../api/schema";
import { dayText } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { recordPath } from "./ref";

type Act = components["schemas"]["NoteAct"];
export type Rec = { ref: string; label: string };

const ORDER: Act["do"][] = ["link", "tag", "person", "kind", "folder", "crystal", "title", "date"];
/** Pieces of the line before «и ещё 2». */
const SHOWN = 3;
/** Stands for {{name}} in a text until the element takes its place. */
const SLOT = "\n";

function Around({ text, children }: { text: string; children: ReactNode }) {
  const [before, after] = text.split(SLOT);
  return (
    <>
      {before}
      {children}
      {after}
    </>
  );
}

export function CatalystLine({
  acts,
  undoing,
  onUndo,
  onAgain,
  onOther,
  onNobody,
}: {
  acts: Act[];
  undoing?: boolean;
  onUndo: () => void;
  /** Absent: he will look again anyway. */
  onAgain?: () => void;
  /** Another person is meant. */
  onOther: (person: Rec) => void;
  /** The word is no person. */
  onNobody: (person: Rec) => void;
}) {
  const { t, i18n } = useTranslation();
  const [all, setAll] = useState(false);
  const line = useRef<HTMLParagraphElement>(null);
  const unfold = () => {
    setAll(true);
    line.current?.focus(); // the pressed button goes
  };
  const more = (count: number) => (
    <>
      {" "}
      <button type="button" className="morebtn" aria-expanded={false} onClick={unfold}>
        {t("notes.more", { count })}
        <Icon name="down" size={14} className="turns" />
      </button>
    </>
  );
  const pieces = ORDER.flatMap((kind): [string, ReactNode][] => {
    const mine = acts.filter((a) => a.do === kind);
    const first = mine[0];
    if (!first) return [];
    if (kind === "link")
      return [
        [
          kind,
          <Fragment key={kind}>
            <Around text={t("notes.link", { name: SLOT })}>
              {(all ? mine : [first]).map((a, i) => (
                <Fragment key={a.ref}>
                  {i > 0 && ", "}
                  <Around text={t("notes.quoted", { name: SLOT })}>
                    <Link {...recordPath(a.ref ?? "")}>{a.label}</Link>
                  </Around>
                </Fragment>
              ))}
            </Around>
            {!all && mine.length > 1 && more(mine.length - 1)}
          </Fragment>,
        ],
      ];
    if (kind === "tag") {
      const names = mine.map((a) => `#${a.label}`).join(", ");
      return [[kind, `${t(mine.length > 1 ? "notes.tags" : "notes.tag")} ${names}`]];
    }
    if (kind === "person")
      return mine.map((a) => [
        a.ref ?? a.label,
        <Fragment key={a.ref}>
          <Around text={t("notes.person", { name: SLOT })}>
            <Person person={{ ref: a.ref ?? "", label: a.label }} onOther={onOther} onNobody={onNobody} />
          </Around>
          {a.sure === false && ` ${t("notes.unsure")}`}
        </Fragment>,
      ]);
    if (kind === "title") return [[kind, t("notes.title")]];
    if (kind === "date")
      return [[kind, t("notes.date", { day: dayText(`${first.label}T00:00`, i18n.language) })]];
    return [[kind, t(`notes.${kind}`, { name: first.label })]];
  });
  const shown = all ? pieces : pieces.slice(0, SHOWN);
  const rest = pieces.length - shown.length;
  return (
    <p ref={line} className="catline catline--acts" tabIndex={-1}>
      <span>
        {`${t("notes.start")} `}
        {shown.map(([key, piece], i) => (
          <Fragment key={key}>
            {i > 0 && ", "}
            {piece}
          </Fragment>
        ))}
        {rest > 0 && more(rest)}
      </span>{" "}
      <span className="catline__acts">
        <button type="button" className="smallbtn" aria-busy={undoing || undefined} onClick={onUndo}>
          {t("notes.undo")}
        </button>
        {onAgain && (
          <>
            {" "}
            <button type="button" className="smallbtn" onClick={onAgain}>
              {t("record.look_again")}
            </button>
          </>
        )}
      </span>
    </p>
  );
}

function Person({
  person,
  onOther,
  onNobody,
}: {
  person: Rec;
  onOther: (person: Rec) => void;
  onNobody: (person: Rec) => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <Dropdown>
      <Button className="linkbtn">{person.label}</Button>
      <Dropdown.Popover>
        <Dropdown.Menu
          onAction={(key) => {
            if (key === "open") void navigate(recordPath(person.ref));
            if (key === "other") onOther(person);
            if (key === "nobody") onNobody(person);
          }}
        >
          <Dropdown.Item id="open" textValue={t("notes.open")}>
            <Label>{t("notes.open")}</Label>
          </Dropdown.Item>
          <Dropdown.Item id="other" textValue={t("notes.someone_else")}>
            <Label>{t("notes.someone_else")}</Label>
          </Dropdown.Item>
          <Dropdown.Item id="nobody" textValue={t("notes.not_person")}>
            <Label>{t("notes.not_person")}</Label>
          </Dropdown.Item>
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}
